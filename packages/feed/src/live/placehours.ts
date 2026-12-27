/**
 * One hour at some places, read like their pages: the profile of the cell of the model, which the places in it share, and the values at the place
 * itself. Only for places in many cells the tiles of the map are less to load, and they end before the forecast does.
 */
import {
  pointLiftExpectation,
  pointSeriesSelection,
  type ApiClient,
  type FrameSample,
  type PinnedBuild,
  type PointFrame
} from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import type { LatLon } from '@av/pilot';
import type { Hour } from '@av/sky';
import type { Clock } from '../clock.ts';
import type { Choice } from '../feed.ts';
import { blank, LOADING, mapReading, ready, unserved, valueOf, type Reading } from '../reading.ts';
import type { Frames } from './air.ts';
import { cellAt, centreOf, cellOf, nativeGrid } from './cells.ts';
import { createPairCache } from './paircache.ts';
import { DELAY_MS, type RequestCache } from './requests.ts';
import { nameOf, runsWith, type RunAtMoment, type Runs } from './runs/index.ts';
import { isExcluded } from './runs/reach.ts';
import { createSheets, type Samples, type SheetReading } from './sheets.ts';
import { createHourOf, type Weeks } from './weeks.ts';

/** With more cells than this the tiles of the map are less to load. */
const FEW = 64;
/** Greatest number of cells for one hour, of simultaneous requests, and of cached cells. A wide screen has 70 launches of the Alps in view. */
const MOST = 120;
const AT_ONCE = 16;
const MAX = 400;
/** The values that a page has at the place, not at the centre of its cell, as in `pointSelection` of @av/client. */
const AT_PLACE: readonly LayerId[] = [
  'wind-10m-u',
  'wind-10m-v',
  'wind-gust-10m',
  'thermal-velocity',
  'surface-lcl-msl'
];

interface Layers {
  /** Of the profile of a cell. */
  readonly cell: readonly LayerId[];
  /** Of the samples at a place. Only the frames with a map of the lift have them. */
  readonly place: readonly LayerId[];
  readonly sampled: ReadonlySet<string>;
}
const known = new WeakMap<PinnedBuild, Layers>();
/** What the page of a place loads from a run. */
function layersOf(build: PinnedBuild): Layers {
  const held = known.get(build);
  if (held) return held;
  const { layers: lift, frames: sampled } = pointLiftExpectation(build);
  const own = pointSeriesSelection(build).layers.filter(layer => !lift.includes(layer));
  const native = build.manifest.surfaces.find(({ kind }) => kind === 'native')?.layers ?? [];
  const made = {
    cell: native.includes('visibility') ? [...own, 'visibility' as const] : own,
    place: lift.length ? [...lift, ...AT_PLACE.filter(layer => native.includes(layer))] : [],
    sampled
  };
  known.set(build, made);
  return made;
}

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
  readonly api: Pick<ApiClient, 'profile' | 'samples'>;
  readonly requests: RequestCache;
  readonly runs: Pick<Runs, 'chain' | 'leaveOut'>;
  readonly weeks: Pick<Weeks, 'day'>;
  readonly clockOf: (place: LatLon) => Clock;
}
/** Some places at a moment. */
export interface PlacesAt {
  readonly places: readonly LatLon[];
  readonly ms: number;
  readonly choice: Choice;
  /** What they are for. A newer hour for the same replaces a waiting one. */
  readonly reader: string;
  /** Reads the same data from a newer run. */
  readonly repeat: () => unknown;
}
export function createPlaceHours({ api, requests, runs, weeks, clockOf }: Sources) {
  const hourOf = createHourOf();
  const samplesAt = createSheets<Samples>({
    ...{ api, requests, leaveOut: runs.leaveOut, kind: 'place-hour' },
    layersFor: ({ build }) => layersOf(build).place,
    make: samples => samples
  });
  const once = createPairCache();
  const joined = (frame: PointFrame, { layers }: FrameSample): PointFrame =>
    once(frame, layers, () => ({ ...frame, layers: { ...frame.layers, ...layers } }));

  function standAt(place: LatLon, ms: number, choice: Choice): Reading<Stand> {
    const chain = runs.chain(place, choice);
    if (chain.state !== 'ready') return chain;
    const clock = clockOf(place);
    const [first] = runsWith(chain.value, ms, clock);
    const cell = first && cellOf(first.run.build, place);
    return first && cell ? ready({ ...first, place, cell, clock }) : blank('outside');
  }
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
        const wanted = { lat, lon, frames: [...new Set([now, next])], layers: layersOf(build).cell, signal };
        const { frames } = await api.profile(build, wanted);
        if (isExcluded(frames)) runs.leaveOut(run, place);
        const [a, b] = [now, next].map(id => frames.find(frame => frame.id === id));
        return a && b ? { now: a, next: b } : blank('failed');
      },
      { max: MAX, atOnce: AT_ONCE, wait: { ms: DELAY_MS, for: `${run.id}|${cell}` }, repeat }
    );
  }
  /** The samples of each run for all of its places. */
  function samplesFor(stands: readonly Stand[], reader: string): ReadonlyMap<string, SheetReading<Samples>> {
    const groups = new Map<string, RunAtMoment & { readonly places: Map<string, LatLon> }>();
    for (const { run, moment, place } of stands) {
      if (run.isStored || !isSampled({ run, moment })) continue;
      const name = nameOf({ run, moment });
      const group = groups.get(name) ?? { run, moment, places: new Map<string, LatLon>() };
      groups.set(name, group);
      group.places.set(keyOf(place), place);
    }
    return new Map([...groups].map(([name, group]) => [name, samplesAt({ ...group, reader })]));
  }
  return {
    /** Whether they are less to load than the tiles of the map. A saved area has the tiles, and the forecasts of few places. */
    areFew({ places, ms, choice }: Pick<PlacesAt, 'places' | 'ms' | 'choice'>): boolean {
      const stands = places.flatMap(place => valueOf(standAt(place, ms, choice)) ?? []);
      const cells = new Set(stands.map(({ run, cell }) => `${run.id}|${cell}`));
      return cells.size <= FEW && !stands.some(({ run }) => run.isStored);
    },
    /** The hour at each place, undefined while it is loading. The first places are served if they are in too many cells. */
    hoursAt({ places, ms, choice, reader, repeat }: PlacesAt): readonly Reading<Hour | null | undefined>[] {
      const stands = places.map(place => standAt(place, ms, choice));
      const samples = samplesFor(
        stands.flatMap(stand => valueOf(stand) ?? []),
        reader
      );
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
          const both = here ? { now: joined(now, here.now), next: joined(next, here.next) } : { now, next };
          return hourOf(run, both, moment, ms, clock);
        });
      });
    }
  };
}
export type PlaceHours = ReturnType<typeof createPlaceHours>;
