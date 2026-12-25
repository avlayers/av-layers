/** What every answer of the map is made with: the run and frame behind an hour, its tiles, and its place among the other questions. */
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
import type { Asks } from '../asks.ts';
import { momentIn } from '../frames.ts';
import { wholeDayFirst, type LiveRun, type Runs } from '../runs.ts';
import { viewOf, type View } from '../view.ts';
import { holding, type Held, type Hold } from './hold.ts';

/** The frame of a run that stands for a moment. Maps are drawn hour by hour, so one frame says it all. */
export interface Shot {
  readonly run: LiveRun;
  readonly frame: string;
  /** The moment, epoch ms, and the hour of the day there. */
  readonly at: number;
  readonly hour: number;
  /** Run and frame in one word. */
  readonly name: string;
}
export interface Look {
  readonly view: View;
  readonly shot: Shot;
}
interface Question<T> {
  readonly kind: string;
  /** What is asked, whatever the view. */
  readonly about: string;
  readonly view: View;
  readonly load: (signal: AbortSignal, hold: Hold) => Promise<T | Blank>;
  /** Answers that are kept. */
  readonly most: number;
  /** Asks the same once more: under a newer run it is another question. */
  readonly again: () => unknown;
}
type Source = ConstructorParameters<typeof FieldMapSource>[0];
export interface DoorOptions {
  readonly api: ApiClient;
  readonly asks: Asks;
  readonly runs: Runs;
  readonly clockOf: (place: LatLon) => Clock;
  readonly source: Source;
}

/** A finger that races through the hours loads only where it rests, ms. */
const WAIT = 90;
/** Answers that hold winds or tiles. */
const HEAVY = ['hours', 'wind', 'ridge', 'field', 'lift', 'lines'];

const isFull = (error: unknown): boolean =>
  error instanceof WindCapacityError || (error instanceof ForecastCapacityError && error.code === 'capacity');
/** When the memory is full, answers nobody looks at make room for a new one. */
async function withRoom<T>(asks: Asks, load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (!isFull(error) || !asks.clear(HEAVY)) throw error;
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

export function createDoor({ api, asks, runs, clockOf, source }: DoorOptions) {
  const fields = new FieldMapSource(source);
  const lifts = new LiftMapSource(source);
  /** The finest run that has maps for a moment, those that hold the whole day first. */
  function shotAt(place: LatLon, ms: number, choice: Choice): Reading<Shot> {
    const chain = runs.chain(place, choice);
    if (chain.state !== 'ready') return chain;
    const clock = clockOf(place);
    const found = [...chain.value].sort(wholeDayFirst(ms, clock)).flatMap(run => {
      const moment = momentIn(run.build, ms);
      return moment ? [{ run, frame: moment.now }] : [];
    });
    if (!found.length) return blank('outside');
    const first = found.find(({ frame }) => frame.shown);
    if (!first) return unserved('map-days');
    const { run, frame } = first;
    return ready({
      run,
      frame: frame.id,
      at: ms,
      hour: hourOfDay(clock, ms),
      name: `${run.build.manifest.buildId}|${frame.id}`
    });
  }
  return {
    api,
    shotAt,
    /** The view a box asks for and the frame behind it. `whose` place decides which run is read, the middle by default. */
    look(box: Box, ms: number, choice: Choice, whose?: LatLon): Reading<Look> {
      const view = viewOf(box);
      const shot = shotAt(whose ?? view.middle, ms, choice);
      return shot.state === 'ready' ? ready({ view, shot: shot.value }) : shot;
    },
    /** The answer for a view. Until it is here the one for a view beside it stands in. */
    ask<T>({ kind, about, view, load, most, again }: Question<T>): Reading<T> {
      const loadHeld = (signal: AbortSignal) => withRoom(asks, () => holding(hold => load(signal, hold)));
      const options = { most, wait: WAIT, again, drop: ({ free }: Held<T>) => free() };
      const own = asks.ask<Held<T>>(kind, `${about}|${view.key}`, loadHeld, options);
      const beside = own.state === 'ready' ? null : asks.like<Held<T>>(kind, `${about}|`);
      return mapReading(beside ? ready(beside.value, own as Reading<never>) : own, ({ value }) => value);
    },
    /** One layer of a view, or null when the run has none. */
    async layer(layer: LayerId, { shot, view }: Look, signal: AbortSignal, hold: Hold): Promise<FieldMosaic | null> {
      const { build } = shot.run;
      if (!build.manifest.layers.includes(layer)) return null;
      const { bounds, metresPerPixel } = view;
      const { frame } = shot;
      const mosaic = await fields.load({ build, frame, layer, bounds, metresPerPixel, priority: 'foreground', signal });
      if (mosaic === 'unavailable') return null;
      hold(() => mosaic.release());
      return mosaic;
    },
    /** Tops of lift in a view, or null when the run has none. */
    async lift({ shot, view }: Look, signal: AbortSignal, hold: Hold): Promise<LiftMosaic | null> {
      const { bounds, metresPerPixel } = view;
      const { frame, run } = shot;
      const mosaic = await lifts.load({
        build: run.build,
        frame,
        bounds,
        metresPerPixel,
        priority: 'foreground',
        signal
      });
      if (mosaic === 'unavailable') return null;
      hold(() => mosaic.release());
      return mosaic;
    },
    wind(hold: Hold): WindDataSource {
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
export type Door = ReturnType<typeof createDoor>;
