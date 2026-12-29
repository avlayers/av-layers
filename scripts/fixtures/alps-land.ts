/**
 * Height tiles, map tiles, airspace and ridge tiles for the Alpine test forecast, from the files of `@av/sample`. Tests use them as the
 * responses of the public tile hosts and of the airspace release.
 */
import type { BrowserContext } from 'playwright';
import { GeoJSONVT } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import { PNG } from 'pngjs';
import { latLon, metresPerUnit, WORLD, type Pos } from '@av/pilot';
import { AIRSPACE, ORIGIN, pointsOf, reliefFrom } from '@av/sample';
import { sampleAssets } from '@av/sample/assets';
import { ACROSS, SIDE, type Face } from '../../packages/feed/src/live/maps/ridge/tile.ts';
import { ridgeIndex, ridgeTile } from '../../packages/feed/test/ridge.ts';

interface Answer {
  readonly status: number;
  readonly type: string;
  readonly body: Buffer;
}
const answer = (type: string, body: Uint8Array): Answer => ({ status: 200, type, body: Buffer.from(body) });
const json = (value: unknown): Answer => answer('application/json', Buffer.from(JSON.stringify(value)));
const HEIGHTS = 'https://tiles.mapterhorn.com/';
const LAND = 'https://tiles.openfreemap.org/';
const SIZE = 512;
const PLAIN = 500;
const DEEPEST = 10;
const assets = sampleAssets();
const relief = reliefFrom(assets.heights);

/** A tile in the Terrarium format: 256 × red + green + blue / 256 − 32,768 m. Outside of the region the ground is flat. */
function heightTile(z: number, x: number, y: number): Buffer {
  const png = new PNG({ width: SIZE, height: SIZE });
  const step = WORLD / 2 ** z / SIZE;
  for (let j = 0, k = 0; j < SIZE; j++)
    for (let i = 0; i < SIZE; i++, k += 4) {
      const v = (relief.at((x * SIZE + i + 0.5) * step, (y * SIZE + j + 0.5) * step) ?? PLAIN) + 32_768;
      png.data[k] = v >> 8;
      png.data[k + 1] = v & 255;
      png.data[k + 2] = Math.floor((v % 1) * 256);
      png.data[k + 3] = 255;
    }
  return PNG.sync.write(png, { deflateLevel: 1, filterType: 0 });
}

type Row = readonly number[];
interface Feature {
  readonly type: 'Feature';
  readonly properties: Record<string, string | number>;
  readonly geometry: { readonly type: string; readonly coordinates: unknown };
}
const feature = (type: string, coordinates: unknown, properties: Feature['properties']): Feature => ({
  type: 'Feature',
  properties,
  geometry: { type, coordinates }
});
const lonLat = ([x, y]: Pos): readonly [lon: number, lat: number] => {
  const { lat, lon } = latLon([ORIGIN[0] + x, ORIGIN[1] + y]);
  return [lon, lat];
};
const line = (properties: Feature['properties']) => (row: Row) =>
  feature('LineString', pointsOf(row).map(lonLat), properties);
const lake = (row: Row) => {
  const ring = pointsOf(row).map(lonLat);
  return feature('Polygon', [[...ring, ring[0]!]], { class: 'lake' });
};
const point = (x: number, y: number, properties: Feature['properties']) => feature('Point', lonLat([x, y]), properties);

const { map } = assets;
const road = (kind: string, name: string) => (map.roads[kind] ?? []).map(line({ class: name }));
const layers: Readonly<Record<string, readonly Feature[]>> = {
  water: map.lakes.map(lake),
  waterway: map.rivers.map(line({ class: 'river' })),
  transportation: [
    ...road('m', 'motorway'),
    ...road('t', 'secondary'),
    ...road('p', 'secondary'),
    ...road('s', 'minor'),
    ...map.lifts.map(line({ class: 'aerialway' }))
  ],
  boundary: map.border.map(line({ admin_level: 2, maritime: 0 })),
  place: map.places.map(([x, y, name, rank]) =>
    point(x, y, { class: ['city', 'town', 'village', 'hamlet'][Math.min(3, rank)]!, name })
  ),
  mountain_peak: map.peaks.map(([x, y, name, ele, small]) =>
    point(x, y, { class: 'peak', name, ele, rank: small ? 5 : 1 })
  )
};
const indexed = (features: readonly Feature[], options: object) =>
  new GeoJSONVT({ type: 'FeatureCollection', features } as never, options);
const indexes = Object.entries(layers).map(
  ([name, features]) =>
    [name, indexed(features, { maxZoom: DEEPEST, indexMaxZoom: 6, extent: 4096, buffer: 64 })] as const
);
const vectors = (tiles: Readonly<Record<string, unknown>>, extent: number): Answer =>
  answer('application/x-protobuf', fromGeojsonVt(tiles as never, { version: 2, extent }));

/** The airspace of the sample as a release of `scripts/airspace.ts`. */
export const AIRSPACE_RELEASE = 'sample';
const ZOOM = 7;
const ZONE_EXTENT = 8192;
const zones = indexed(
  AIRSPACE.map(({ name, cls, kind, lo, hi, ring }, i) => {
    const low = lo ? `${lo} m MSL` : '0 ft GND';
    const properties = { id: String(i), k: kind, c: cls, n: name, s: name, f: low, t: `${hi} m MSL`, lo, r: 5000 };
    return feature('Polygon', [[...ring, ring[0]!].map(([lat, lon]) => [lon, lat])], properties);
  }),
  { maxZoom: ZOOM, indexMaxZoom: ZOOM, indexMaxPoints: 0, tolerance: 1, extent: ZONE_EXTENT, buffer: 64 }
);
/** Keys of the tiles with airspace in and around the region. */
function zoneKeys(): readonly number[] {
  const across = 2 ** ZOOM;
  const [column, row] = ORIGIN.map(units => Math.floor(units / (WORLD / across))) as [number, number];
  const around = [-1, 0, 1].flatMap(dx => [-1, 0, 1].map(dy => [column + dx, row + dy] as const));
  return around.filter(([x, y]) => zones.getTile(ZOOM, x, y)?.features.length).map(([x, y]) => x * across + y);
}
function airspaceAnswer(path: string): Answer | null {
  if (path === 'tiles.json') return json(zoneKeys());
  const [, x, y] = /^7\/(\d+)\/(\d+)\.pbf$/.exec(path) ?? [];
  const area = x && y ? zones.getTile(ZOOM, +x, +y) : null;
  return area ? vectors({ area }, ZONE_EXTENT) : null;
}

const RIDGES = /\/v1\/terrain\/ridge\/[^/]+\/(?:manifest|10\/(\d+)\/(\d+))$/;
/** Updraft per m/s of wind for a gradient of 1. */
const RISE = 0.7;
/** Distance to both sides for the gradient, units. */
const REACH = 1;
function faceAt(x: number, y: number): Face {
  const height = (east: number, south: number): number => relief.at(x + east, y + south) ?? PLAIN;
  const across = 2 * REACH * metresPerUnit(y);
  return {
    east: (RISE * (height(REACH, 0) - height(-REACH, 0))) / across,
    north: (RISE * (height(0, -REACH) - height(0, REACH))) / across,
    relief: relief.at(x, y) === null ? 0 : 600,
    steep: 0.3
  };
}
function ridgeAnswer(column: string | undefined, row: string | undefined): Answer {
  const everywhere = (): boolean => true;
  if (!column || !row) return answer('application/octet-stream', ridgeIndex(everywhere, everywhere));
  const [x, y] = [Number(column), Number(row)];
  const pixel = WORLD / ACROSS / SIDE;
  const tile = ridgeTile(x, y, (i, j) => faceAt((x * SIDE + i + 0.5) * pixel, (y * SIDE + j + 0.5) * pixel));
  return answer('application/octet-stream', tile);
}

/** The response to a request of tiles or airspace; null for any other address. */
export function landAnswer(url: string): Answer | null {
  const ridge = RIDGES.exec(url);
  if (ridge) return ridgeAnswer(ridge[1], ridge[2]);
  const release = url.split(`/airspace/${AIRSPACE_RELEASE}/`)[1];
  if (release) return airspaceAnswer(release);
  const [, z = '', x = '', y = ''] = /(\d+)\/(\d+)\/(\d+)\.(?:webp|pbf)$/.exec(url) ?? [];
  if (url.startsWith(HEIGHTS)) return answer('image/png', heightTile(+z, +x, +y));
  if (!url.startsWith(LAND)) return null;
  if (!z)
    return json({
      tilejson: '3.0.0',
      tiles: [`${LAND}planet/sample/{z}/{x}/{y}.pbf`],
      minzoom: 0,
      maxzoom: DEEPEST
    });
  const tiles = indexes.map(([name, index]) => [name, index.getTile(+z, +x, +y)] as const);
  return vectors(Object.fromEntries(tiles.filter(([, tile]) => tile)), 4096);
}

/** Intercept public basemap/DEM hosts and local airspace tiles with the Alpine fixture responses. */
export async function routeAlpsLand(
  context: BrowserContext,
  baseUrl: string,
  onHit?: (hostPrefix: string) => void
): Promise<void> {
  const prefixes = [LAND, HEIGHTS, `${baseUrl}/airspace/${AIRSPACE_RELEASE}/`];
  for (const prefix of prefixes) {
    await context.route(`${prefix}**`, async route => {
      const reply = landAnswer(route.request().url());
      if (!reply) return route.fulfill({ status: 404, body: '' });
      onHit?.(prefix);
      const { status, type: contentType, body } = reply;
      return route.fulfill({ status, contentType, headers: { 'access-control-allow-origin': '*' }, body });
    });
  }
}
