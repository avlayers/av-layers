import type { Map as MapLibreMap } from 'maplibre-gl';
import type { ChannelView, MapChannel } from '../../channels/channel';
import type { AirspaceLayer } from './airspace-layer';

/** The ⋯ Airspace switch on the map: loads the layer module on the first show, then shows and hides it (hidden while peeking). */
export class AirspaceChannel implements MapChannel {
  private layer: AirspaceLayer | null = null;
  private loading = false;
  private destroyed = false;
  private view: ChannelView | null = null;

  constructor(private readonly map: MapLibreMap) {}

  update(view: ChannelView): void {
    this.view = view;
    const on = view.airspaceVisible && !view.peeking;
    if (this.layer) { this.layer.setTheme(view.theme); this.layer.show(on); return; }
    if (!on || this.loading) return;
    this.loading = true;
    void import('./airspace-layer').then(({ AirspaceLayer }) => {
      if (this.destroyed) return;
      this.layer = new AirspaceLayer(this.map, this.view!.theme);
      this.update(this.view!);
    }, () => { this.loading = false; });
  }

  /** Airspace is static: it stays through suspension. */
  clear(): void {}

  destroy(): void {
    this.destroyed = true;
    this.layer?.destroy();
  }
}
