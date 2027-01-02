/** One airspace tile read on its own: the properties its areas must have. */
import { GeoJSONVT } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import { expect, it } from 'vitest';
import { partsOf } from './tile.ts';

const AREA = { id: 'a', k: 'ctl', c: 'D', n: 'Area', s: 'Area', f: '0 ft GND', t: '7000 ft MSL', lo: 0, r: 400 };
function tileWith(properties: Record<string, string | number>): ArrayBuffer {
  const ring = [
    [11.1, 47.2],
    [11.4, 47.2],
    [11.4, 47.3],
    [11.1, 47.3],
    [11.1, 47.2]
  ];
  const feature = { type: 'Feature', properties, geometry: { type: 'Polygon', coordinates: [ring] } };
  const vt = new GeoJSONVT({ type: 'FeatureCollection', features: [feature] } as never, {
    maxZoom: 7,
    indexMaxZoom: 7,
    indexMaxPoints: 0,
    extent: 8192,
    buffer: 64
  });
  return fromGeojsonVt({ area: vt.getTile(7, 67, 44)! } as never, { version: 2, extent: 8192 }).slice()
    .buffer as ArrayBuffer;
}

it('reads an area with the properties the site writes', () => {
  expect(partsOf(tileWith(AREA), 67, 44)).toMatchObject([{ id: 'a', kind: 'ctl', cls: 'D', name: 'Area' }]);
});

it('fails a tile with an area of an unknown kind or without a limit, rather than lose the area', () => {
  const { t: _, ...noCeiling } = AREA;
  for (const properties of [{ ...AREA, k: 'glider' }, noCeiling, { ...AREA, lo: '0' }])
    expect(() => partsOf(tileWith(properties), 67, 44)).toThrow('Airspace area a has unknown properties');
});
