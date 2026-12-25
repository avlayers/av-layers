/** The basis of all map answers: the run and the frame of an hour, the view, and the entry in the request cache. */
import { ForecastCapacityError, type ApiClient, type WindDataCache } from '@av/client';
import { WindCapacityError } from '@av/client/wind';
import type { Box, LatLon } from '@av/pilot';
import { hourOfDay, type Clock } from '../../clock.ts';
import type { Choice } from '../../feed.ts';
import { blank, isBlank, mapReading, ready, unserved, type Blank, type Reading } from '../../reading.ts';
import type { Moment } from '../frames.ts';
import { NoResponse } from '../network.ts';
import type { RequestCache } from '../requests.ts';
import { runsWith, type LiveRun, type Runs } from '../runs/index.ts';
import { viewOf, type View } from '../view.ts';
import { createLoaders, type TileServer } from './loaders.ts';
import { loadRetained, type Hold, type Retained } from './retained.ts';

/** A run at a moment. */
export interface MapFrame {
  readonly run: LiveRun;
  readonly moment: Moment;
  /** Epoch ms. */
  readonly at: number;
  /** Key of the run and its frames. */
  readonly name: string;
}
export interface MapView {
  readonly view: View;
  readonly frame: MapFrame;
}
/** Kinds of map answers. All of them hold winds or tiles in memory. */
const KINDS = ['hours', 'wind', 'ridge', 'field', 'lift', 'lines'] as const;
interface MapRequest<T> {
  readonly kind: (typeof KINDS)[number];
  readonly frame: MapFrame;
  readonly view: View;
  /** What is read, where a kind has several, for example a layer or a height. */
  readonly what?: string;
  readonly load: (signal: AbortSignal, hold: Hold) => Promise<T | Blank>;
  /** Greatest number of cached answers. */
  readonly max: number;
  /** Reads the same data from a newer run, which has another key. */
  readonly repeat: () => unknown;
}
export interface MapSourceOptions {
  readonly api: ApiClient;
  readonly requests: RequestCache;
  readonly runs: Runs;
  readonly clockOf: (place: LatLon) => Clock;
  readonly source: TileServer & { readonly cache: WindDataCache };
  /** Number of tiles that neither the server nor the phone had so far. */
  readonly missedTiles: () => number;
}

/** Delay before a request while the time is dragged, ms. */
const DELAY_MS = 90;

const isFull = (error: unknown): boolean =>
  error instanceof WindCapacityError || (error instanceof ForecastCapacityError && error.code === 'capacity');
/** When the memory is full, answers that are not visible are removed. */
async function withRoom<T>(requests: RequestCache, load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (!isFull(error) || !requests.clearHidden(KINDS)) throw error;
    return load();
  }
}
/** Without a signal, the answer is shown with the tiles that the phone has, and requested again. */
async function loadAnswer<T>(
  { requests, source, missedTiles }: Pick<MapSourceOptions, 'requests' | 'source' | 'missedTiles'>,
  { frame: { run, moment }, load }: Pick<MapRequest<T>, 'frame' | 'load'>,
  signal: AbortSignal,
  publish: (part: Retained<T>) => void
): Promise<Retained<T> | Blank> {
  /* the request cache decides when a failed tile is requested again */
  for (const { id } of [moment.now, moment.next]) source.cache.clearFailuresFor(run.build.manifest.buildId, id);
  const missed = missedTiles();
  const answer = await withRoom(requests, () => loadRetained(hold => load(signal, hold)));
  if (missedTiles() === missed) return answer;
  if (!isBlank(answer)) publish(answer);
  throw new NoResponse('Tiles are missing on the phone');
}

export function createMapSource(options: MapSourceOptions) {
  const { api, requests, runs, clockOf, source } = options;
  /** The finest run with maps for a moment. Runs that have the whole day come first. */
  function frameAt(place: LatLon, ms: number, choice: Choice, isSure = false): Reading<MapFrame> {
    const chain = runs.chain(place, choice, isSure);
    if (chain.state !== 'ready') return chain;
    const candidates = runsWith(chain.value, ms, clockOf(place));
    if (!candidates.length) return blank('outside');
    const first = candidates.find(({ moment: { now, next } }) => now.shown && next.shown);
    if (!first) return unserved('map-days');
    const { run, moment } = first;
    /* the phone can lack tiles of the same run, so its answers are not used for those of the server */
    const name = [run.build.manifest.buildId, run.isStored ? 'stored' : '', moment.now.id, moment.next.id].join('|');
    return ready({ run, moment, at: ms, name });
  }
  return {
    api,
    frameAt,
    /** The hour of the day at a place. */
    hourOf: (place: LatLon, ms: number): number => hourOfDay(clockOf(place), ms),
    /** The view for a box, and the run at its centre. */
    viewAt(box: Box, ms: number, choice: Choice): Reading<MapView> {
      const view = viewOf(box);
      return mapReading(frameAt(view.middle, ms, choice, true), frame => ({ view, frame }));
    },
    /** The answer for a view. While it is loading, the answer of a neighbouring view is used. */
    read<T>(request: MapRequest<T>): Reading<T> {
      const { kind, frame, what = '', view, max, repeat } = request;
      const key = `${frame.name}|${what}`;
      const loadOwn = (signal: AbortSignal, publish: (part: Retained<T>) => void) =>
        loadAnswer(options, request, signal, publish);
      const own = requests.read<Retained<T>>(kind, `${key}|${view.key}`, loadOwn, {
        max,
        wait: { ms: DELAY_MS, for: `${what}|${view.key}` },
        repeat,
        release: ({ release }) => release()
      });
      const beside = own.state === 'ready' ? null : requests.latestLike<Retained<T>>(kind, `${key}|`);
      return mapReading(beside ? ready(beside.value, own as Reading<never>) : own, ({ value }) => value);
    },
    ...createLoaders(source)
  };
}
export type MapSource = ReturnType<typeof createMapSource>;
