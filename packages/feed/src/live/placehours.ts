/**
 * One hour at some places, read like their pages: the profile of the cell of the model, which the places in it share, and the values at the place
 * itself. Only for places in many cells the tiles of the map are less to load, and they end before the forecast does.
 */
import { hasNativeProfiles, hourlyFrameCount, type FrameSample, type PinnedBuild, type PointFrame } from '@av/client';
import { launchTileAt } from '@av/contracts/launch-file';
import { MAX_SAMPLE_POINTS } from '@av/contracts/point-products';
import { perObject } from '@av/air/cache';
import { HOUR_MS, MINUTE_MS } from '@av/air/math';
import type { LatLon } from '@av/pilot';
import type { Hour } from '@av/air';
import type { Clock } from '../clock.ts';
import type { Choice } from '../feed.ts';
import { blank, LOADING, mapReading, ready, unserved, valueOf, type Reading } from '../reading.ts';
import type { Frames } from './air.ts';
import { cellAt, centreOf, cellOf, nativeGrid } from './cells.ts';
import { createPairCache } from './paircache.ts';
import { atPlace, demandFor, layersOf, loadCell } from './point.ts';
import { DELAY_MS, type RequestCache } from './requests.ts';
import { beyondRuns, nameOf, runsWith, type RunAtMoment, type Runs } from './runs/index.ts';
import { isExcluded } from './runs/reach.ts';
import type { ForecastClient } from './server.ts';
import { createSheets, type Samples, type SheetReading } from './sheets.ts';
import { createHourOf, type Weeks } from './weeks.ts';

/** With more cells than this the tiles of the map are less to load. The first view of a laptop has up to 85 cells of the finest model. */
const FEW = 100;
/** Once the tiles are in use, they are used down to this share of it, so the marks do not change with every movement of the map. */
const AGAIN = 0.7;
/** Greatest number of cells for one hour, of simultaneous requests, and of cached cells. A wide screen has up to 200 cells of the Alps in view. */
const MOST = 200;
const AT_ONCE = 16;
/** Three full hours amortise profile calls without waiting for the whole day. Keep the previous ceiling of 400 pairs. */
const GROUP = 3;
const MAX = Math.floor((400 * 2) / GROUP);
const windows = perObject((build: PinnedBuild) => {
  const groups = new Map<string, string[]>();
  const { manifest } = build;
  if (!hasNativeProfiles(build)) return groups;
  let ids: string[] = [];
  let last = NaN;
  for (const { id, validTime } of manifest.frames.slice(0, hourlyFrameCount(manifest))) {
    const at = Date.parse(validTime);
    if (ids.length === GROUP || at - last !== HOUR_MS) ids = [];
    ids.push(id);
    groups.set(id, ids);
    last = at;
  }
  return groups;
});
/** A place in the finest run that has the hour. */
interface Stand extends RunAtMoment {
  readonly place: LatLon;
  /** Key of its cell. */
  readonly cell: string;
  readonly clock: Clock;
}
const isSampled = ({ run: { build }, moment: { now, next } }: RunAtMoment): boolean => {
  const { sampled } = layersOf(build);
  return sampled.has(now.id) && sampled.has(next.id);
};
const keyOf = ({ lat, lon }: LatLon): string => `${lat},${lon}`;

interface Sources {
  readonly api: Pick<ForecastClient, 'profile' | 'sample' | 'samples' | 'launchHours'>;
  readonly requests: RequestCache;
  readonly runs: Pick<Runs, 'chain' | 'leaveOut'>;
  readonly weeks: Pick<Weeks, 'day'>;
  readonly clockOf: (place: LatLon) => Clock;
  /** Greatest number of cells that are read like pages. */
  readonly few?: number | undefined;
}
/** Some places at a moment. */
export interface PlacesAt {
  readonly places: readonly LatLon[];
  readonly ms: number;
  readonly choice: Choice;
  /** Reads the same data from a newer run. */
  readonly repeat: () => unknown;
}
type Asked = Pick<PlacesAt, 'places' | 'ms' | 'choice'>;
/** The cell of a place at a moment. */
type StandAt = (place: LatLon, ms: number, choice: Choice) => Reading<Stand>;
const standsIn =
  ({ runs, clockOf }: Pick<Sources, 'runs' | 'clockOf'>): StandAt =>
  (place, ms, choice) => {
    const chain = runs.chain(place, choice);
    if (chain.state !== 'ready') return chain;
    const clock = clockOf(place);
    const [first] = runsWith(chain.value, ms, clock);
    const cell = first && cellOf(first.run.build, place);
    if (first && cell) return ready({ ...first, place, cell, clock });
    return beyondRuns(chain);
  };
/** Whether the cells of places are less to load than the tiles of the map. A saved area has the tiles, and the forecasts of few places. */
function createAreFew(standAt: StandAt, few: number, requests: RequestCache): (asked: Asked) => boolean {
  let most = few;
  const count = ({ places, ms, choice }: Asked): number => {
    const cells = new Set<string>();
    for (const place of places) {
      const stand = valueOf(standAt(place, ms, choice));
      if (stand?.run.isStored) return Infinity;
      if (stand) cells.add(`${stand.run.id}|${stand.cell}`);
      if (cells.size > most) return Infinity;
    }
    return cells.size;
  };
  return asked => {
    const areFew = count(asked) <= most;
    /* A different day's model can cover a different number of cells. Only the screen chooses its source. */
    if (requests.isVisible) most = areFew ? few : AGAIN * few;
    return areFew;
  };
}
/** The frames of the cell of a place. */
function readFrames(
  { api, requests, runs }: Sources,
  { run, moment, place, cell }: Stand,
  repeat: () => unknown
): Reading<Frames> {
  const { build } = run;
  const now = moment.now.id;
  const next = moment.next.id;
  const own = now === next ? [now] : [now, next];
  const key = (ids: readonly string[]) => `${build.manifest.buildId}|${cell}|${ids.join(',')}`;
  const nearby = now === next && windows(build).get(now);
  let ids = own;
  /* Visible and metered reads may join an existing batch. A failed speculative batch falls back to the selected hour. */
  if (nearby && nearby.length > 1) {
    const found = requests.known('cell-hour', key(nearby));
    if (
      found?.state === 'ready' ||
      ((requests.batchHours || found?.state === 'loading') && !requests.known('cell-hour', key(own)))
    )
      ids = nearby;
  }
  const answer = requests.read<readonly PointFrame[]>(
    'cell-hour',
    key(ids),
    async (signal, _publish, _before, visible, onPromote) => {
      const grid = nativeGrid(build)!;
      /* A previously selected hour can be inside this window. Share its frame until the group leaves. */
      const held =
        ids === own
          ? []
          : ids.flatMap(id => {
              const previous = requests.known<readonly PointFrame[]>('cell-hour', key([id]));
              return previous?.state === 'ready' ? previous.value : [];
            });
      if (held.length === ids.length) return held;
      const frames = await loadCell(api, build, {
        ...centreOf(grid, cellAt(grid, place)!),
        frames: held.length ? ids.filter(id => !held.some(frame => frame.id === id)) : ids,
        signal,
        priority: demandFor(visible(), onPromote),
        terrain: 'model'
      });
      signal.throwIfAborted();
      const all = held.length ? [...held, ...frames] : frames;
      if (!ids.every(id => all.some(frame => frame.id === id))) return blank('failed');
      /* Only exclude the cell if every hour agrees. Request a single hour on conflicting coverage. */
      if (isExcluded(all)) runs.leaveOut(run, place);
      else if (ids !== own && all.some(frame => isExcluded([frame]))) return blank('failed');
      return all;
    },
    { max: MAX, atOnce: AT_ONCE, wait: DELAY_MS, repeat }
  );
  if (answer.state !== 'ready') return answer;
  const a = answer.value.find(frame => frame.id === now);
  const b = now === next ? a : answer.value.find(frame => frame.id === next);
  return a && b ? ready({ now: a, next: b }, answer.rest) : blank('failed');
}

/** One full frame per launch tile. Only the exact coordinates it supplied can skip their point requests. */
function launchFrames(sources: Sources, stands: readonly Stand[], repeat: () => unknown) {
  const { requests, api } = sources;
  const groups = new Map<string, { x: number; y: number; members: Stand[] }>();
  for (const stand of stands) {
    const {
      run,
      moment: { now, next },
      place
    } = stand;
    if (run.isStored || now.id !== next.id || !now.shown || !hasNativeProfiles(run.build) || !isSampled(stand))
      continue;
    const { x, y } = launchTileAt(place.lat, place.lon);
    const key = `${run.buildId}|${now.id}|${x}|${y}`;
    const group = groups.get(key) ?? { x, y, members: [] };
    group.members.push(stand);
    groups.set(key, group);
  }
  const frames = new Map<Stand, Reading<Frames>>();
  for (const [key, { x, y, members }] of groups) {
    if (members.length > MAX_SAMPLE_POINTS) continue;
    if (!requests.known('launch-hour', key)) {
      if (members.length === 1 || requests.isPeeking) continue;
      if (requests.peek(() => members.every(stand => readFrames(sources, stand, repeat).state === 'ready'))) continue;
    }
    const { run, moment } = members[0]!;
    const tile = requests.read<ReadonlyMap<string, PointFrame> | undefined>(
      'launch-hour',
      key,
      async (signal, _publish, _before, visible, onPromote) => {
        const rows = await api.launchHours(run.build, moment.now.id, x, y, signal, demandFor(visible(), onPromote));
        return rows ? new Map(rows.map(row => [keyOf(row), row.point])) : undefined;
      },
      {
        /* Charge actual profiles. A sparse tile often has two sites, a dense one can have 64. */
        max: MAX * GROUP,
        weight: rows => rows?.size ?? 0,
        refreshPendingAfter: MINUTE_MS,
        /* The shared scheduler admits these reads within their deadline, including time in its queue. */
        wait: DELAY_MS,
        repeat
      }
    );
    for (const stand of members) {
      if (tile.state === 'loading') frames.set(stand, LOADING);
      const point = valueOf(tile)?.get(keyOf(stand.place));
      if (point) frames.set(stand, ready({ now: point, next: point }));
    }
  }
  return frames;
}

export function createPlaceHours(sources: Sources) {
  const { api, requests, runs, weeks, clockOf, few = FEW } = sources;
  const standAt = standsIn({ runs, clockOf });
  const hourOf = createHourOf();
  const samplesAt = createSheets<Samples>({
    ...{ api, requests, leaveOut: runs.leaveOut, kind: 'place-hour' },
    layersFor: ({ build }) => layersOf(build).place,
    make: samples => samples
  });
  const once = createPairCache();
  const frameAt = (frame: PointFrame, own: FrameSample): PointFrame =>
    once(frame, own.layers, () => atPlace(frame, own));

  /** The samples of each run for all of its places. */
  function samplesFor(stands: readonly Stand[]): ReadonlyMap<string, SheetReading<Samples>> {
    const groups = new Map<string, RunAtMoment & { readonly places: Map<string, LatLon> }>();
    for (const { run, moment, place } of stands) {
      if (run.isStored || !isSampled({ run, moment })) continue;
      const name = nameOf({ run, moment });
      const group = groups.get(name) ?? { run, moment, places: new Map<string, LatLon>() };
      groups.set(name, group);
      group.places.set(keyOf(place), place);
    }
    return new Map([...groups].map(([name, group]) => [name, samplesAt(group)]));
  }
  return {
    areFew: createAreFew(standAt, few, requests),
    /** The hour at each place, undefined while it is loading. The first places are served if they are in too many cells. */
    hoursAt({ places, ms, choice, repeat }: PlacesAt, onMap = false): readonly Reading<Hour | null | undefined>[] {
      const stands = places.map(place => standAt(place, ms, choice));
      const known = stands.flatMap(stand => valueOf(stand) ?? []);
      const tiled = onMap ? launchFrames(sources, known, repeat) : null;
      const samples = samplesFor(tiled ? known.filter(stand => !tiled.has(stand)) : known);
      const cells = new Set<string>();
      return stands.map(stand => {
        if (stand.state !== 'ready') return stand;
        const { run, moment, place, cell, clock } = stand.value;
        /* a saved area has the forecasts of its launches, and not those of the cells */
        if (run.isStored) return mapReading(weeks.day(place, choice, ms), week => week.at(ms));
        if (cells.size >= MOST && !cells.has(cell)) return unserved('map-days');
        cells.add(cell);
        const tile = tiled?.get(stand.value);
        if (tile) return mapReading(tile, frames => hourOf(run, frames, moment, ms, clock));
        const frames = readFrames(sources, stand.value, repeat);
        const own = samples.get(nameOf(stand.value));
        const here = own ? own.at(keyOf(place)) : null;
        if (here === undefined) return LOADING;
        if (here === null && own?.lack) return own.lack;
        return mapReading(frames, ({ now, next }) => {
          const both = here ? { now: frameAt(now, here.now), next: frameAt(next, here.next) } : { now, next };
          return hourOf(run, both, moment, ms, clock);
        });
      });
    }
  };
}
export type PlaceHours = ReturnType<typeof createPlaceHours>;
