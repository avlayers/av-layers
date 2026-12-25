/** The basis of all map answers: the run and the frame of an hour, the tiles of a view, and the entry in the request cache. */
import {
  FieldMapSource,
  ForecastCapacityError,
  LiftMapSource,
  type ApiClient,
  type FieldMosaic,
  type LiftMosaic,
  type WindDataCache
} from '@av/client';
import { WindCapacityError, WindDataSource } from '@av/client/wind';
import type { LayerId } from '@av/contracts/layers';
import type { Box, LatLon } from '@av/pilot';
import { hourOfDay, type Clock } from '../../clock.ts';
import type { Choice } from '../../feed.ts';
import { blank, isBlank, mapReading, ready, unserved, type Blank, type Reading } from '../../reading.ts';
import { sideOf, type Moment } from '../frames.ts';
import { NoResponse } from '../network.ts';
import type { RequestCache } from '../requests.ts';
import { runsWith, type LiveRun, type Runs } from '../runs/index.ts';
import { viewOf, type View } from '../view.ts';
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
type Source = ConstructorParameters<typeof FieldMapSource>[0];
export interface MapSourceOptions {
  readonly api: ApiClient;
  readonly requests: RequestCache;
  readonly runs: Runs;
  readonly clockOf: (place: LatLon) => Clock;
  readonly source: Source & { readonly cache: WindDataCache };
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

const windsOf = ({ baseUrl, cache, budget, fetchImpl, request }: Source): WindDataSource =>
  new WindDataSource(baseUrl, {
    cache,
    ...(budget ? { budget } : {}),
    ...(fetchImpl ? { fetchImpl } : {}),
    ...(request ? { request } : {}),
    coalesceSpans: true,
    priority: 'foreground'
  });

/** Holds a mosaic for its answer; null if the run does not have it. */
function held<T extends { release(): void }>(mosaic: T | 'unavailable', hold: Hold): T | null {
  if (mosaic === 'unavailable') return null;
  hold(() => mosaic.release());
  return mosaic;
}
interface WindHeights {
  /** Heights above the ground, m. */
  readonly heights: readonly number[];
  /** Also the height of the ground, for `groundAt`. */
  readonly withGround?: boolean;
}

export function createMapSource({ api, requests, runs, clockOf, source, missedTiles }: MapSourceOptions) {
  const fields = new FieldMapSource(source);
  const lifts = new LiftMapSource(source);
  const winds = (hold: Hold): WindDataSource => {
    const made = windsOf(source);
    hold(() => made.dispose());
    return made;
  };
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
    read<T>({ kind, frame, what = '', view, load, max, repeat }: MapRequest<T>): Reading<T> {
      const { buildId } = frame.run.build.manifest;
      const loadAnswer = async (signal: AbortSignal, publish: (part: Retained<T>) => void) => {
        /* the request cache decides when a failed tile is requested again */
        for (const { id } of [frame.moment.now, frame.moment.next]) source.cache.clearFailuresFor(buildId, id);
        const missed = missedTiles();
        const answer = await withRoom(requests, () => loadRetained(hold => load(signal, hold)));
        if (missedTiles() === missed) return answer;
        /* without a signal: shown with the tiles that the phone has, and requested again */
        if (!isBlank(answer)) publish(answer);
        throw new NoResponse('Tiles are missing on the phone');
      };
      const wait = { ms: DELAY_MS, for: `${what}|${view.key}` };
      const options = { max, wait, repeat, release: ({ release }: Retained<T>) => release() };
      const key = `${frame.name}|${what}`;
      const own = requests.read<Retained<T>>(kind, `${key}|${view.key}`, loadAnswer, options);
      const beside = own.state === 'ready' ? null : requests.latestLike<Retained<T>>(kind, `${key}|`);
      return mapReading(beside ? ready(beside.value, own as Reading<never>) : own, ({ value }) => value);
    },
    /** A layer over a view; null if the run does not have it. */
    async layer(
      layer: LayerId,
      { frame, view }: MapView,
      signal: AbortSignal,
      hold: Hold
    ): Promise<FieldMosaic | null> {
      const { build } = frame.run;
      if (!build.manifest.layers.includes(layer)) return null;
      const { bounds, metresPerPixel } = view;
      const { id } = sideOf(layer, frame.moment, build);
      const request = { build, frame: id, layer, bounds, metresPerPixel, priority: 'foreground', signal } as const;
      return held(await fields.load(request), hold);
    },
    /** The top of the lift over a view; null if the run does not have it. */
    async lift({ frame, view }: MapView, signal: AbortSignal, hold: Hold): Promise<LiftMosaic | null> {
      const { bounds, metresPerPixel } = view;
      const { build } = frame.run;
      const { id } = frame.moment.now;
      const request = { build, frame: id, bounds, metresPerPixel, priority: 'foreground', signal } as const;
      return held(await lifts.load(request), hold);
    },
    winds,
    /** Winds at 10 m and at other heights above the ground; null if the run does not have them. */
    async surfaceWinds(
      { frame, view }: MapView,
      { heights, withGround = false }: WindHeights,
      signal: AbortSignal,
      hold: Hold
    ): Promise<WindDataSource | null> {
      const { build, isStored: overview = false } = frame.run;
      const made = winds(hold);
      const { id } = frame.moment.now;
      /* areas on the phone have the averaged winds of a wide view */
      const request = { build, frame: id, bounds: view.bounds, height: 'surface', overview, signal } as const;
      if ((await made.load(request)) !== 'ready') return null;
      await Promise.all([made.loadHeights(heights, signal), withGround && made.warmTerrain(signal)]);
      return made;
    },
    dispose(): void {
      fields.dispose();
      lifts.dispose();
    }
  };
}
export type MapSource = ReturnType<typeof createMapSource>;
