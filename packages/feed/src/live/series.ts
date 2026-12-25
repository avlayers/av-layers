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
import type { LiveRun } from './runs.ts';

export interface Series {
  readonly loader: PointSeriesLoader;
  readonly frames: ReadonlyMap<string, PointFrame>;
  /** More frames are on their way. */
  readonly open: boolean;
}
/** Series that are kept, and the time after which one that nobody looked at is off the screen: it is drawn once a minute, ms. */
export const MOST_SERIES = 60;
const LATELY_MS = 90_000;
const KIND = 'series';

/** A frame comes in two halves: the ground of the fine grid, and the air above it. An hour with one of them would be judged on gaps. */
function wholeIn(build: PinnedBuild): (frame: PointFrame) => boolean {
  const { layers, frames } = pointLiftExpectation(build);
  const air = hasNativeProfiles(build);
  return ({ id, profile, layers: own }) => (!air || !!profile) && (!frames.has(id) || layers.some(layer => own[layer]));
}
/** Asks for one series; `first` is the moment on the screen, which comes before all others. */
async function load(
  api: ApiClient,
  build: PinnedBuild,
  place: LatLon,
  first: number | null,
  signal: AbortSignal,
  soFar: (series: Series) => void
): Promise<Series> {
  const loader = api.pointSeries(build, place, { terrain: false, visibility: true });
  const isWhole = wholeIn(build);
  const pack = (frames: readonly PointFrame[], open: boolean): Series => ({
    loader,
    frames: new Map(frames.map(frame => [frame.id, frame])),
    open
  });
  let here: readonly PointFrame[] = [];
  try {
    const { frames } = await loader.load('forecast', signal, {
      frameId: first === null ? null : (momentIn(build, first)?.now.id ?? null),
      onProgress(some, _all, open) {
        here = some.frames.filter(isWhole);
        if (open && here.length) soFar(pack(here, true));
      }
    });
    return pack(frames, false);
  } catch (error) {
    /* what came stays, and nobody waits for the rest */
    if (here.length) soFar(pack(here, false));
    else loader.dispose();
    throw error;
  }
}

export function createSeries(api: ApiClient, asks: Asks) {
  const keyOf = ({ build }: LiveRun, { lat, lon }: LatLon) => `${build.manifest.buildId}|${lat},${lon}`;
  const at = (run: LiveRun, place: LatLon, first: number | null = null): Reading<Series> =>
    asks.ask<Series>(KIND, keyOf(run, place), (signal, soFar) => load(api, run.build, place, first, signal, soFar), {
      most: MOST_SERIES,
      drop: ({ loader }) => loader.dispose()
    });
  return {
    at,
    /** Loads what is on the screen from a new run before it takes over. */
    async follow(next: LiveRun, held: LiveRun): Promise<void> {
      const old = `${held.build.manifest.buildId}|`;
      const shown = asks.held(KIND, LATELY_MS).flatMap(([key]) => (key.startsWith(old) ? [key.slice(old.length)] : []));
      const again = async (text: string): Promise<void> => {
        const [lat = 0, lon = 0] = text.split(',').map(Number);
        const place = { lat, lon };
        const key = keyOf(next, place);
        at(next, place);
        await asks.done(KIND, key);
        if (at(next, place).state !== 'blank') return;
        asks.drop(KIND, key);
        throw new Error('The new run did not load');
      };
      await Promise.all(shown.map(again));
    }
  };
}
export type SeriesOf = ReturnType<typeof createSeries>;
