/**
 * One hour at many places after the last hour of the maps: from the profile of each cell of the model, which the launches in it share. The page
 * of a launch has the same values, because only profiles go on after the maps.
 */
import { pointLiftExpectation, pointSeriesSelection, type ApiClient, type PinnedBuild } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import type { LatLon } from '@av/pilot';
import type { Hour } from '@av/sky';
import type { Clock } from '../clock.ts';
import type { Choice } from '../feed.ts';
import { blank, mapReading, unserved, type Reading } from '../reading.ts';
import type { Frames } from './air.ts';
import { cellAt, centreOf, keyOf, nativeGrid } from './cells.ts';
import { DELAY_MS, type RequestCache } from './requests.ts';
import { runsWith, type RunAtMoment, type Runs } from './runs/index.ts';
import { isExcluded } from './runs/reach.ts';
import { createHourOf, type Weeks } from './weeks.ts';

/** Greatest number of cells for one hour, of simultaneous requests, and of cached cells. A wide screen has 70 launches of the Alps in view. */
const MOST = 120;
const AT_ONCE = 8;
const MAX = 400;

const layers = new WeakMap<PinnedBuild, readonly LayerId[]>();
/** The layers of a profile that a series loads. */
function layersOf(build: PinnedBuild): readonly LayerId[] {
  const known = layers.get(build);
  if (known) return known;
  const native = build.manifest.surfaces.find(({ kind }) => kind === 'native');
  const lift = pointLiftExpectation(build).layers;
  const own = pointSeriesSelection(build).layers.filter(layer => !lift.includes(layer));
  const all = native?.layers.includes('visibility') ? [...own, 'visibility' as const] : own;
  layers.set(build, all);
  return all;
}

interface Sources {
  readonly api: Pick<ApiClient, 'profile'>;
  readonly requests: RequestCache;
  readonly runs: Pick<Runs, 'chain' | 'leaveOut'>;
  readonly weeks: Pick<Weeks, 'day'>;
  readonly clockOf: (place: LatLon) => Clock;
}
/** The hour at a place. Undefined while it is loading. */
type HourAt = (place: LatLon) => Reading<Hour | null | undefined>;
export function createCellHours({ api, requests, runs, weeks, clockOf }: Sources) {
  const hourOf = createHourOf();
  function framesOf({ run, moment }: RunAtMoment, place: LatLon, key: string, repeat: () => unknown): Reading<Frames> {
    const { build } = run;
    const ids = [...new Set([moment.now.id, moment.next.id])];
    return requests.read<Frames>(
      'cell-hour',
      [build.manifest.buildId, ...ids, key].join('|'),
      async signal => {
        const at = centreOf(nativeGrid(build)!, cellAt(nativeGrid(build)!, place)!);
        const { frames } = await api.profile(build, { ...at, frames: ids, layers: layersOf(build), signal });
        if (isExcluded(frames)) runs.leaveOut(run, place);
        const [now, next] = [moment.now, moment.next].map(({ id }) => frames.find(frame => frame.id === id));
        return now && next ? { now, next } : blank('failed');
      },
      { max: MAX, atOnce: AT_ONCE, wait: { ms: DELAY_MS, for: `${run.id}|${key}` }, repeat }
    );
  }
  /** The first places are served if they are in too many cells. */
  return (places: readonly LatLon[], ms: number, choice: Choice, repeat: () => unknown): HourAt => {
    const cells = new Set<string>();
    const read = (place: LatLon): Reading<Hour | null | undefined> => {
      const chain = runs.chain(place, choice);
      if (chain.state !== 'ready') return chain;
      const clock = clockOf(place);
      const [first] = runsWith(chain.value, ms, clock);
      if (!first) return blank('outside');
      const { run, moment } = first;
      /* a saved area has the forecasts of its launches, and not those of the cells */
      if (run.isStored) return mapReading(weeks.day(place, choice, ms), week => week.at(ms));
      const grid = nativeGrid(run.build);
      const cell = grid && cellAt(grid, place);
      if (!cell) return blank('outside');
      const key = keyOf(cell);
      if (cells.size >= MOST && !cells.has(key)) return unserved('map-days');
      cells.add(key);
      return mapReading(framesOf(first, place, key, repeat), frames => hourOf(run, frames, moment, ms, clock));
    };
    const hours = new Map(places.map(place => [place, read(place)]));
    return place => hours.get(place) ?? blank('outside');
  };
}
export type CellHours = ReturnType<typeof createCellHours>;
