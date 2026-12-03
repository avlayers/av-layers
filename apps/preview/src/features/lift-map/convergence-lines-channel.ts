import type { FieldMapSource, FieldMosaic, PinnedBuild } from '@av/client';
import type { Grid, GridGeometry } from '@av/contracts/geometry';
import { prepareGridGeometry } from '@av/contracts/geometry';
import type { LayerId } from '@av/contracts/layers';
import type { Map } from 'maplibre-gl';
import type { ChannelView, MapChannel } from '../../channels/channel';
import { drawable } from '../forecast/forecast-model';
import { ConvergenceLineLayer, linesTraceable } from './convergence-lines';
import { liftViewOf, viewCovers } from './lift-map-overlay';
import { SelectionTrace } from '../../platform/trace';

const LAYER = 'bl-convergence';
/** A frame change this soon after the last one is a scrub: tracing waits until the hour holds this long. */
const SETTLE_MS = 150;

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
type Source = Pick<FieldMapSource, 'load'>;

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
 * it go, so it holds no mosaic between hours. A preview (coarse) picture shows no lines, and during a scrub
 * tracing waits for the hour to hold.
 */
export class ConvergenceLinesChannel implements MapChannel {
  private readonly lines: Lines;
  private readonly trace = new SelectionTrace();
  private visible = false;
  private target: LinesTarget | null = null;
  private load: { key: string; controller: AbortController } | null = null;
  /** The key of the lines on screen: `buildId|frame|view`. */
  private traced = '';
  /** The key whose load failed: not retried until the hour or view changes. */
  private failedKey = '';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastChange = Number.NEGATIVE_INFINITY;
  private view: ReturnType<typeof liftViewOf> = null;
  private readonly geometries = new WeakMap<Grid, GridGeometry>();
  private disposed = false;

  constructor(private readonly map: Map, private readonly source: Source, private readonly fieldScene: () => FieldScene | null, view: ChannelView, lines?: Lines) {
    this.lines = lines ?? new ConvergenceLineLayer(map);
    this.view = liftViewOf(map);
    map.on('moveend', this.moveEnd);
    this.update(view);
  }

  /** Follows the hour on screen; called on every Field state, since its picture can sharpen within one selection. */
  follow(selection: LinesTarget | null): void {
    const changed = selection?.build !== this.target?.build || selection?.frame !== this.target?.frame;
    this.target = selection;
    if (changed) {
      const now = Date.now(), scrubbing = now - this.lastChange < SETTLE_MS;
      this.lastChange = now;
      this.sync(scrubbing);
    } else this.sync(this.timer !== null);
  }

  update(view: ChannelView): void {
    const visible = view.convergenceLinesVisible && !view.peeking;
    if (visible === this.visible) return;
    this.visible = visible;
    this.sync(false);
  }

  clear(): void {
    this.cancel();
    this.traced = ''; this.failedKey = '';
    this.lines.show(null);
  }

  destroy(): void {
    if (this.disposed) return;
    this.clear();
    this.disposed = true;
    this.map.off('moveend', this.moveEnd);
    this.lines.destroy();
  }

  private readonly moveEnd = (): void => {
    const next = liftViewOf(this.map);
    if (!next || (this.view && viewCovers(this.view, next))) return;
    this.view = next;
    this.sync(false);
  };

  private cancel(): void {
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
    this.load?.controller.abort();
    this.load = null;
  }

  /** Puts the target hour's lines on screen, now or once a scrub settles. */
  private sync(defer: boolean): void {
    if (this.disposed) return;
    const target = this.target;
    if (!this.visible || !target || !convergenceLinesTraceable(target.build)) { this.clear(); return; }
    const key = `${target.build.manifest.buildId}|${target.frame}|${this.view?.key ?? ''}`;
    if (target.layer === LAYER) {
      // The Field shows convergence: its own detailed picture of this hour, or no lines yet.
      this.cancel();
      const scene = this.fieldScene(), fieldKey = `field|${key}`;
      const usable = scene && scene.layer === LAYER && scene.frame === target.frame && !scene.coarse;
      // Lines of another hour must not sit over this one, even while a scrub settles.
      if (!usable || this.traced !== fieldKey) { this.traced = ''; this.lines.show(null); }
      if (!usable) return;
      if (defer) { this.later(); return; }
      this.traced = fieldKey;
      this.lines.show({ ...scene, mosaic: scene.mosaic as FieldMosaic });
      this.trace.mark('av:uploaded', { build: target.build, layer: 'conv-lines', frame: target.frame });
      return;
    }
    if (this.traced === key && !this.load) return;
    // Lines of another hour must not sit over this one.
    if (this.traced !== key) { this.traced = ''; this.lines.show(null); }
    if (this.load?.key === key || this.failedKey === key) return;
    this.cancel();
    if (defer) { this.later(); return; }
    this.fetch(target, key);
  }

  private later(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; this.sync(false); }, SETTLE_MS);
  }

  private fetch(target: LinesTarget, key: string): void {
    const view = this.view ?? (this.view = liftViewOf(this.map)), grid = nativeGrid(target.build);
    if (!view || !grid) return;
    const controller = new AbortController();
    this.load = { key, controller };
    void this.source.load({ build: target.build, layer: LAYER, frame: target.frame, bounds: view.bounds, metresPerPixel: view.metresPerPixel, priority: 'background', signal: controller.signal }).then(result => {
      if (this.load?.controller !== controller) { if (result !== 'unavailable') result.release(); return; }
      this.load = null;
      if (result === 'unavailable') { this.failedKey = key; return; }
      try {
        this.traced = key;
        let geometry = this.geometries.get(grid);
        if (!geometry) this.geometries.set(grid, geometry = prepareGridGeometry(grid));
        this.lines.show({ mosaic: result, layer: LAYER, grid, geometry });
        this.trace.mark('av:uploaded', { build: target.build, layer: 'conv-lines', frame: target.frame });
      } finally { result.release(); }
    }, () => { if (this.load?.controller === controller) { this.load = null; this.failedKey = key; } });
  }
}
