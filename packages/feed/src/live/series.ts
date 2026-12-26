/** All frames of a run at one place, as they are loaded. */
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
import { momentIn } from './frames.ts';
import type { RequestCache } from './requests.ts';
import type { Runs } from './runs/index.ts';
import { isExcluded } from './runs/reach.ts';
import type { LiveRun } from './runs/run.ts';

export interface Series {
  readonly loader: PointSeriesLoader;
  readonly frames: ReadonlyMap<string, PointFrame>;
}
/** Greatest number of cached series. */
export const MAX_SERIES = 100;
/** Simultaneous series. Each has up to 22 requests, and the client queues at most 64 behind 24. */
const AT_ONCE = 3;

/** A frame has two halves: the surface on the fine grid, and the profile above it. An hour is complete with both. */
function wholeIn(build: PinnedBuild): (frame: PointFrame) => boolean {
  const { layers, frames } = pointLiftExpectation(build);
  const air = hasNativeProfiles(build);
  return ({ id, profile, layers: own }) => (!air || !!profile) && (!frames.has(id) || layers.some(layer => own[layer]));
}
interface Wanted {
  readonly build: PinnedBuild;
  readonly place: LatLon;
  /** The current moment, which is loaded first. */
  readonly first: number | null;
}
/** Loads a series, or the missing part after a failure: its loader still has the rest. */
async function load(
  api: ApiClient,
  { build, place, first }: Wanted,
  signal: AbortSignal,
  publish: (series: Series) => void,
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
        if (open && here.length) publish(pack(here));
      }
    });
    return pack(frames);
  } catch (error) {
    /* keeps the loaded part */
    if (here.length) publish(pack(here));
    else if (!before) loader.dispose();
    throw error;
  }
}

/** `repeat` reads the same place from the newest run. */
export const createSeries =
  (api: ApiClient, requests: RequestCache, leaveOut: Runs['leaveOut']) =>
  (run: LiveRun, place: LatLon, first: number | null, repeat: () => unknown): Reading<Series> =>
    requests.read<Series>(
      'series',
      `${run.build.manifest.buildId}|${place.lat},${place.lon}`,
      async (signal, publish, before) => {
        const series = await load(api, { build: run.build, place, first }, signal, publish, before);
        if (isExcluded([...series.frames.values()])) leaveOut(run, place);
        return series;
      },
      { max: MAX_SERIES, atOnce: AT_ONCE, release: ({ loader }) => loader.dispose(), repeat }
    );
export type SeriesOf = ReturnType<typeof createSeries>;
