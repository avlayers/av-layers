/**
 * The land under the Alpine test forecast: height tiles, map tiles and airspace for one degree of real mountains, made from the files of
 * `@av/sample`. A browser test answers the two public tile hosts and the airspace release with them, so the live map runs without the internet.
 */
import { GeoJSONVT } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import { PNG } from 'pngjs';
import { latLon, WORLD, type Pos } from '@av/pilot';
import { AIRSPACE, ORIGIN, reliefFrom } from '@av/sample';
import { sampleAssets } from '@av/sample/assets';

interface Answer {
  readonly status: number;
  readonly type: string;
  readonly body: Buffer;
}
const HEIGHTS = 'https://tiles.mapterhorn.com/';
const LAND = 'https://tiles.openfreemap.org/';
const SIZE = 512;
const PLAIN = 500;
const DEEPEST = 10;
const assets = sampleAssets();
const relief = reliefFrom(assets.heights);

/** Terrarium: red counts 256 metres, green single metres, blue parts of one. Around the region the ground runs out into a plain. */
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
const lonLat = (x: number, y: number): [number, number] => {
  const { lat, lon } = latLon([ORIGIN[0] + x, ORIGIN[1] + y] as Pos);
  return [lon, lat];
};
/** Lines are kept as steps in tenths of a unit. */
const unfold = (row: Row): [number, number][] => {
  const out: [number, number][] = [];
  for (let i = 0, x = 0, y = 0; i < row.length; i += 2) {
    x += row[i]! / 10;
    y += row[i + 1]! / 10;
    out.push(lonLat(x, y));
  }
  return out;
};
const line =
  (properties: Feature['properties']) =>
  (row: Row): Feature => ({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates: unfold(row) } });
const ring = (row: Row): Feature => {
  const points = unfold(row);
  return {
    type: 'Feature',
    properties: { class: 'lake' },
    geometry: { type: 'Polygon', coordinates: [[...points, points[0]!]] }
  };
};
const point = (x: number, y: number, properties: Feature['properties']): Feature => ({
  type: 'Feature',
  properties,
  geometry: { type: 'Point', coordinates: lonLat(x, y) }
});

const { map } = assets;
const road = (kind: string, name: string) => (map.roads[kind] ?? []).map(line({ class: name }));
const layers: Readonly<Record<string, readonly Feature[]>> = {
  water: map.lakes.map(ring),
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
const indexes = Object.entries(layers).map(
  ([name, features]) =>
    [
      name,
      new GeoJSONVT({ type: 'FeatureCollection', features } as never, {
        maxZoom: DEEPEST,
        indexMaxZoom: 6,
        extent: 4096,
        buffer: 64
      })
    ] as const
);

/** The sample's airspace as a release of the site's own tiles (`scripts/airspace.ts`). */
export const AIRSPACE_RELEASE = 'sample';
const ZONES = 7;
const zones = new GeoJSONVT(
  {
    type: 'FeatureCollection',
    features: AIRSPACE.map(({ name, cls, kind, lo, hi, ring: border }, i): Feature => ({
      type: 'Feature',
      properties: {
        id: String(i),
        k: kind,
        c: cls,
        n: name,
        s: name,
        f: lo ? `${lo} m MSL` : '0 ft GND',
        t: `${hi} m MSL`,
        lo,
        r: 5000
      },
      geometry: { type: 'Polygon', coordinates: [[...border, border[0]!].map(([lat, lon]) => [lon, lat])] }
    }))
  } as never,
  { maxZoom: ZONES, indexMaxZoom: ZONES, indexMaxPoints: 0, tolerance: 1, extent: 8192, buffer: 64 }
);
function airspaceAnswer(path: string): Answer | null {
  if (path === 'tiles.json') {
    /* the squares around the region that hold any of it */
    const column = Math.floor(ORIGIN[0] / (WORLD / 2 ** ZONES));
    const row = Math.floor(ORIGIN[1] / (WORLD / 2 ** ZONES));
    const keys: number[] = [];
    for (let x = column - 1; x <= column + 1; x++)
      for (let y = row - 1; y <= row + 1; y++) if (zones.getTile(ZONES, x, y)) keys.push(x * 2 ** ZONES + y);
    return { status: 200, type: 'application/json', body: Buffer.from(JSON.stringify(keys)) };
  }
  const [, x, y] = /^7\/(\d+)\/(\d+)\.pbf$/.exec(path) ?? [];
  const tile = x && y ? zones.getTile(ZONES, +x, +y) : null;
  return tile
    ? {
        status: 200,
        type: 'application/x-protobuf',
        body: Buffer.from(fromGeojsonVt({ area: tile } as never, { version: 2, extent: 8192 }))
      }
    : null;
}

/** What a tile host would have said, or null for an address that is none of theirs. */
export function landAnswer(url: string): Answer | null {
  const release = url.split(`/airspace/${AIRSPACE_RELEASE}/`)[1];
  if (release) return airspaceAnswer(release);
  const [, z = '', x = '', y = ''] = /(\d+)\/(\d+)\/(\d+)\.(?:webp|pbf)$/.exec(url) ?? [];
  if (url.startsWith(HEIGHTS)) return { status: 200, type: 'image/png', body: heightTile(+z, +x, +y) };
  if (!url.startsWith(LAND)) return null;
  if (!z)
    return {
      status: 200,
      type: 'application/json',
      body: Buffer.from(
        JSON.stringify({
          tilejson: '3.0.0',
          tiles: [`${LAND}planet/sample/{z}/{x}/{y}.pbf`],
          minzoom: 0,
          maxzoom: DEEPEST
        })
      )
    };
  const tiles = Object.fromEntries(
    indexes.flatMap(([name, index]) => {
      const tile = index.getTile(+z, +x, +y);
      return tile ? [[name, tile]] : [];
    })
  );
  return {
    status: 200,
    type: 'application/x-protobuf',
    body: Buffer.from(fromGeojsonVt(tiles as never, { version: 2, extent: 4096 }))
  };
}
