import type { Map as MapLibreMap } from 'maplibre-gl';
import type { FieldMapSource, PinnedBuild, PreparationBudget } from '@av/client';
import type { PrecipField } from './precip-field';
import { RainAnimator } from './rain-animator';
import { RainContourLayer } from './rain-contour-layer';
import { RainCuffLayer } from './rain-cuff-layer';
// Eager: loading the bolt layer lazily saved 457 B gzip of first forecast but added 1,309 B of lazy chunks.
import { StormBoltLayer } from './storm-bolt-layer';
import { hasRain, RainFieldSource, type CancellableLoad } from './rain-field-source';
import { pilotHorizonFrameOrder, type ViewportBounds } from './synoptic-sampler';
import type { ChannelStyles } from '../../themes/theme';

export interface LiveRainRenderState {
  readonly styles: ChannelStyles;
  readonly opacity: number;
  readonly visible: boolean;
}

/**
 * Precipitation (`precip-rate`) controller: picks the frame's `PrecipField` from `RainFieldSource`
 * (foreground fetch or horizon warming) and hands it to the cuff layer, the contour layer and the
 * screen-space `RainAnimator`. With `supported = false` it only manages visibility and teardown.
 */
export class RainLayerController {
  private readonly animator: RainAnimator | null;
  private readonly source: RainFieldSource | null;
  private readonly cuff: RainCuffLayer;
  private readonly contours: RainContourLayer;
  private readonly bolts: StormBoltLayer;
  private activeField: PrecipField | null = null;
  private activeFgHandles: CancellableLoad[] = [];
  private activeWarmHandles: CancellableLoad[] = [];
  private jobToken = 0;
  private warmToken = 0;
  private disposed = false;

  constructor(
    map: MapLibreMap,
    supported: boolean,
    options: {
      styles: ChannelStyles;
      opacity: number;
      visible: boolean;
      budget?: PreparationBudget;
      fields: FieldMapSource;
    }
  ) {
    this.animator = supported
      ? new RainAnimator(map, { darkChrome: options.styles.darkChrome, opacity: options.opacity, visible: options.visible })
      : null;
    this.source = supported ? new RainFieldSource(map, { fields: options.fields, budget: options.budget }) : null;
    this.cuff = new RainCuffLayer(map, options.budget);
    this.contours = new RainContourLayer(map);
    this.bolts = new StormBoltLayer(map);
  }

  findCachedField(build: PinnedBuild, frame: string, raw: ViewportBounds): PrecipField | null {
    if (!hasRain(build) || !this.source) return null;
    return this.source.find(build, frame, raw, this.activeField);
  }

  /** Synchronously paints a cached `PrecipField` in 0 ms without yielding across an async boundary. */
  tryPaintCached(
    build: PinnedBuild,
    frame: string,
    raw: ViewportBounds,
    state: LiveRainRenderState
  ): boolean {
    if (this.disposed || !this.source) return false;
    if (!hasRain(build)) {
      this.clear();
      return true;
    }
    if (!state.visible) {
      this.syncStyleAndVisibility(state.styles, state.opacity, false);
      return true;
    }
    const hit = this.findCachedField(build, frame, raw);
    if (!hit) return false;
    this.cancelForegroundHandles();
    this.jobToken++;
    this.activeField = hit;
    this.applyField(hit, state.styles, state.opacity, state.visible);
    return true;
  }

  pauseWarming(): void {
    this.warmToken++;
    for (const handle of this.activeWarmHandles.splice(0)) handle.cancel();
  }

  async refresh(
    build: PinnedBuild,
    frame: string,
    raw: ViewportBounds,
    initial: LiveRainRenderState,
    readLive?: () => LiveRainRenderState | null
  ): Promise<boolean> {
    const source = this.source;
    if (this.disposed || !source) return false;
    if (!initial.visible) {
      this.syncStyleAndVisibility(initial.styles, initial.opacity, false);
      return false;
    }

    if (this.tryPaintCached(build, frame, raw, initial)) return true;

    if (!hasRain(build)) {
      this.clear();
      return false;
    }

    const crop = source.planCrop(build, raw);
    if (!crop) return false;

    this.pauseWarming();
    this.cancelForegroundHandles();
    const token = ++this.jobToken;
    const handles: CancellableLoad[] = [];
    this.activeFgHandles = handles;

    const field = await source.decode(build, frame, crop, 'foreground', handles, () => !this.disposed && token === this.jobToken);
    if (this.activeFgHandles === handles) this.activeFgHandles = [];
    if (!field || this.disposed || token !== this.jobToken) return false;

    const live = readLive ? readLive() : initial;
    if (!live) return false;

    this.activeField = field;
    this.applyField(field, live.styles, live.opacity, live.visible);
    return true;
  }

  /**
   * Politely warms `precip-rate` fields across the forecast horizon in pilot scrub order
   * (`+1..+8h` and multi-day same-hour jumps first) at low priority, one frame at a time; `frames` warms only those.
   */
  warmHorizon(build: PinnedBuild, anchorFrame: string, raw: ViewportBounds, frames?: readonly string[]): void {
    const source = this.source;
    if (this.disposed || !source || !hasRain(build)) return;
    const crop = source.planCrop(build, raw);
    if (!crop) return;

    this.pauseWarming();
    const token = this.warmToken;
    const current = () => !this.disposed && token === this.warmToken && build.expiresAtMs > Date.now();
    const ordered = frames ?? pilotHorizonFrameOrder(build, anchorFrame);

    void (async () => {
      let first = true;
      for (const frame of ordered) {
        if (!current()) return;
        if (this.findCachedField(build, frame, raw)) continue;
        // Cached tiles can resolve every decode in one task. Give input and paint a turn between fields.
        if (!first) {
          await new Promise(resolve => setTimeout(resolve, 0));
          if (!current()) return;
        }
        first = false;
        const handles: CancellableLoad[] = [];
        this.activeWarmHandles = handles;
        await source.decode(build, frame, crop, 'background', handles, current);
        if (this.activeWarmHandles === handles) this.activeWarmHandles = [];
      }
    })();
  }

  repaintCurrent(styles: ChannelStyles, opacity: number, visible: boolean): void {
    this.animator?.setDarkChrome(styles.darkChrome);
    this.animator?.setOpacity(opacity);
    if (this.activeField && visible) {
      this.cuff.paint(this.activeField, styles, opacity, visible);
      this.contours.paint(this.activeField, styles, visible);
      this.bolts.paint(this.activeField, visible);
    }
    this.syncStyleAndVisibility(styles, opacity, visible);
  }

  /** The storm level of the shown rain under a point of `build`'s `frame`, and whether it was read from a coarse level; null off a storm. */
  stormAt(build: PinnedBuild, frame: string, lat: number, lon: number): { level: number; coarse: boolean } | null {
    const field = this.activeField, bolts = field?.key.startsWith(`${build.manifest.buildId}:${frame}:`) ? field.bolts : undefined;
    const level = bolts?.levelAt(lat, lon) ?? 0;
    return level ? { level, coarse: bolts!.stride > 1 } : null;
  }

  /** Over a Field the fill and drops draw lighter (`skyOverField`); the rims stay. Applies on the next style sync. */
  setFill(fill: number): void {
    this.cuff.fill = fill;
    this.animator?.setFill(fill);
  }

  /** Pauses or resumes the screen-space raindrop loop without hiding or releasing retained precipitation data. */
  setPaused(paused: boolean): void {
    this.animator?.setPaused(paused);
  }

  syncStyleAndVisibility(styles: ChannelStyles, opacity: number, visible: boolean): void {
    this.animator?.setDarkChrome(styles.darkChrome);
    this.animator?.setOpacity(opacity);
    this.animator?.setVisible(visible);
    this.cuff.syncStyle(opacity, visible);
    this.contours.syncStyle(styles, opacity, visible);
    this.bolts.setVisible(visible);
  }

  /** Evicts offscreen cached rain cuff bitmaps and decoded fields to free at least `requiredBytes`, keeping the active field. */
  relievePressure(requiredBytes = 1): number {
    const freedCuff = this.cuff.relievePressure(requiredBytes);
    const remaining = Math.max(0, requiredBytes - freedCuff);
    const freedFields = remaining > 0 ? (this.source?.relievePressure(remaining, this.activeField?.key ?? '') ?? 0) : 0;
    return freedCuff + freedFields;
  }

  /** Hides rain; `release` also drops the retained decoded fields (page suspension). */
  clear(release = false): void {
    this.jobToken++;
    this.pauseWarming();
    this.cancelForegroundHandles();
    this.activeField = null;
    this.animator?.setField(null);
    this.contours.clear();
    this.bolts.clear();
    this.cuff.clear();
    if (release) this.source?.release();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clear();
    this.animator?.destroy();
    this.source?.dispose();
  }

  private cancelForegroundHandles(): void {
    for (const handle of this.activeFgHandles.splice(0)) handle.cancel();
  }

  private applyField(field: PrecipField, styles: ChannelStyles, opacity: number, visible: boolean): void {
    this.animator?.setDarkChrome(styles.darkChrome);
    this.animator?.setField(field);
    this.cuff.paint(field, styles, opacity, visible);
    this.contours.paint(field, styles, visible);
    this.bolts.paint(field, visible);
    this.syncStyleAndVisibility(styles, opacity, visible);
  }
}
