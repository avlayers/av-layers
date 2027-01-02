import * as z from './zod.ts';
import { encodeTileFile, inflateTile, parseTileFile, ROW_BYTES, tileRange, type TileRange } from './tile-file.ts';
import type { LayerId } from './layers.ts';
import { fromBytePlanes, toBytePlanes } from './wind-data.ts';

/**
 * The launch file of a build: what a list reads of the point forecast, for every named launch and all frames, so a list of launches is one read a
 * z8 tile instead of a point forecast a launch.
 *
 * `launches/v1/{model}/{buildId}.bin`, one object, so a build has the whole file or none:
 * - `u32` magic, `u32` JSON bytes, `u32` tile count, the JSON (`LaunchFileHeader`), then a row a tile in (x, y) order:
 *   `u8` x, `u8` y, `u16` 0, `u32` offset, `u32` bytes, 32-byte SHA-256. All within `LAUNCH_HEAD_BYTES`.
 * - the tiles, each deflate-raw of `encodeLaunchTile`. The API returns one as stored.
 *
 * Values are what a point forecast reads (`pointSelection` in @av/client), rounded to Float32; units and times are the
 * build manifest's. Every named launch of site catalogue `sites` that has a point forecast is in it: one missing under
 * the same catalogue is outside the model, under another it may be new or moved. Unnamed ones are never in it.
 */
export const LAUNCH_ZOOM = 8;
export const LAUNCH_HEAD_BYTES = 256 * 1024;
/** A stored tile (the fullest, 329 launches over 104 GFS frames, takes about 425 kB), and one inflated. */
export const LAUNCH_TILE_BYTES = 2 * 1024 * 1024;
const LAUNCH_TILE_RAW_BYTES = 16 * 1024 * 1024;
export { LAUNCH_FILE_WIND_AGL_M } from './weather.js';
const MAGIC = 0x31_57_4c_41; // "ALW1"
const FORMAT = { name: 'Launch', magic: MAGIC, headBytes: LAUNCH_HEAD_BYTES, tileBytes: LAUNCH_TILE_BYTES, rawBytes: LAUNCH_TILE_RAW_BYTES } as const;
/** ALH1 holds one map frame. Its tiles are uncompressed rows from `@av/records/launch-hour`. */
const HOUR = { ...FORMAT, magic: 0x31_48_4c_41 };
export const launchHourPrefix = (model: string) => `launch-hours/v1/${model}/`;
export const launchHourKey = (model: string, buildId: string, sites: string, frame: string) => `${launchHourPrefix(model)}${buildId}/${sites}/${frame}.bin`;
/** `marks` bits: the point forecast has the layer at this frame; its value is a blend of cells. */
export const LAUNCH_READ = 1, LAUNCH_INTERPOLATED = 2;

/** What a list of launches reads of a point forecast, where the build publishes it. Readers refuse a layer they don't know: deploy them before a writer that adds one. */
export const LAUNCH_LAYERS = [
  'star-rating', 'star-rating-reason', 'storm-level', 'wind-10m-u', 'wind-10m-v', 'wind-gust-10m', 'precip-rate', 'cape-jkg',
  'usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'thermal-top-msl', 'surface-lcl-msl', 'cloud-cover-low', 'visibility'
] as const satisfies readonly LayerId[];
type LaunchLayer = (typeof LAUNCH_LAYERS)[number];

export const launchFileKey = (model: string, buildId: string): string => `launches/v1/${model}/${buildId}.bin`;

const count = z.number().check(z.int(), z.nonnegative(), z.lte(100_000));
const frames = z.array(z.string().check(z.regex(/^[A-Za-z0-9_-]{1,128}$/))).check(z.minLength(1), z.maxLength(256));
export const launchSitesSchema = z.string().check(z.regex(/^[a-z0-9]{1,64}$/));
const headerSchema = z.strictObject({ model: z.string(), buildId: z.string(), sites: launchSitesSchema, frames });
const tileSchema = z.strictObject({ model: z.string(), buildId: z.string(), sites: launchSitesSchema, frames,
  layers: z.array(z.enum(LAUNCH_LAYERS)).check(z.minLength(1), z.maxLength(LAUNCH_LAYERS.length)), pge: count, osm: count });

type LaunchFileHeader = z.infer<typeof headerSchema>;
export interface LaunchFileIndex {
  readonly header: LaunchFileHeader;
  /** What the index holds in memory. */
  readonly bytes: number;
  tile(x: number, y: number): TileRange | undefined;
}

/** One z8 tile's launches: ParaglidingEarth's first, then OpenStreetMap's. Per-hour arrays run launch, then frame. */
export interface LaunchTile {
  readonly model: string;
  readonly buildId: string;
  /** The site catalogue's version (`SITE_TILES`). */
  readonly sites: string;
  readonly frames: readonly string[];
  readonly layers: readonly LaunchLayer[];
  readonly pge: number;
  readonly osm: number;
  /** Degrees × 1e5, as the site index stores them. */
  readonly latE5: Int32Array;
  readonly lonE5: Int32Array;
  /** The model's ground at the launch; NaN where its column has none. */
  readonly groundM: Float32Array;
  /** Wind 750 m above the model's ground, and the bearing it blows from; NaN where the column has none. */
  readonly aloftMps: Float32Array;
  readonly aloftFromDeg: Float32Array;
  /** By `layers`: the value (NaN for none), its status and support bits, and `LAUNCH_READ | LAUNCH_INTERPOLATED`. */
  readonly values: readonly Float32Array[];
  readonly states: readonly Uint8Array[];
  readonly marks: readonly Uint8Array[];
}

/** The z8 tile that holds a launch. */
export function launchTileAt(lat: number, lon: number): { x: number; y: number } {
  const size = 2 ** LAUNCH_ZOOM, sin = Math.sin(lat * Math.PI / 180), clamp = (value: number) => Math.min(size - 1, Math.max(0, Math.floor(value)));
  return { x: clamp((lon + 180) / 360 * size), y: clamp((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size) };
}

export function encodeLaunchFile(header: LaunchFileHeader, tiles: readonly { readonly x: number; readonly y: number; readonly bytes: Uint8Array; readonly sha256: string }[], kind: 'run' | 'hour' = 'run'): Uint8Array {
  return encodeTileFile(kind === 'hour' ? HOUR : FORMAT, headerSchema.parse(header), tiles, tile => [tile.x, tile.y]);
}

/** The header and index from the first `LAUNCH_HEAD_BYTES` (or fewer, when the file is shorter) of a launch file. */
export function parseLaunchFile(head: Uint8Array, kind: 'run' | 'hour' = 'run'): LaunchFileIndex {
  const { header, rows, view } = parseTileFile(kind === 'hour' ? HOUR : FORMAT, head, value => headerSchema.parse(value));
  return { header, bytes: rows.length, tile(x, y) {
    let row = 0;
    while (row < rows.length && (rows[row] !== x || rows[row + 1] !== y)) row += ROW_BYTES;
    return row === rows.length ? undefined : tileRange(view, row);
  } };
}

/** The tile's arrays in stored order; little-endian, as every machine that runs this is. */
const parts = (tile: LaunchTile): { words: (Int32Array | Float32Array)[]; bytes: Uint8Array[] } =>
  ({ words: [tile.latE5, tile.lonE5, tile.groundM, tile.aloftMps, tile.aloftFromDeg, ...tile.values], bytes: [...tile.states, ...tile.marks] });

/** A tile's bytes before deflate: `u32` JSON bytes, the JSON, 4-byte arrays as four byte planes each, then byte arrays. */
export function encodeLaunchTile(tile: LaunchTile): Uint8Array {
  const { model, buildId, sites, frames, layers, pge, osm } = tile, json = new TextEncoder().encode(JSON.stringify(tileSchema.parse({ model, buildId, sites, frames, layers, pge, osm })));
  const { words, bytes } = parts(tile), launches = pge + osm, hours = launches * frames.length;
  if (words.some((array, i) => array.length !== (i < 3 ? launches : hours)) || bytes.some(array => array.length !== hours)
    || [tile.values, tile.states, tile.marks].some(list => list.length !== layers.length)) throw new RangeError('Launch tile arrays differ from its header');
  const out = new Uint8Array(4 + json.length + words.reduce((sum, array) => sum + array.byteLength, 0) + bytes.length * hours);
  if (out.length > LAUNCH_TILE_RAW_BYTES) throw new RangeError('Launch tile exceeds its budget');
  new DataView(out.buffer).setUint32(0, json.length, true);
  out.set(json, 4);
  let at = 4 + json.length;
  for (const array of words) { out.set(toBytePlanes(new Uint8Array(array.buffer, array.byteOffset, array.byteLength), 4), at); at += array.byteLength; }
  for (const array of bytes) { out.set(array, at); at += array.length; }
  return out;
}

/** Inflates and reads one stored tile. */
export async function decodeLaunchTile(stored: Uint8Array, signal?: AbortSignal): Promise<LaunchTile> {
  const { header, body: raw } = await inflateTile(FORMAT, stored, json => {
    const h = tileSchema.parse(json);
    return { header: h, bytes: (h.pge + h.osm) * (12 + h.frames.length * (8 + h.layers.length * 6)) };
  }, undefined, signal);
  const launches = header.pge + header.osm, hours = launches * header.frames.length;
  let at = 0;
  const planes = (cells: number) => { const array = fromBytePlanes(raw.subarray(at, at + cells * 4), 4); at += cells * 4; return array.buffer as ArrayBuffer; };
  const bytes = () => { const array = raw.slice(at, at + hours); at += hours; return array; };
  return {
    ...header,
    latE5: new Int32Array(planes(launches)), lonE5: new Int32Array(planes(launches)), groundM: new Float32Array(planes(launches)),
    aloftMps: new Float32Array(planes(hours)), aloftFromDeg: new Float32Array(planes(hours)),
    values: header.layers.map(() => new Float32Array(planes(hours))), states: header.layers.map(bytes), marks: header.layers.map(bytes)
  };
}
