import type { FieldMapSource, FieldMosaic, PinnedBuild } from '@av/client';
import type { Grid, GridGeometry } from '@av/contracts/geometry';
import { prepareGridGeometry } from '@av/contracts/geometry';
import type { LayerId } from '@av/contracts/layers';
import type { Map } from 'maplibre-gl';
import type { ChannelView, MapChannel } from '../../channels/channel';
import { drawable } from '../forecast/forecast-model';
import { linesTraceable } from '@av/client/convergence-lines';
import { ConvergenceLineLayer } from './convergence-lines';
import { liftViewOf, viewCovers } from './lift-map-overlay';
import { SelectionTrace, traceMark } from '../../platform/trace';
import { onSettle } from '../map/settle';
import { constrainedNetwork } from '../../platform/connection';

const LAYER = 'bl-convergence';
/** A frame change this soon after the last one is a scrub: tracing waits until the hour holds this long. */
const SETTLE_MS = 150;
/** Scrub neighbours whose convergence chunks are fetched ahead, so their hour only traces. */
const WARM_FRAMES = 3;

/** The Field's picture on screen, as `LiftRouter.scene()` reports it. */
export interface FieldScene {
  readonly mosaic: { readonly stride: number };
  readonly layer: LayerId;
  readonly frame: string;
  readonly coarse: boolean;
  readonly grid: Grid;
  readonly geometry: GridGeometry;
}

type Lines = Pick<ConvergenceLineLayer, 'show' | 'destroy'>;
type Source = Pick<FieldMapSource, 'load' | 'warm'>;

/** The native grid of `build`, which convergence and its lines are traced on. */
const nativeGrid = (build: PinnedBuild): Grid | undefined => build.manifest.surfaces.find(surface => surface.kind === 'native')?.grid;

/** Whether `build` publishes convergence on a grid fine enough to trace its lines. */
export function convergenceLinesTraceable(build: PinnedBuild | null | undefined): boolean {
  const grid = build ? nativeGrid(build) : undefined;
  return !!build && !!grid && drawable(build, LAYER) && linesTraceable(grid);
}

/** The hour the lines follow, with the layer the Field draws for it; no layer when the Field is hidden. */
interface LinesTarget { readonly build: PinnedBuild; readonly frame: string; readonly layer?: LayerId }

/**
 * Convergence lines over whatever Field shows, at the hour on screen, as MapLibre vectors. It never
 * draws a fill. While the Field shows convergence it traces that picture and loads nothing; otherwise,
 * the Field hidden included, it loads the hour's detailed convergence mosaic itself, traces it and lets
 * it go, so it holds no mosaic between hours, and fetches the scrub neighbours' chunks ahead. A preview
 * (coarse) picture of a new hour shows no lines, and during a scrub tracing waits for the hour to hold.
 * After a pan or zoom this hour's lines stay until the new view's are traced.
 */
export class ConvergenceLinesChannel implements MapChannel {
  private readonly lines: Lines;
  private readonly trace = new SelectionTrace();
  private visible = false;
  private target: LinesTarget | null = null;
  private load: { key: string; controller: AbortController } | null = null;
  /** The key of the lines on screen: `buildId|frame|view`. */
  private traced = '';
  /** The `buildId|frame` of the lines on screen, which may be an earlier view's. */
  private tracedHour = '';
  private intent: readonly string[] = [];
  private warming: AbortController | null = null;
  /** The key whose load failed: not retried until the hour or view changes or `retry()`. */
  private failedKey = '';
  /** The failed key a live answer already retried. */
  private retried = '';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastChange = Number.NEGATIVE_INFINITY;
  private view: ReturnType<typeof liftViewOf> = null;
  private readonly geometries = new WeakMap<Grid, GridGeometry>();
  private disposed = false;
  private readonly offSettle: () => void;

  /** `onFailed` reports whether the hour on screen failed to load its lines. */
  constructor(private readonly map: Map, private readonly source: Source, private readonly fieldScene: () => FieldScene | null, view: ChannelView,
    private readonly onFailed: (failed: boolean) => void = () => {}, lines?: Lines) {
    this.lines = lines ?? new ConvergenceLineLayer(map);
    this.view = liftViewOf(map);
    this.offSettle = onSettle(map, this.settled);
    this.update(view);
  }

  /** Follows the hour on screen; called on every Field state, since its picture can sharpen within one selection. */
  follow(selection: LinesTarget | null): void {
    const changed = selection?.build !== this.target?.build || selection?.frame !== this.target?.frame;
    this.target = selection;
    if (changed) {
      this.fail(''); this.retried = '';
      const now = Date.now(), scrubbing = now - this.lastChange < SETTLE_MS;
      this.lastChange = now;
      this.sync(scrubbing);
    } else this.sync(this.timer !== null);
  }

  /** The app's frame intent, selected hour first. */
  preferFrames(frames: readonly string[]): void { this.intent = frames; }

  update(view: ChannelView): void {
    const visible = view.convergenceLinesVisible && !view.peeking;
    if (visible === this.visible) return;
    this.visible = visible;
    this.sync(false);
  }

  clear(): void {
    this.cancel();
    this.fail('');
    this.hide();
  }

  /** Loads the failed hour's lines again; `once` lets each failure go once, for a live API answer. */
  retry(once = false): void {
    if (!this.failedKey || once && this.retried === this.failedKey) return;
    this.retried = once ? this.failedKey : '';
    this.fail('');
    this.sync(false);
  }

  private fail(key: string): void {
    if (!key !== !this.failedKey) this.onFailed(!!key);
    this.failedKey = key;
  }

  /** `lost` marks lines dropped under the hour still selected: a view change whose load failed. */
  private hide(lost = false): void {
    if (lost && this.tracedHour) traceMark('av:cleared', { frame: this.target?.frame ?? null, layer: 'conv-lines', buildId: this.target?.build.manifest.buildId ?? null });
    this.traced = this.tracedHour = '';
    this.lines.show(null);
  }

  destroy(): void {
    if (this.disposed) return;
    this.clear();
    this.disposed = true;
    this.offSettle();
    this.lines.destroy();
  }

  private readonly settled = (): void => {
    const next = liftViewOf(this.map);
    if (!next || (this.view && viewCovers(this.view, next))) return;
    this.view = next;
    this.sync(false);
  };

  private cancel(): void {
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
    this.load?.controller.abort();
    this.load = null;
    this.warming?.abort();
    this.warming = null;
  }

  /** Puts the target hour's lines on screen, now or once a scrub settles. */
  private sync(defer: boolean): void {
    if (this.disposed) return;
    const target = this.target;
    if (!this.visible || !target || !convergenceLinesTraceable(target.build)) { this.clear(); return; }
    const hour = `${target.build.manifest.buildId}|${target.frame}`, key = `${hour}|${this.view?.key ?? ''}`;
    if (target.layer === LAYER) {
      // The Field shows convergence: its own detailed picture of this hour, or no lines yet.
      this.cancel(); this.fail('');
      const scene = this.fieldScene(), fieldKey = `field|${key}`;
      const usable = scene && scene.layer === LAYER && scene.frame === target.frame && !scene.coarse;
      // Lines of another hour must not sit over this one, even while a scrub settles.
      if (this.tracedHour !== hour) this.hide();
      if (!usable) return;
      if (defer) { this.later(); return; }
      this.traced = fieldKey; this.tracedHour = hour;
      this.lines.show({ ...scene, mosaic: scene.mosaic as FieldMosaic });
      this.trace.mark('av:uploaded', { build: target.build, layer: 'conv-lines', frame: target.frame }, this.view?.key);
      return;
    }
    if (this.traced === key && !this.load) return;
    // Lines of another hour must not sit over this one.
    if (this.tracedHour !== hour) this.hide();
    if (this.load?.key === key || this.failedKey === key) return;
    this.cancel();
    if (defer) { this.later(); return; }
    this.fetch(target, hour, key);
  }

  private later(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; this.sync(false); }, SETTLE_MS);
  }

  private fetch(target: LinesTarget, hour: string, key: string): void {
    const view = this.view ?? (this.view = liftViewOf(this.map)), grid = nativeGrid(target.build);
    if (!view || !grid) return;
    const controller = new AbortController();
    this.load = { key, controller };
    void this.source.load({ build: target.build, layer: LAYER, frame: target.frame, bounds: view.bounds, metresPerPixel: view.metresPerPixel, priority: 'foreground', signal: controller.signal }).then(result => {
      if (this.load?.controller !== controller) { if (result !== 'unavailable') result.release(); return; }
      this.load = null;
      if (result === 'unavailable') { this.fail(key); this.hide(true); return; }
      try {
        this.traced = key; this.tracedHour = hour; this.retried = ''; this.fail('');
        let geometry = this.geometries.get(grid);
        if (!geometry) this.geometries.set(grid, geometry = prepareGridGeometry(grid));
        this.lines.show({ mosaic: result, layer: LAYER, grid, geometry });
        this.trace.mark('av:uploaded', { build: target.build, layer: 'conv-lines', frame: target.frame }, view.key);
      } finally { result.release(); }
      if (!constrainedNetwork()) void this.warm(target, view);
    }, () => { if (this.load?.controller === controller) { this.load = null; this.fail(key); this.hide(true); } });
  }

  /** Fetches the next hours' convergence chunks, one hour at a time. */
  private async warm(target: LinesTarget, view: NonNullable<ReturnType<typeof liftViewOf>>): Promise<void> {
    const controller = this.warming = new AbortController(), { signal } = controller;
    try {
      for (const frame of this.intent.filter(frame => frame !== target.frame).slice(0, WARM_FRAMES)) {
        if (signal.aborted) return;
        await this.source.warm({ build: target.build, layer: LAYER, frame, bounds: view.bounds, metresPerPixel: view.metresPerPixel, priority: 'background', signal });
      }
    } catch { /* The hour's own load reports its failure. */ }
  }
}
