/** Every frame of a run at one place, as they come in. */
import {
  hasNativeProfiles,
  pointLiftExpectation,
  type ApiClient,
  type PinnedBuild,
  type PointFrame,
  type PointSeriesLoader
} from '@av/client';
import type { LatLon } from '@av/pilot';
import type { Reading } from '../reading.ts';
import type { Asks } from './asks.ts';
import { momentIn } from './frames.ts';
import type { Runs } from './runs/index.ts';
import { isLeftOut } from './runs/reach.ts';
import type { LiveRun } from './runs/run.ts';

export interface Series {
  readonly loader: PointSeriesLoader;
  readonly frames: ReadonlyMap<string, PointFrame>;
}
/** Series that are kept. */
export const MOST_SERIES = 60;
/** A series is up to 22 requests. The client queues 64 behind 24 and refuses the next one. */
const AT_ONCE = 3;

/** A frame comes in two halves: the ground of the fine grid, and the air above it. An hour with one of them would be judged on gaps. */
function wholeIn(build: PinnedBuild): (frame: PointFrame) => boolean {
  const { layers, frames } = pointLiftExpectation(build);
  const air = hasNativeProfiles(build);
  return ({ id, profile, layers: own }) => (!air || !!profile) && (!frames.has(id) || layers.some(layer => own[layer]));
}
interface Wanted {
  readonly build: PinnedBuild;
  readonly place: LatLon;
  /** The moment on the screen, which comes before all others. */
  readonly first: number | null;
}
/** Asks for one series, or for what is missing of one that broke off: its loader still has the rest. */
async function load(
  api: ApiClient,
  { build, place, first }: Wanted,
  signal: AbortSignal,
  soFar: (series: Series) => void,
  before: Series | null
): Promise<Series> {
  const loader = before?.loader ?? api.pointSeries(build, place, { terrain: false, visibility: true });
  const isWhole = wholeIn(build);
  const pack = (frames: readonly PointFrame[]): Series => ({
    loader,
    frames: new Map(frames.map(frame => [frame.id, frame]))
  });
  let here: readonly PointFrame[] = [];
  try {
    const { frames } = await loader.load('forecast', signal, {
      frameId: first === null ? null : (momentIn(build, first)?.now.id ?? null),
      onProgress(some, _all, open) {
        here = some.frames.filter(isWhole);
        if (open && here.length) soFar(pack(here));
      }
    });
    return pack(frames);
  } catch (error) {
    /* what came stays */
    if (here.length) soFar(pack(here));
    else if (!before) loader.dispose();
    throw error;
  }
}

/** `again` asks for the same place in the run that is the newest by then. */
export const createSeries =
  (api: ApiClient, asks: Asks, leaveOut: Runs['leaveOut']) =>
  (run: LiveRun, place: LatLon, first: number | null, again: () => unknown): Reading<Series> =>
    asks.ask<Series>(
      'series',
      `${run.build.manifest.buildId}|${place.lat},${place.lon}`,
      async (signal, soFar, before) => {
        const series = await load(api, { build: run.build, place, first }, signal, soFar, before);
        if (isLeftOut([...series.frames.values()])) leaveOut(run, place);
        return series;
      },
      { most: MOST_SERIES, atOnce: AT_ONCE, drop: ({ loader }) => loader.dispose(), again }
    );
export type SeriesOf = ReturnType<typeof createSeries>;
