import type { Map as MapLibreMap } from 'maplibre-gl';
import type { ChannelView, MapChannel } from '../../channels/channel';
import type { AirspaceLayer } from './airspace-layer';
import { AIRSPACE_MIN_ZOOM } from './airspace-release';

/**
 * The Layers Airspace switch on the map: loads the layer module on the first show, then shows and hides it (hidden while
 * peeking). `onFailed` hears when the layer code or a tile in view failed to load, so the switch can say the blank there
 * is unknown.
 */
export class AirspaceChannel implements MapChannel {
  private layer: AirspaceLayer | null = null;
  private failedIn: typeof import('./airspace-layer').airspaceFailedIn | null = null;
  private loading = false;
  private codeFailed = false;
  private destroyed = false;
  private view: ChannelView | null = null;
  private failed = false;
  private stopWatching: (() => void) | null = null;

  constructor(private readonly map: MapLibreMap, private readonly onFailed: (failed: boolean) => void = () => undefined) {
    map.on('moveend', this.check);
  }

  /** Loads the layer code or tiles that failed again, once the network is back. */
  retry(): void {
    if (this.layer) this.layer.retry();
    else if (!this.destroyed && this.view?.airspaceVisible && !this.view.peeking) this.load();
  }

  update(view: ChannelView): void {
    if (this.destroyed) return;
    this.view = view;
    const on = view.airspaceVisible && !view.peeking, theme = view.theme;
    if (this.layer) { this.layer.setTheme(theme); this.layer.show(on); this.check(); return; }
    if (!view.airspaceVisible) this.codeFailed = false;
    this.check();
    if (!on || this.codeFailed) return;
    this.load();
  }

  /** Airspace is static: it stays through suspension. */
  clear(): void {}

  destroy(): void {
    this.destroyed = true;
    this.map.off('moveend', this.check);
    this.stopWatching?.();
    this.layer?.destroy();
  }

  private load(): void {
    if (this.loading) return;
    this.loading = true;
    void import('./airspace-layer').then(({ AirspaceLayer, airspaceFailedIn }) => {
      if (this.destroyed) return;
      this.loading = false;
      this.codeFailed = false;
      this.layer = new AirspaceLayer(this.map, this.view!.theme);
      this.failedIn = airspaceFailedIn;
      this.stopWatching = this.layer.watchFailed(this.check);
      this.update(this.view!);
    }, () => {
      if (this.destroyed) return;
      this.loading = false;
      if (this.view?.airspaceVisible) this.codeFailed = true;
      this.check();
    });
  }

  private readonly check = (): void => {
    const on = !!(this.view?.airspaceVisible && !this.view.peeking);
    const bounds = on && this.failedIn ? this.map.getBounds?.() : undefined;
    const now = on && (this.codeFailed || !!(bounds && this.map.getZoom() >= AIRSPACE_MIN_ZOOM
      && this.failedIn!({ west: bounds.getWest(), south: bounds.getSouth(), east: bounds.getEast(), north: bounds.getNorth() })));
    if (now !== this.failed) { this.failed = now; this.onFailed(now); }
  };
}
