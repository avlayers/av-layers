/** Offline areas of the sample: one at rest in each state, and the ones it keeps. They load by a timer, without a server. */
import {
  aroundLaunch,
  boundsOf,
  ready,
  blank,
  type Areas,
  type AreaStatus,
  type Extent,
  type SavedArea,
  type Weight
} from '@av/feed';
import { covers } from '@av/packs/cover';
import { iosBrowserTab } from '@av/packs/keep';
import type { SyncPolicy } from '@av/packs/policy';
import { boxOf, distance, latLon, xy, type Box, type Pos } from '@av/pilot';
import { routePackBounds } from '@av/packs/ids';
import { DAY_MS, HOUR_MS } from '@av/air/math';
import { LAUNCHES, ROUTES } from './region.ts';

const MB = 1_000_000;
const ROOM = 200 * MB;
const DAYS = 3;
/** Share that is loaded per step of the timer. */
const STEP = 0.04;
const TICK_MS = 160;
/** Size in MB per square unit and per km of a line, and the least of both. */
const MB_SQUARE = 0.0005;
const MB_KM = 0.62;
const MIN = { box: 4, line: 6 };
/** The side of the area around a starred launch, units: about 15 km. */
const LAUNCH_SIDE = 200;
const MODELS = ['icon-eu', 'gfs'];

const square = (lat: number, lon: number, side: number): { readonly box: Box } => {
  const [x, y] = xy(lat, lon);
  return { box: [x - side / 2, y - side / 2, x + side / 2, y + side / 2] };
};
function bytesOf(extent: Extent): number {
  if ('box' in extent) {
    const [x0, y0, x1, y1] = extent.box;
    return Math.max(MIN.box, Math.round((x1 - x0) * (y1 - y0) * MB_SQUARE)) * MB;
  }
  const metres = extent.line.reduce((sum, at, i) => sum + (i ? distance(extent.line[i - 1]!, at) : 0), 0);
  return Math.max(MIN.line, Math.round((metres / 1000) * MB_KM)) * MB;
}
const boxOfExtent = (extent: Extent): Box => ('box' in extent ? extent.box : boxOf(extent.line));

/** An area as the sample keeps it, with the models it holds. */
interface Kept extends Omit<SavedArea, 'heldFor'> {
  readonly models: readonly string[];
}
const shown = (area: Kept): SavedArea => ({
  ...area,
  heldFor: model =>
    area.made !== null && (model === null || area.models.includes(model)) ? { box: boxOfExtent(area.extent) } : null
});
const ORDER: readonly AreaStatus[] = ['active', 'waiting', 'stopped', 'whole'];
const isBusy = (list: readonly Kept[]): boolean =>
  list.some(one => one.status === 'active' || one.status === 'waiting');
const usedBy = (list: readonly Kept[]): number =>
  list.reduce((sum, one) => sum + (one.made === null ? 0 : bytesOf(one.extent)), 0);
/** As v1 decides: an area around the frame that downloads or never held a run, else whole areas together. */
function coveringIn(list: readonly Kept[], extent: Extent): AreaStatus | null {
  if (!('box' in extent)) return null;
  const frame = boundsOf(extent.box);
  const boundsOfArea = (one: Kept) => boundsOf(boxOfExtent(one.extent));
  const busy = isBusy(list);
  const around = list.find(
    one => one.status !== 'whole' && (busy || one.made === null) && covers([boundsOfArea(one)], frame)
  );
  if (around) return around.status;
  return covers(list.filter(one => one.status === 'whole').map(boundsOfArea), frame) ? 'whole' : null;
}
const launchAt = (list: readonly Kept[], at: Pos): Kept | null =>
  aroundLaunch(
    list.filter(one => one.follows === 'launch'),
    one => boxOfExtent(one.extent),
    at
  );

/** An area whose forecast of `hours` after `first` is held for its days. */
const areaOf = (
  first: number,
  id: string,
  name: string,
  extent: Extent,
  hours: number,
  more: Partial<Kept> = {}
): Kept => ({
  id,
  name,
  extent,
  status: 'whole',
  progress: null,
  made: first + hours * HOUR_MS,
  until: first + hours * HOUR_MS + DAYS * DAY_MS,
  cycle: null,
  retained: false,
  map: true,
  windgrams: 3,
  routeDays: null,
  follows: null,
  models: MODELS,
  ...more
});
/** One area at rest in each state: whole, stopped over a held run without its map, kept past its run for one model, a route and a launch. */
function startList(first: number): readonly Kept[] {
  const route = ROUTES[2]!;
  const [, launch, , lat, lon] = LAUNCHES[0]!;
  const area = (id: string, name: string, extent: Extent, hours: number, more?: Partial<Kept>) =>
    areaOf(first, id, name, extent, hours, more);
  return [
    area('stubai', 'Stubai', square(47.105, 11.245, 265), 8),
    area('zillertal', 'Zillertal', square(47.2, 11.86, 200), -14, { status: 'stopped', map: false, windgrams: 1 }),
    area('achensee', 'Achensee', square(47.455, 11.72, 235), -38, { retained: true, cycle: '06Z', models: ['gfs'] }),
    area('karwendel', route.name, { line: route.pts.map(([y, x]) => xy(y, x)) }, 8, {
      follows: 'route',
      windgrams: 0,
      routeDays: { held: 2, total: DAYS }
    }),
    area('elfer', launch, square(lat, lon, LAUNCH_SIDE), 8, { follows: 'launch', windgrams: 1 })
  ];
}

/** `first` is midnight of the first day. `tell` is called after every change. */
export function createAreas(first: number, outside: { readonly net: string }, tell: () => void) {
  let list = startList(first);
  let policy: SyncPolicy = 'wifi';
  let count = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** The same object while nothing changed. */
  let now: Areas | null = null;
  const put = (next: readonly Kept[]): void => {
    list = next;
    now = null;
    tell();
  };
  const change = (to: (one: Kept) => Partial<Kept> | null): void => put(list.map(one => ({ ...one, ...to(one) })));
  /** Downloads the area that waits longest, a step at a time: new areas are first in the list. */
  function load(ms: number): void {
    timer = null;
    const own = list.find(one => one.status === 'active') ?? list.findLast(one => one.status === 'waiting');
    if (!own) return;
    const progress = Math.min(1, (own.progress ?? 0) + STEP);
    const held = { made: ms, until: ms + DAYS * DAY_MS, cycle: null, retained: false, map: true };
    const next: Partial<Kept> =
      progress < 1 ? { status: 'active', progress } : { ...held, status: 'whole', progress: null };
    change(one => (one === own ? next : null));
    timer = setTimeout(() => load(ms), TICK_MS);
  }
  const queue = (ms: number, wants: (one: Kept) => boolean): void => {
    change(one => (wants(one) ? { status: 'waiting', progress: null } : null));
    timer ??= setTimeout(() => load(ms), 0);
  };
  const weigh = (extent: Extent): Weight => {
    const bytes = bytesOf(extent);
    return { bytes, fits: bytes <= ROOM - usedBy(list) };
  };
  const commands = (
    ms: number
  ): Omit<Areas, 'list' | 'room' | 'used' | 'persisted' | 'full' | 'busy' | 'policy' | 'knowsWifi' | 'inTab'> => ({
    weigh: extent => (outside.net === 'off' ? blank('offline') : ready(weigh(extent))),
    covering: extent => coveringIn(list, extent),
    forLaunch(at) {
      const own = launchAt(list, at);
      return own ? shown(own) : null;
    },
    keep(name, extent) {
      const id = `area${++count}`;
      put([areaOf(first, id, name, extent, 0, { made: null, until: null, status: 'waiting', windgrams: 0 }), ...list]);
      queue(ms, one => one.id === id);
    },
    refresh: id => queue(ms, one => one.id === id),
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
      change(one =>
        one.status === 'active' || one.status === 'waiting' ? { status: 'stopped', progress: null } : null
      );
    },
    retry: () => queue(ms, one => one.status === 'stopped'),
    drop: id => put(list.filter(one => one.id !== id || one.follows !== null)),
    choose(to) {
      policy = to;
      put(list);
    },
    routeFits: line => routePackBounds(line.map(latLon)) !== null,
    routeKept: () => put(list)
  });
  return {
    now(ms: number): Areas {
      now ??= {
        list: [...list].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status)).map(shown),
        room: ROOM,
        used: usedBy(list),
        persisted: false,
        full: false,
        busy: isBusy(list),
        policy,
        knowsWifi: true,
        inTab: iosBrowserTab(),
        ...commands(ms)
      };
      return now;
    }
  };
}
