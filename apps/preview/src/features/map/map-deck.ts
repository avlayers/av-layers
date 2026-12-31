import { MapLibreOverlay } from '@deck.gl/maplibre';
import type { LayersList } from '@deck.gl/core';
import type { Map } from 'maplibre-gl';

/** Contributors in draw order; each owns one slot of the shared layer list. */
type DeckOwner = 'lift' | 'wind';
const ORDER: readonly DeckOwner[] = ['lift', 'wind'];

/**
 * The map's one deck.gl overlay. deck.gl allows a single interleaved `MapLibreOverlay` per map,
 * so the lift map and the wind share it: each sets its own layers and the host joins them.
 * The overlay mounts interleaved, falling back to an overlaid canvas, on the first `attach`.
 */
export class MapDeck {
  private overlay: MapLibreOverlay | null = null;
  private mode: boolean | null = null;
  private lost = false;
  private readonly layers = new globalThis.Map<DeckOwner, LayersList>();
  private readonly owners = new Set<DeckOwner>();
  private readonly rendered = new Set<(success: boolean) => void>();

  private readonly contextLost = (): void => {
    this.lost = true;
    for (const listener of this.rendered) listener(false);
  };

  constructor(private readonly map: Map) {
    map.on?.('webglcontextlost', this.contextLost);
    map.on?.('webglcontextrestored', this.contextLost);
  }

  /** True when mounted interleaved, so layers may take a MapLibre `beforeId`. */
  get interleaved(): boolean { return this.mode === true; }
  get mounted(): boolean { return !this.lost && !!this.overlay && this.map.hasControl(this.overlay); }

  /** Joins `owner` and mounts the overlay if needed; false when it cannot mount. */
  attach(owner: DeckOwner): boolean {
    if (this.lost) return false;
    if (!this.overlay) this.overlay = this.mount(true) ?? this.mount(false);
    if (this.overlay) this.owners.add(owner);
    return !!this.overlay;
  }

  setLayers(owner: DeckOwner, layers: LayersList): void {
    if (this.lost) return;
    if (!layers.length && !this.layers.get(owner)?.length) return;
    this.layers.set(owner, layers);
    this.push();
  }

  /** Re-adds the overlay after a style replacement removed it, and reinstalls the layers. */
  restore(): boolean {
    if (this.lost || !this.overlay) return false;
    try {
      if (!this.map.hasControl(this.overlay)) this.map.addControl(this.overlay);
      this.push();
      return true;
    } catch { return false; }
  }

  /** Report completed frames and draw failures to the wind renderer. */
  onAfterRender(listener: (success: boolean) => void): () => void {
    this.rendered.add(listener);
    return () => this.rendered.delete(listener);
  }

  /** Drops `owner`'s layers; the last owner out removes the overlay. */
  detach(owner: DeckOwner): void {
    if (!this.owners.delete(owner)) return;
    this.layers.delete(owner);
    if (this.owners.size) { this.push(); return; }
    const overlay = this.overlay;
    this.overlay = null; this.mode = null;
    try { if (overlay) this.map.removeControl(overlay); overlay?.finalize(); } catch { /* map already removed the control */ }
  }

  private push(): void {
    if (this.lost) return;
    this.overlay?.setProps({ layers: ORDER.flatMap(owner => this.layers.get(owner) ?? []) });
  }

  private mount(interleaved: boolean): MapLibreOverlay | null {
    try {
      let failed = false;
      const notify = (success: boolean) => {
        if (this.overlay === overlay) for (const listener of this.rendered) listener(this.lost ? false : success);
        else if (!success) failed = true;
      };
      const overlay = new MapLibreOverlay({
        interleaved,
        layers: ORDER.flatMap(owner => this.layers.get(owner) ?? []),
        // MapLibre can retire a bound tile buffer. Keep deck from restoring the deleted handle after drawing.
        onBeforeRender: ({ gl }) => { if (interleaved) gl.bindBuffer(gl.ARRAY_BUFFER, null); },
        onAfterRender: () => notify(true),
        onError: (_, layer) => { if (!layer || this.layers.get('wind')?.includes(layer)) notify(false); }
      });
      this.map.addControl(overlay);
      if (failed) { this.map.removeControl(overlay); return null; }
      this.mode = interleaved;
      return overlay;
    } catch {
      return null;
    }
  }
}

const decks = new WeakMap<Map, MapDeck>();

/** The shared deck overlay host for `map`. */
export function mapDeck(map: Map): MapDeck {
  let deck = decks.get(map);
  if (!deck) { deck = new MapDeck(map); decks.set(map, deck); }
  return deck;
}
