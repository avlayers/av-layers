import type { PinnedBuild } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import type { ChannelView } from '../channels/channel';
import type { LiftSurface } from '../channels/lift-surface';
import type { LiftMapOverlay, NumericReadout } from '../features/lift-map/lift-map-overlay';
import type { OverlayState, RasterSelection } from '../channels/overlay-state';
import { emptyOverlay } from '../stores/app-store';
import type { MapTheme } from '../themes/registry';

export type FallbackScope = 'device' | 'cpu';

export interface SurfaceCallbacks {
  onState(state: OverlayState): void;
  beforeReveal(selection: RasterSelection): void;
  onSelectedPending(pending: boolean, selection: RasterSelection | null): void;
  onFallback?(build: PinnedBuild, layer: LayerId, scope: FallbackScope): void;
  onDeviceUnavailable?(): void;
}

/** Hold the last mosaics while the Field is hidden and resume at the latest selection. */
export class LiftRouter implements LiftSurface {
  private readonly lift: LiftMapOverlay;
  private last: RasterSelection | null = null;
  private latest: OverlayState | null = null;
  private pending: [boolean, RasterSelection | null] = [false, null];
  private deviceDropped = false;
  private hidden = false;

  constructor(private readonly app: SurfaceCallbacks, lift: (callbacks: SurfaceCallbacks) => LiftMapOverlay) {
    this.lift = lift({
      onState: state => {
        this.latest = state;
        if (this.hidden) return;
        if (state.replacementFailed && this.lift.deviceUnavailable && !this.deviceDropped) {
          this.deviceDropped = true;
          app.onDeviceUnavailable?.();
          if (this.last) app.onFallback?.(this.last.build, this.last.layer, 'cpu');
        }
        app.onState(state);
      },
      beforeReveal: selection => { if (!this.hidden) app.beforeReveal(selection); },
      onSelectedPending: (pending, selection) => {
        this.pending = [pending, selection];
        if (!this.hidden) app.onSelectedPending(pending, selection);
      }
    });
  }

  select(build: PinnedBuild, layer: LayerId, frame: string): void {
    this.last = { build, layer, frame };
    if (!this.hidden) this.lift.select(build, layer, frame);
  }

  update(view: ChannelView): void {
    this.lift.update(view);
    if (view.liftVisible === !this.hidden) return;
    this.hidden = !view.liftVisible;
    if (this.hidden) {
      this.lift.hold();
      this.app.onSelectedPending(false, null);
      this.app.onState(emptyOverlay);
    } else {
      this.app.onSelectedPending(...this.pending);
      if (this.last) this.lift.select(this.last.build, this.last.layer, this.last.frame);
      if (this.latest) this.app.onState(this.latest);
    }
  }

  retry(): void { if (!this.hidden) this.lift.retry(); }
  get retryable(): boolean { return !this.hidden && this.lift.retryable; }
  isPrepared(build: PinnedBuild, layer: LayerId, frame: string): boolean { return this.lift.isPrepared(build, layer, frame); }
  prepare(layer: LayerId, frame: string) { if (!this.hidden) return this.lift.prepare(layer, frame); }
  preferPreviewFrames(frames: readonly string[], near = frames.length): void {
    if (!this.hidden) this.lift.preferPreviewFrames(frames, near);
  }
  prepareTerrain(signal: AbortSignal) { return this.lift.prepareTerrain(signal); }
  scene() { return this.lift.scene(); }
  readAt(lat: number, lon: number): NumericReadout | null { return this.lift.readAt(lat, lon); }
  refresh(): void { this.lift.refresh(); }
  setOpacity(value: number): void { this.lift.setOpacity(value); }
  setTheme(theme: MapTheme): void { this.lift.setTheme(theme); }
  setWindActive(): void { this.lift.setWindActive(); }
  relievePressure(requiredBytes = 1): boolean { return this.lift.relievePressure(requiredBytes); }
  clear(): void { this.last = null; this.lift.clear(); }
  destroy(): void { this.lift.destroy(); }
}
