/**
 * One hour at some places, read like their pages: the profile of the cell of the model, which the places in it share, and the values at the place
 * itself. Only for places in many cells the tiles of the map are less to load, and they end before the forecast does.
 */
import type { ApiClient, FrameSample, PointFrame } from '@av/client';
import type { LatLon } from '@av/pilot';
import type { Hour } from '@av/air';
import type { Clock } from '../clock.ts';
import type { Choice } from '../feed.ts';
import { blank, lackOf, LOADING, mapReading, ready, unserved, valueOf, type Reading } from '../reading.ts';
import type { Frames } from './air.ts';
import { cellAt, centreOf, cellOf, nativeGrid } from './cells.ts';
import { createPairCache } from './paircache.ts';
import { atPlace, layersOf, loadCell } from './point.ts';
import { DELAY_MS, type RequestCache } from './requests.ts';
import { nameOf, runsWith, type RunAtMoment, type Runs } from './runs/index.ts';
import { isExcluded } from './runs/reach.ts';
import { createSheets, type Samples, type SheetReading } from './sheets.ts';
import { createHourOf, type Weeks } from './weeks.ts';

/** With more cells than this the tiles of the map are less to load. The first view of a laptop has up to 85 cells of the finest model. */
const FEW = 100;
/** Once the tiles are in use, they are used down to this share of it, so the marks do not change with every movement of the map. */
const AGAIN = 0.7;
/** Greatest number of cells for one hour, of simultaneous requests, and of cached cells. A wide screen has up to 200 cells of the Alps in view. */
const MOST = 200;
const AT_ONCE = 16;
const MAX = 400;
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
  readonly api: Pick<ApiClient, 'profile' | 'sample' | 'samples'>;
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
    /* a later run that may have the hour is still loading, or failed */
    return lackOf(chain) ?? blank('outside');
  };
/** Whether the cells of places are less to load than the tiles of the map. A saved area has the tiles, and the forecasts of few places. */
function createAreFew(standAt: StandAt, few: number): (asked: Asked) => boolean {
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
    most = areFew ? few : AGAIN * few;
    return areFew;
  };
}
export function createPlaceHours({ api, requests, runs, weeks, clockOf, few = FEW }: Sources) {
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

  /** The frames of the cell of a place. */
  function framesOf({ run, moment, place, cell }: Stand, repeat: () => unknown): Reading<Frames> {
    const { build } = run;
    return requests.read<Frames>(
      'cell-hour',
      `${nameOf({ run, moment })}|${cell}`,
      async signal => {
        const grid = nativeGrid(build)!;
        const { lat, lon } = centreOf(grid, cellAt(grid, place)!);
        const [now, next] = [moment.now.id, moment.next.id];
        const frames = await loadCell(api, build, { lat, lon, frames: [...new Set([now, next])], signal });
        if (isExcluded(frames)) runs.leaveOut(run, place);
        const [a, b] = [now, next].map(id => frames.find(frame => frame.id === id));
        return a && b ? { now: a, next: b } : blank('failed');
      },
      { max: MAX, atOnce: AT_ONCE, wait: DELAY_MS, repeat }
    );
  }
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
    areFew: createAreFew(standAt, few),
    /** The hour at each place, undefined while it is loading. The first places are served if they are in too many cells. */
    hoursAt({ places, ms, choice, repeat }: PlacesAt): readonly Reading<Hour | null | undefined>[] {
      const stands = places.map(place => standAt(place, ms, choice));
      const samples = samplesFor(stands.flatMap(stand => valueOf(stand) ?? []));
      const cells = new Set<string>();
      return stands.map(stand => {
        if (stand.state !== 'ready') return stand;
        const { run, moment, place, cell, clock } = stand.value;
        /* a saved area has the forecasts of its launches, and not those of the cells */
        if (run.isStored) return mapReading(weeks.day(place, choice, ms), week => week.at(ms));
        if (cells.size >= MOST && !cells.has(cell)) return unserved('map-days');
        cells.add(cell);
        const frames = framesOf(stand.value, repeat);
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
