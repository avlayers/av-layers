/** The basis of all map answers: the run and the frame of an hour, the tiles of a view, and the entry in the request cache. */
import {
  FieldMapSource,
  ForecastCapacityError,
  LiftMapSource,
  type ApiClient,
  type FieldMosaic,
  type LiftMosaic
} from '@av/client';
import { WindCapacityError, WindDataSource } from '@av/client/wind';
import type { LayerId } from '@av/contracts/layers';
import type { Box, LatLon } from '@av/pilot';
import { hourOfDay, type Clock } from '../../clock.ts';
import type { Choice } from '../../feed.ts';
import { blank, mapReading, ready, unserved, type Blank, type Reading } from '../../reading.ts';
import { sideOf, type Moment } from '../frames.ts';
import type { RequestCache } from '../requests.ts';
import { runsWith, type LiveRun, type Runs } from '../runs/index.ts';
import { viewOf, type View } from '../view.ts';
import { loadRetained, type Retain, type Retained } from './retained.ts';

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
interface Question<T> {
  readonly kind: (typeof KINDS)[number];
  /** The question, without the view. */
  readonly about: string;
  readonly view: View;
  readonly load: (signal: AbortSignal, hold: Retain) => Promise<T | Blank>;
  /** Greatest number of cached answers. */
  readonly most: number;
  /** Asks again under a newer run. The question then has another key. */
  readonly again: () => unknown;
}
type Source = ConstructorParameters<typeof FieldMapSource>[0];
export interface MapSourceOptions {
  readonly api: ApiClient;
  readonly requests: RequestCache;
  readonly runs: Runs;
  readonly clockOf: (place: LatLon) => Clock;
  readonly source: Source;
}

/** Delay before a request while the time is dragged, ms. */
const WAIT = 90;

const isFull = (error: unknown): boolean =>
  error instanceof WindCapacityError || (error instanceof ForecastCapacityError && error.code === 'capacity');
/** When the memory is full, answers that are not visible are removed. */
async function withRoom<T>(requests: RequestCache, load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (!isFull(error) || !requests.clear(KINDS)) throw error;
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

export function createMapSource({ api, requests, runs, clockOf, source }: MapSourceOptions) {
  const fields = new FieldMapSource(source);
  const lifts = new LiftMapSource(source);
  /** The finest run with maps for a moment. Runs that have the whole day come first. */
  function frameAt(place: LatLon, ms: number, choice: Choice, isSure = false): Reading<MapFrame> {
    const chain = runs.chain(place, choice, isSure);
    if (chain.state !== 'ready') return chain;
    const speakers = runsWith(chain.value, ms, clockOf(place));
    if (!speakers.length) return blank('outside');
    const first = speakers.find(({ moment: { now, next } }) => now.shown && next.shown);
    if (!first) return unserved('map-days');
    const { run, moment } = first;
    const name = `${run.build.manifest.buildId}|${moment.now.id}|${moment.next.id}`;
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
    ask<T>({ kind, about, view, load, most, again }: Question<T>): Reading<T> {
      const loadAnswer = (signal: AbortSignal) => withRoom(requests, () => loadRetained(hold => load(signal, hold)));
      const options = { most, wait: WAIT, again, drop: ({ free }: Retained<T>) => free() };
      const own = requests.ask<Retained<T>>(kind, `${about}|${view.key}`, loadAnswer, options);
      const beside = own.state === 'ready' ? null : requests.like<Retained<T>>(kind, `${about}|`);
      return mapReading(beside ? ready(beside.value, own as Reading<never>) : own, ({ value }) => value);
    },
    /** A layer over a view; null if the run does not have it. */
    async layer(
      layer: LayerId,
      { frame, view }: MapView,
      signal: AbortSignal,
      hold: Retain
    ): Promise<FieldMosaic | null> {
      const { build } = frame.run;
      if (!build.manifest.layers.includes(layer)) return null;
      const { bounds, metresPerPixel } = view;
      const mosaic = await fields.load({
        build,
        frame: sideOf(layer, frame.moment, build).id,
        layer,
        bounds,
        metresPerPixel,
        priority: 'foreground',
        signal
      });
      if (mosaic === 'unavailable') return null;
      hold(() => mosaic.release());
      return mosaic;
    },
    /** The top of the lift over a view; null if the run does not have it. */
    async lift({ frame, view }: MapView, signal: AbortSignal, hold: Retain): Promise<LiftMosaic | null> {
      const { bounds, metresPerPixel } = view;
      const mosaic = await lifts.load({
        build: frame.run.build,
        frame: frame.moment.now.id,
        bounds,
        metresPerPixel,
        priority: 'foreground',
        signal
      });
      if (mosaic === 'unavailable') return null;
      hold(() => mosaic.release());
      return mosaic;
    },
    wind(hold: Retain): WindDataSource {
      const winds = windsOf(source);
      hold(() => winds.dispose());
      return winds;
    },
    dispose(): void {
      fields.dispose();
      lifts.dispose();
    }
  };
}
export type MapSource = ReturnType<typeof createMapSource>;
