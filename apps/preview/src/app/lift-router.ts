import type { PinnedBuild, PreparationBudget } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import type { ChannelView } from '../channels/channel';
import type { LiftSurface } from '../channels/lift-surface';
import type { LiftMapOverlay, NumericReadout } from '../features/lift-map/lift-map-overlay';
import type { OverlayState, PreviewDraw, RasterSelection } from '../channels/overlay-state';
import { emptyOverlay } from '../stores/app-store';
import type { MapTheme } from '../themes/registry';

type Target = 'lift' | 'raster';
/**
 * What a fallback report counts: `build` or `frame` handed to the raster, `device` when the GPU fails the numeric
 * map shader (the CPU host then draws it), `cpu` when the CPU host fails too.
 */
export type FallbackScope = 'build' | 'frame' | 'device' | 'cpu';

/** The app's callbacks for the surface on screen; the router passes each surface its own gated copy. */
export interface SurfaceCallbacks {
  onState(state: OverlayState): void;
  beforeReveal(selection: RasterSelection): void;
  onSelectedPending(pending: boolean, selection: RasterSelection | null): void;
  /**
   * Called once per build, or per frame, that the numeric map hands to the raster fallback, and once per
   * page with `cpu` when neither the GPU nor the CPU can draw the numeric map, after which every build draws from the
   * raster (on a build without lift rasters, the map shows a notice). The app reports `device` itself.
   */
  onRasterFallback?(build: PinnedBuild, layer: LayerId, scope: FallbackScope): void;
  /** Called once per page when neither the GPU nor the CPU can draw the numeric map, so fields with no raster stop being offered. */
  onDeviceUnavailable?(): void;
}

/**
 * Routes the forecast layer channel per build and layer: layers the numeric map draws (lift,
 * scalar fields) on builds with readable map-data go to it, everything else (older builds,
 * palette-only layers) to the palette raster. A build the numeric map cannot draw falls back to
 * the raster for good, and a frame it fails to load falls back for that frame, while the build
 * has raster tiles of the layer; a layer without them stays on the numeric map, which reports
 * the failure. Only the active surface's callbacks reach the app; the previous surface keeps its
 * drawn scene until the new one shows something, and a retiring numeric map stops loading.
 * A hidden Field (`liftVisible` false; peeking is not hidden) loads nothing: the numeric map holds its
 * mosaics, the raster lets go, the app sees an empty state, and showing it again selects the latest hour.
 */
export class LiftRouter implements LiftSurface {
  readonly lift: LiftMapOverlay;
  readonly raster: LiftSurface;
  private target: Target = 'raster';
  private last: RasterSelection | null = null;
  private intent: readonly string[] = [];
  private near = 0;
  /** Cleared once the active surface displays or gives up, so a switch never flashes an empty map. */
  private retiring: Target | null = null;
  /** Build ids, and `buildId|frame` keys, that draw from the raster. */
  private readonly fallback = new Set<string>();
  private deviceReported = false;
  private deviceDropped = false;
  private hidden = false;
  private readonly latest: Record<Target, OverlayState | null> = { lift: null, raster: null };
  private readonly pending: Record<Target, [boolean, RasterSelection | null]> = { lift: [false, null], raster: [false, null] };

  constructor(private readonly app: SurfaceCallbacks, lift: (callbacks: SurfaceCallbacks) => LiftMapOverlay, raster: (callbacks: SurfaceCallbacks) => LiftSurface, private readonly budget?: PreparationBudget) {
    this.lift = lift(this.gate('lift'));
    this.raster = raster(this.gate('raster'));
  }

  /** Which surface draws `layer` of `build`. */
  targetFor(build: PinnedBuild, layer: LayerId, frame?: string): Target {
    const group = this.lift.groupFor(layer);
    if (group === null) return 'raster';
    const id = `${build.manifest.buildId}|${group}`;
    if (!build.templates[layer]) return 'lift';
    return !this.fallback.has(id) && !(frame !== undefined && this.fallback.has(`${id}|${frame}`)) && !this.lift.unavailable(build, layer) ? 'lift' : 'raster';
  }

  select(build: PinnedBuild, layer: LayerId, frame: string): void {
    this.last = { build, layer, frame };
    if (this.hidden) return;
    const switched = this.switchTo(this.targetFor(build, layer, frame));
    // A held lift map stores the intent, so its select warms the right neighbours once.
    if (switched && this.target === 'lift') this.lift.preferPreviewFrames(this.intent, this.near);
    this.surface(this.target).select(build, layer, frame);
    if (switched && this.target === 'raster') this.raster.preferPreviewFrames(this.intent, this.near);
    // A surface whose state did not change emits nothing: settle the switch on its latest state.
    const latest = this.latest[this.target];
    if (switched && latest) this.state(this.target, latest, true);
  }

  /** The lift map's `retry`; the raster's tiles retry in MapLibre. */
  retry(): void { if (!this.hidden && this.target === 'lift') this.lift.retry(); }

  isPrepared(build: PinnedBuild, layer: LayerId, frame: string): boolean {
    return this.surface(this.targetFor(build, layer, frame)).isPrepared(build, layer, frame);
  }

  prepare(layer: LayerId, frame: string): void {
    if (this.hidden) return;
    const target = this.last ? this.targetFor(this.last.build, layer, frame) : this.target;
    if (target === this.target) this.surface(target).prepare(layer, frame);
  }

  preferPreviewFrames(frames: readonly string[], near = frames.length): void {
    this.intent = [...frames]; this.near = near;
    if (!this.hidden) this.surface(this.target).preferPreviewFrames(frames, near);
  }

  /** The numeric map's scene, when it is the surface on screen; null otherwise. */
  scene(): ReturnType<LiftMapOverlay['scene']> {
    return this.target === 'lift' ? this.lift.scene() : null;
  }

  /** The numeric map's value under a point, when it is the surface on screen; null otherwise. */
  readAt(lat: number, lon: number): NumericReadout | null {
    return this.target === 'lift' ? this.lift.readAt(lat, lon) : null;
  }

  drawPreview(build: PinnedBuild, layer: LayerId, frame: string, target: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, width: number, height: number): PreviewDraw {
    return this.surface(this.previewSurface(build, layer, frame)).drawPreview(build, layer, frame, target, width, height);
  }

  previewKey(build: PinnedBuild, layer: LayerId, frame: string): string | null {
    return this.surface(this.previewSurface(build, layer, frame)).previewKey?.(build, layer, frame) ?? null;
  }

  /** Day previews of the selected build and layer come from the surface on screen, which has that build loaded, even for frames the other surface would draw. */
  private previewSurface(build: PinnedBuild, layer: LayerId, frame: string): Target {
    return this.last?.build === build && this.last.layer === layer ? this.target : this.targetFor(build, layer, frame);
  }

  refresh(): void { this.both(surface => surface.refresh()); }
  update(view: ChannelView): void {
    this.both(surface => surface.update(view));
    if (view.liftVisible === !this.hidden) return;
    this.hidden = !view.liftVisible;
    if (this.hidden) this.hide(); else this.show();
  }
  setOpacity(value: number): void { this.both(surface => surface.setOpacity(value)); }
  setTheme(theme: MapTheme): void { this.both(surface => surface.setTheme(theme)); }
  setWindActive(active: boolean, numericResident?: boolean): void { this.both(surface => surface.setWindActive(active, numericResident)); }

  /** Frees from the surface off screen first, then from the active one for what is still needed. */
  relievePressure(requiredBytes = 1): boolean {
    const before = this.budget?.used ?? 0;
    const idle = this.surface(this.target === 'lift' ? 'raster' : 'lift').relievePressure(requiredBytes);
    if (idle && this.budget && before - this.budget.used >= requiredBytes) return true;
    const rest = this.budget ? Math.max(1, requiredBytes - (before - this.budget.used)) : requiredBytes;
    return this.surface(this.target).relievePressure(rest) || idle;
  }

  clear(release?: boolean): void {
    this.last = null; this.retiring = null;
    this.both(surface => surface.clear(release));
  }

  destroy(): void { this.both(surface => surface.destroy()); }

  private hide(): void {
    const retiring = this.retiring;
    this.retiring = null;
    for (const target of new Set<Target>([this.target, ...(retiring ? [retiring] : [])])) {
      // The numeric map keeps its mosaics, so showing the Field again is instant; the raster's tiles are cheap to fetch again.
      if (target === 'lift') this.lift.hold(); else this.raster.clear();
    }
    this.app.onSelectedPending(false, null);
    this.app.onState(emptyOverlay);
  }

  private show(): void {
    const [pending, selection] = this.pending[this.target];
    this.app.onSelectedPending(pending, selection);
    const last = this.last;
    if (last) this.select(last.build, last.layer, last.frame);
    const latest = this.latest[this.target];
    if (latest) this.state(this.target, latest, true);
  }

  private surface(target: Target): LiftSurface { return target === 'lift' ? this.lift : this.raster; }

  private both(action: (surface: LiftSurface) => void): void {
    let failure: unknown = null;
    for (const surface of [this.lift, this.raster]) { try { action(surface); } catch (error) { failure ??= error; } }
    if (failure) throw failure;
  }

  private gate(from: Target): SurfaceCallbacks {
    return {
      onState: state => this.state(from, state),
      beforeReveal: selection => { if (from === this.target && !this.hidden) this.app.beforeReveal(selection); },
      onSelectedPending: (pending, selection) => {
        this.pending[from] = [pending, selection];
        if (from === this.target && !this.hidden) this.app.onSelectedPending(pending, selection);
      }
    };
  }

  private switchTo(target: Target): boolean {
    if (target === this.target) return false;
    // With two surfaces, a retiring one is always `target`: switching back retires the other instead.
    this.retiring = this.target;
    this.target = target;
    if (this.retiring === 'lift') this.lift.hold();
    const [pending, selection] = this.pending[target];
    this.app.onSelectedPending(pending, selection);
    return true;
  }

  private state(from: Target, state: OverlayState, replay = false): void {
    if (!replay) this.latest[from] = state;
    if (from !== this.target || this.hidden) return;
    const last = this.last;
    const whole = !!last && this.lift.unavailable(last.build, last.layer);
    if (from === 'lift' && !replay && state.replacementFailed && this.lift.deviceUnavailable && !this.deviceDropped) {
      this.deviceDropped = true;
      try { this.app.onDeviceUnavailable?.(); } catch { /* the fallback below still runs */ }
      // Counted here, raster or not: a build without lift rasters never reaches the fallback below.
      if (last && !this.deviceReported) {
        this.deviceReported = true;
        try { this.app.onRasterFallback?.(last.build, last.layer, 'cpu'); } catch { /* reporting never blocks the fallback */ }
      }
    }
    if (from === 'lift' && !replay && state.replacementFailed && last && this.lift.draws(last.layer) && last.build.templates[last.layer] && (whole || this.lift.lastFailure === 'frame')) {
      // No readable map-data: this build draws from the palette raster from now on. A frame it
      // cannot draw falls back for that frame; memory pressure or a network failure keeps the lift map.
      const id = `${last.build.manifest.buildId}|${this.lift.groupFor(last.layer)}`, key = whole ? id : `${id}|${last.frame}`;
      const scope: FallbackScope = this.lift.deviceUnavailable ? 'cpu' : whole ? 'build' : 'frame';
      const reported = scope === 'cpu' ? this.deviceReported : this.fallback.has(key);
      this.fallback.add(key);
      if (scope === 'cpu') this.deviceReported = true;
      if (!reported) try { this.app.onRasterFallback?.(last.build, last.layer, scope); } catch { /* reporting never blocks the fallback */ }
      this.switchTo('raster');
      this.raster.select(last.build, last.layer, last.frame);
      this.raster.preferPreviewFrames(this.intent, this.near);
      const latest = this.latest.raster;
      if (latest) this.state('raster', latest, true);
      return;
    }
    if (this.retiring && (state.displayed || (state.replacementFailed && !replay))) {
      const retiring = this.retiring;
      this.retiring = null;
      this.surface(retiring).clear();
    }
    // Until the new surface draws, the map still shows what the retiring one displayed.
    const shown = this.retiring ? this.latest[this.retiring]?.displayed ?? null : null;
    this.app.onState(shown && !state.displayed ? { ...state, displayed: shown } : state);
  }
}
