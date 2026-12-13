import { beforeEach, expect, it, vi } from 'vitest';
import { precipFieldFromRates, type PrecipField } from './precip-field';
import { StormBoltLayer } from './storm-bolt-layer';
import { stormBoltBeforeId } from './sky-layer-order';

// Node has no canvas: a context that records nothing and hands back blank pixels.
beforeEach(() => vi.stubGlobal('OffscreenCanvas', class {
  constructor(readonly width: number, readonly height: number) {}
  getContext() {
    return new Proxy({ getImageData: (_x: number, _y: number, w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }) }, {
      get: (target, key) => key in target ? target[key as 'getImageData'] : () => {},
      set: () => true
    });
  }
}));

/** A map that keeps its layers in order, and the GeoJSON each source last got. */
function fakeMap(ids: string[]) {
  const layers = [...ids], data = new Map<string, unknown>(), visibility = new Map<string, string>();
  const map = {
    layers, data, visibility,
    getLayer: (id: string) => layers.includes(id) ? { id } : undefined,
    getSource: (id: string) => data.has(id) ? { setData: (next: unknown) => data.set(id, next) } : undefined,
    hasImage: vi.fn(() => false), addImage: vi.fn(),
    addSource: (id: string, source: { data: unknown }) => data.set(id, source.data),
    addLayer: (layer: { id: string; layout: { visibility: string } }, before?: string) => {
      layers.splice(before ? layers.indexOf(before) : layers.length, 0, layer.id);
      visibility.set(layer.id, layer.layout.visibility);
    },
    setLayoutProperty: (id: string, _key: string, value: string) => visibility.set(id, value),
    removeLayer: (id: string) => layers.splice(layers.indexOf(id), 1),
    removeSource: (id: string) => data.delete(id)
  };
  return map;
}
const field = (key: string, storms: number): PrecipField => ({
  ...precipFieldFromRates(new Float32Array(16), 4, 4, { west: 0, south: 0, east: 1, north: 1 }, key),
  ...storms ? { bolts: { candidates: Array.from({ length: storms }, (_, i) => ({ lon: i * 3, lat: 0, rate: 1, id: i })), floorM: 12_000 } } : {}
});

it('draws bolts above rain lines and below flying sites, whichever arrives first', () => {
  const before = fakeMap(['av-rain-contours-halo', 'aero-strip', 'peak-minor']);
  expect(stormBoltBeforeId(before as never)).toBe('peak-minor');
  before.layers.splice(2, 0, 'av-sites-dot');
  expect(stormBoltBeforeId(before as never)).toBe('av-sites-dot');
  new StormBoltLayer(before as never).paint(field('a', 2), true);
  expect(before.layers).toEqual(['av-rain-contours-halo', 'aero-strip', 'av-storm-bolts', 'av-sites-dot', 'peak-minor']);
});

it('adds nothing until a field storms, swaps data per field, follows rain visibility and clears', () => {
  const map = fakeMap(['peak-minor']), layer = new StormBoltLayer(map as never);
  layer.paint(field('dry', 0), true);
  expect(map.layers).toEqual(['peak-minor']);
  const stormy = field('wet', 3);
  layer.paint(stormy, true);
  expect((map.data.get('av-storm-bolts') as GeoJSON.FeatureCollection).features).toHaveLength(3);
  expect(map.addImage).toHaveBeenCalledOnce();
  // A dry hour after a stormy one empties the bolts rather than leaving them.
  layer.paint(field('dry', 0), false);
  expect((map.data.get('av-storm-bolts') as GeoJSON.FeatureCollection).features).toHaveLength(0);
  expect(map.visibility.get('av-storm-bolts')).toBe('none');
  layer.setVisible(true);
  expect(map.visibility.get('av-storm-bolts')).toBe('visible');
  layer.clear();
  expect(map.layers).toEqual(['peak-minor']);
});
