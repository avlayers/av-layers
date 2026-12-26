/** The basis of all map answers: the run and the frame of an hour, the view, and the entry in the request cache. */
import { ForecastCapacityError, type ApiClient, type WindDataCache } from '@av/client';
import { WindCapacityError } from '@av/client/wind';
import type { LayerId } from '@av/contracts/layers';
import { latLon, type Box, type LatLon } from '@av/pilot';
import { mix } from '@av/sky/math';
import { hourOfDay, type Clock } from '../../clock.ts';
import type { Choice } from '../../feed.ts';
import {
  blank,
  isBlank,
  lackOf,
  mapReading,
  ready,
  unserved,
  valueOf,
  type Blank,
  type Reading
} from '../../reading.ts';
import type { Moment } from '../frames.ts';
import { NoResponse } from '../network.ts';
import type { Load, RequestCache } from '../requests.ts';
import { runsWith, type LiveRun, type RunAtMoment, type Runs } from '../runs/index.ts';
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
  /** The finest run lacks the layer. */
  readonly isSubstitute: boolean;
}
export interface MapView {
  readonly view: View;
  readonly frame: MapFrame;
}
/** Kinds of map answers. All of them hold winds or tiles in memory. */
const KINDS = ['hours', 'wind', 'ridge', 'field', 'lines'] as const;
/** Waits for a part of an answer that can be shown without it: null if its request failed. */
export type Optional = <T>(part: Promise<T | null>) => Promise<T | null>;
interface MapRequest<T> {
  readonly kind: (typeof KINDS)[number];
  readonly frame: MapFrame;
  readonly view: View;
  /** What is read, where a kind has several, for example a layer or a height. */
  readonly what?: string;
  readonly load: (signal: AbortSignal, hold: Hold, optional: Optional) => Promise<T | Blank>;
  /** Greatest number of cached answers. */
  readonly max: number;
  /** Reads the same data from a newer run, which has another key. */
  readonly repeat: () => unknown;
}
/** `isSure` asks the server whether the place is excluded, if that is not known yet. */
interface Asked {
  readonly isSure?: boolean;
  readonly layer?: LayerId | undefined;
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

/** The middle of a box, and the middles of its ninths. */
const SHARES = [1 / 2, 1 / 6, 5 / 6];
const placesIn = ([x0, y0, x1, y1]: Box): readonly LatLon[] =>
  SHARES.flatMap(down => SHARES.map(across => latLon([mix(x0, x1, across), mix(y0, y1, down)])));
const isOutside = (answer: Reading<unknown>): boolean => answer.state === 'blank' && answer.why === 'outside';

const isShown = ({ moment: { now, next } }: RunAtMoment): boolean => now.shown && next.shown;
const hasLayer = ({ build }: LiveRun, layer: LayerId): boolean => build.manifest.layers.includes(layer);
/** A run can replace a finer one that lacks a layer if its cells are at most twice as large. Few models have visibility, so any can. */
const canReplace = (one: LiveRun, finest: LiveRun, layer: LayerId): boolean =>
  hasLayer(one, layer) && (layer === 'visibility' || one.gridKm <= 2 * finest.gridKm);

/** Delay before a request while the time is dragged, ms. */
export const DELAY_MS = 90;

const isFull = (error: unknown): boolean =>
  error instanceof WindCapacityError || (error instanceof ForecastCapacityError && error.code === 'capacity');
/** When the memory is full, answers that are not visible are removed. Another load can have removed them already. */
async function withRoom<T>(requests: RequestCache, load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (!isFull(error)) throw error;
    requests.clearHidden(KINDS);
    return load();
  }
}
/** An answer without some of its tiles is shown, and requested again. */
async function loadAnswer<T>(
  { requests, source, missedTiles }: Pick<MapSourceOptions, 'requests' | 'source' | 'missedTiles'>,
  { frame: { run, moment }, load }: Pick<MapRequest<T>, 'frame' | 'load'>,
  ...[signal, publish, before]: Parameters<Load<Retained<T>>>
): Promise<Retained<T> | Blank> {
  /* the request cache decides when a failed tile is requested again */
  for (const { id } of [moment.now, moment.next]) source.cache.clearFailuresFor(run.build.manifest.buildId, id);
  const missed = missedTiles();
  let failure: unknown = null;
  const optional: Optional = async part => {
    try {
      return await part;
    } catch (error) {
      if (signal.aborted || isFull(error)) throw error;
      failure ??= error;
      return null;
    }
  };
  const answer = await withRoom(requests, () => {
    failure = null;
    return loadRetained(hold => load(signal, hold, optional));
  });
  if (missedTiles() !== missed) failure ??= new NoResponse('Tiles are missing on the phone');
  if (!isBlank(answer)) before?.release();
  if (failure === null) return answer;
  if (!isBlank(answer)) publish(answer);
  throw failure;
}

export function createMapSource(options: MapSourceOptions) {
  const { api, requests, runs, clockOf, source } = options;
  const frameOf = ({ run, moment }: RunAtMoment, ms: number, isSubstitute = false): MapFrame => {
    /* the phone can lack tiles of the same run, so its answers are not used for those of the server */
    const name = [run.build.manifest.buildId, run.isStored ? 'stored' : '', moment.now.id, moment.next.id].join('|');
    return { run, moment, at: ms, name, isSubstitute };
  };
  /** The finest run with maps for a moment. Runs that have the whole day come first. If it lacks the layer, another one that has it. */
  function frameAt(
    place: LatLon,
    ms: number,
    choice: Choice,
    { isSure = false, layer }: Asked = {}
  ): Reading<MapFrame> {
    const chain = runs.chain(place, choice, isSure);
    if (chain.state !== 'ready') return chain;
    const clock = clockOf(place);
    const candidates = runsWith(chain.value, ms, clock);
    if (!candidates.length) return blank('outside');
    const finest = candidates.find(isShown);
    if (!finest) return unserved('map-days');
    if (!layer || hasLayer(finest.run, layer)) return ready(frameOf(finest, ms));
    if (choice.model) return unserved('layer');
    const all = runs.over(place);
    const others = runsWith(valueOf(all) ?? [], ms, clock).filter(isShown);
    const other = others.find(({ run }) => canReplace(run, finest.run, layer));
    return other ? ready(frameOf(other, ms, true)) : (lackOf(all) ?? unserved('layer'));
  }
  return {
    api,
    frameAt,
    /** The hour of the day at a place. */
    hourOf: (place: LatLon, ms: number): number => hourOfDay(clockOf(place), ms),
    /**
     * The view for a box, and its run, which has `layer`: the one at the middle, or at another place in it if no forecast has the middle, such
     * as the sea.
     */
    viewAt(box: Box, ms: number, choice: Choice, layer?: LayerId): Reading<MapView> {
      const view = viewOf(box);
      const isIn = (place: LatLon): boolean => !isOutside(runs.chain(place, choice, true));
      const place = isIn(view.middle) ? view.middle : (placesIn(box).find(isIn) ?? view.middle);
      return mapReading(frameAt(place, ms, choice, { isSure: true, layer }), frame => ({ view, frame }));
    },
    /** The answer for a view. While it is loading, the answer of a neighbouring view is used. */
    read<T>(request: MapRequest<T>): Reading<T> {
      const { kind, frame, what = '', view, max, repeat } = request;
      const key = `${frame.name}|${what}`;
      const loadOwn: Load<Retained<T>> = (...how) => loadAnswer(options, request, ...how);
      const own = requests.read(kind, `${key}|${view.key}`, loadOwn, {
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
