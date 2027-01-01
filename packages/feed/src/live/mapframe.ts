/** Shared map frame and viewport run resolution, independent of map tile readers so XC loads without `tilereaders.ts`. */
import type { LayerId } from '@av/contracts/layers';
import { normalizeLon } from '@av/contracts/geometry';
import { xcDayIndex, zoneDayWindow, type XcDay } from '@av/contracts/xc-day';
import { latLon, type Box, type LatLon } from '@av/pilot';
import { mix } from '@av/air/math';
import type { Clock } from '../clock.ts';
import type { Choice } from '../feed.ts';
import { lackOf, LOADING, mapReading, ready, unserved, valueOf, type Reading } from '../reading.ts';
import type { Moment } from './frames.ts';
import { beyondRuns, nameOf, runsWith, type LiveRun, type RunAtMoment, type Runs } from './runs/index.ts';
import { viewOf, type View } from './view.ts';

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
/** Request cache kinds that hold tiles/winds/XC tiles in memory under `PreparationBudget`. */
export const EVICTABLE_KINDS = ['hours', 'wind', 'ridge', 'field', 'lines', 'xc-overview', 'xc-detail'] as const;

/** `isSure` asks the server whether the place is excluded, if that is not known yet. */
interface Asked {
  readonly isSure?: boolean;
  readonly layer?: LayerId | undefined;
}
interface ResolverOptions {
  readonly runs: Runs;
  readonly clockOf: (place: LatLon) => Clock;
}

/** The middle of a box, and the middles of its ninths. */
const SHARES = [1 / 2, 1 / 6, 5 / 6];
const placesIn = ([x0, y0, x1, y1]: Box): readonly LatLon[] =>
  SHARES.flatMap(down => SHARES.map(across => latLon([mix(x0, x1, across), mix(y0, y1, down)])));
const isOutside = (answer: Reading<unknown>): boolean => answer.state === 'blank' && answer.why === 'outside';

const isShown = ({ moment: { now, next } }: RunAtMoment): boolean => now.shown && next.shown;
const hasLayer = ({ build }: LiveRun, layer: LayerId): boolean => build.manifest.layers.includes(layer);
/** Limit loss of resolution when a run lacks a layer. Few models have visibility, so any can supply it. */
const MAX_GRID_RATIO = 2;
const canReplace = (one: LiveRun, finest: LiveRun, layer: LayerId): boolean =>
  hasLayer(one, layer) && (layer === 'visibility' || one.gridKm <= MAX_GRID_RATIO * finest.gridKm);

export function createFrameResolver({ runs, clockOf }: ResolverOptions) {
  const frameOf = (at: RunAtMoment, ms: number): MapFrame => ({ ...at, at: ms, name: nameOf(at) });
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
    if (!candidates.length) return beyondRuns(chain);
    const finest = candidates.find(isShown);
    /* a later run may show the hour once it has loaded; a failed one keeps the gap, after which launches read their own forecasts */
    if (!finest) return lackOf(chain)?.state === 'loading' ? LOADING : unserved('map-days');
    if (!layer || hasLayer(finest.run, layer)) return ready(frameOf(finest, ms));
    if (choice.model) return unserved('layer');
    const all = runs.over(place);
    const others = runsWith(valueOf(all) ?? [], ms, clock).filter(isShown);
    const other = others.find(({ run }) => canReplace(run, finest.run, layer));
    return other ? ready(frameOf(other, ms)) : (lackOf(all) ?? unserved('layer'));
  }
  /**
   * The view for a box, and its run, which has `layer`: the one at the middle, or at another place in it if no forecast has the middle, such
   * as the sea.
   */
  function viewAt(box: Box, ms: number, choice: Choice, layer?: LayerId): Reading<MapView> {
    const view = viewOf(box);
    const isIn = (place: LatLon): boolean => !isOutside(runs.chain(place, choice, true));
    const place = isIn(view.middle) ? view.middle : (placesIn(box).find(isIn) ?? view.middle);
    return mapReading(frameAt(place, ms, choice, { isSure: true, layer }), frame => ({ view, frame }));
  }
  /**
   * The view for Day mode, and its run: the one at `ms`, or at noon if `ms` is not in the chosen day at the middle of the box. A run can start
   * or end between the two, so the other moment is next. While a later run that may have the first moment loads, it waits; a failed one
   * falls back to the other moment.
   */
  function dayViewAt(box: Box, ms: number, choice: Choice, day: XcDay): Reading<MapView> {
    const zone = Math.round(normalizeLon(viewOf(box).middle.lon) / 15);
    const { startMs, noonMs, endMs } = zoneDayWindow(zone, xcDayIndex(zone, day));
    const [first, second] = ms >= startMs && ms < endMs ? [ms, noonMs] : [noonMs, ms];
    const seen = viewAt(box, first, choice);
    if (seen.state !== 'blank') return seen;
    const other = viewAt(box, second, choice);
    return other.state === 'ready' ? other : seen;
  }
  return { frameAt, viewAt, dayViewAt };
}
