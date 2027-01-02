/** The basis of all map answers: the run and the frame of an hour, the view, and the entry in the request cache. */
import { ForecastCapacityError, type ApiClient, type WindDataCache } from '@av/client';
import { WindCapacityError } from '@av/client/wind';
import type { LatLon } from '@av/pilot';
import { hourOfDay, type Clock } from '../../clock.ts';
import { blank, isBlank, mapReading, ready, type Blank, type Reading } from '../../reading.ts';
import { createFrameResolver, EVICTABLE_KINDS, type MapFrame, type MapView } from '../mapframe.ts';
import { isUnsent, NoResponse } from '../network.ts';
import { DELAY_MS, type Load, type RequestCache } from '../requests.ts';
import type { Runs } from '../runs/index.ts';
import type { View } from '../view.ts';
import { createLoaders, type TileServer } from './loaders.ts';
import { loadRetained, type Hold, type Retained } from './retained.ts';

export type { MapFrame, MapView };
/** Kinds of map answers. All of them hold winds or tiles in memory. */
type Kind = 'hours' | 'wind' | 'ridge' | 'field' | 'lines';
/** Waits for a part of an answer that can be shown without it: null if its request failed. */
export type Optional = <T>(part: Promise<T | null>) => Promise<T | null>;
interface MapRequest<T> {
  readonly kind: Kind;
  readonly frame: MapFrame;
  readonly view: View;
  /** What is read, where a kind has several, for example a layer or a height. */
  readonly what?: string;
  /** The map blends these answers between hours. */
  readonly blend?: boolean;
  /** Visible endpoints of a moving time bar are due on this frame. */
  readonly immediate?: boolean;
  /** Keep a displayed view for quick return pans and the neighbour while this view loads. */
  readonly keepNeighbour?: boolean;
  readonly load: (signal: AbortSignal, hold: Hold, optional: Optional) => Promise<T | Blank>;
  /** A visible first read can call complete to start the whole answer while it returns the part on screen. */
  readonly first?: (signal: AbortSignal, hold: Hold, complete: () => void) => Promise<T | Blank>;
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

const isFull = (error: unknown): boolean =>
  error instanceof WindCapacityError || (error instanceof ForecastCapacityError && error.code === 'capacity');
/** When the memory is full, answers that are not visible are removed for a visible one. Another load can have removed them already. */
async function withRoom<T>(requests: RequestCache, isVisible: () => boolean, load: () => Promise<T>): Promise<T> {
  for (const preferUnvisited of [true, false]) {
    try {
      return await load();
    } catch (error) {
      if (!isFull(error) || !isVisible()) throw error;
      /* Give up unused speculation before breaking a displayed comparison. */
      if (!requests.clearHidden(EVICTABLE_KINDS, preferUnvisited)) break;
    }
  }
  return load();
}
/** An answer without some of its tiles is shown, and requested again. */
async function loadAnswer<T>(
  { requests, source, missedTiles }: Pick<MapSourceOptions, 'requests' | 'source' | 'missedTiles'>,
  { frame: { run, moment }, kind, load, first }: Pick<MapRequest<T>, 'frame' | 'kind' | 'load' | 'first'>,
  ...[signal, publish, before, isVisible, onPromote]: Parameters<Load<Retained<T>>>
): Promise<Retained<T> | Blank> {
  /* the request cache decides when a failed tile is requested again */
  for (const { id } of [moment.now, moment.next]) source.cache.clearFailuresFor(run.build.manifest.buildId, id);
  const missed = missedTiles();
  let failure: unknown = null;
  const optional: Optional = async part => {
    try {
      return await part;
    } catch (error) {
      if (signal.aborted || isFull(error) || isUnsent(error)) throw error;
      failure ??= error;
      return null;
    }
  };
  const read = () =>
    withRoom(requests, isVisible, () => {
      failure = null;
      return loadRetained(hold => load(signal, hold, optional), isVisible(), onPromote);
    });
  let answer: Retained<T> | Blank;
  /* At startup, delaying the margin can hold up the next hour. Stage only changes to an established map. */
  if (first && !before && isVisible() && requests.held(kind).length) {
    let whole: ReturnType<typeof read> | undefined;
    const complete = () => {
      if (signal.aborted || whole) return;
      whole = read();
      /* It may fail before the first part settles. Await that failure below. */
      void whole.catch(() => {});
    };
    answer = await loadRetained(hold => first(signal, hold, complete)).catch(error => {
      if (isFull(error)) complete();
      if (!whole) throw error;
      return blank('failed');
    });
    if (whole) {
      if (!isBlank(answer)) {
        before = answer;
        publish(answer);
      }
      answer = await whole;
    }
  } else answer = await read();
  if (missedTiles() !== missed) failure ??= new NoResponse('Tiles are missing on the phone');
  if (!isBlank(answer)) before?.release();
  if (failure === null) return answer;
  if (!isBlank(answer)) publish(answer);
  throw failure;
}

export function createMapSource(options: MapSourceOptions) {
  const { api, requests, runs, clockOf, source } = options;
  const { frameAt, viewAt, dayViewAt } = createFrameResolver({ runs, clockOf });
  return {
    api,
    frameAt,
    /** The hour of the day at a place. */
    hourOf: (place: LatLon, ms: number): number => hourOfDay(clockOf(place), ms),
    viewAt,
    dayViewAt,
    /** The answer for a view. While it is loading, the answer of a neighbouring view is used. */
    read<T>(request: MapRequest<T>): Reading<T> {
      const { kind, frame, what = '', view, max, repeat } = request;
      const key = `${frame.name}|${what}`;
      const loadOwn: Load<Retained<T>> = (...how) => loadAnswer(options, request, ...how);
      const own = requests.read(kind, `${key}|${view.key}`, loadOwn, {
        max,
        wait: request.immediate ? 0 : DELAY_MS,
        blend: !!request.blend,
        keepOnRead: kind === 'field' || !!request.keepNeighbour,
        repeat,
        release: ({ release }) => release()
      });
      const beside =
        own.state === 'ready'
          ? null
          : requests.latestLike<Retained<T>>(kind, `${key}|`, request.keepNeighbour && own.state === 'loading');
      return mapReading(beside ? ready(beside.value, own as Reading<never>) : own, ({ value }) => value);
    },
    ...createLoaders(source)
  };
}
export type MapSource = ReturnType<typeof createMapSource>;
