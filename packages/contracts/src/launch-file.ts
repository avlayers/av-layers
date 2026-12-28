import * as z from './zod.ts';
import { parseBoundedJson } from './json.ts';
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
const MAGIC = 0x31_57_4c_41; // "ALW1"
const ROW_BYTES = 44, PREFIX_BYTES = 12, JSON_LIMIT = 16 * 1024, JSON_TOKENS = 2048;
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
const sites = z.string().check(z.regex(/^[a-z0-9]{1,64}$/));
const headerSchema = z.strictObject({ model: z.string(), buildId: z.string(), sites, frames });
const tileSchema = z.strictObject({ model: z.string(), buildId: z.string(), sites, frames,
  layers: z.array(z.enum(LAUNCH_LAYERS)).check(z.minLength(1), z.maxLength(LAUNCH_LAYERS.length)), pge: count, osm: count });

type LaunchFileHeader = z.infer<typeof headerSchema>;
interface LaunchTileRow { readonly offset: number; readonly bytes: number; readonly sha256: string }
export interface LaunchFileIndex {
  readonly header: LaunchFileHeader;
  /** What the index holds in memory. */
  readonly bytes: number;
  tile(x: number, y: number): LaunchTileRow | undefined;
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

const hex = (bytes: Uint8Array): string => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

export function encodeLaunchFile(header: LaunchFileHeader, tiles: readonly { readonly x: number; readonly y: number; readonly bytes: Uint8Array; readonly sha256: string }[]): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(headerSchema.parse(header)));
  const head = PREFIX_BYTES + json.length + tiles.length * ROW_BYTES;
  if (json.length > JSON_LIMIT || head > LAUNCH_HEAD_BYTES) throw new RangeError('Launch file index exceeds its budget');
  const out = new Uint8Array(tiles.reduce((sum, tile) => sum + tile.bytes.length, head)), view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, true); view.setUint32(4, json.length, true); view.setUint32(8, tiles.length, true);
  out.set(json, PREFIX_BYTES);
  let row = PREFIX_BYTES + json.length, offset = head;
  for (const { x, y, bytes, sha256 } of tiles) {
    if (!bytes.length || bytes.length > LAUNCH_TILE_BYTES) throw new RangeError(`Launch tile ${x}/${y} exceeds its budget: ${bytes.length} B`);
    view.setUint8(row, x); view.setUint8(row + 1, y); view.setUint32(row + 4, offset, true); view.setUint32(row + 8, bytes.length, true);
    for (let i = 0; i < 32; i++) out[row + 12 + i] = parseInt(sha256.slice(i * 2, i * 2 + 2), 16);
    out.set(bytes, offset);
    row += ROW_BYTES; offset += bytes.length;
  }
  return out;
}

/** The header and index from the first `LAUNCH_HEAD_BYTES` (or fewer, when the file is shorter) of a launch file. */
export function parseLaunchFile(head: Uint8Array): LaunchFileIndex {
  const prefix = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (head.length < PREFIX_BYTES || prefix.getUint32(0, true) !== MAGIC) throw new RangeError('Not a launch file');
  const json = prefix.getUint32(4, true), tiles = prefix.getUint32(8, true), start = PREFIX_BYTES + json, end = start + tiles * ROW_BYTES;
  if (json > JSON_LIMIT || end > head.length) throw new RangeError('Launch file index is cut short');
  const header = headerSchema.parse(parseBoundedJson(head.subarray(PREFIX_BYTES, start), JSON_TOKENS));
  const rows = new Uint8Array(head.subarray(start, end)), view = new DataView(rows.buffer);
  for (let row = 0, offset = end; row < rows.length; row += ROW_BYTES) {
    const bytes = view.getUint32(row + 8, true);
    if (view.getUint32(row + 4, true) !== offset || !bytes || bytes > LAUNCH_TILE_BYTES) throw new RangeError('Invalid launch file index');
    offset += bytes;
  }
  return { header, bytes: rows.length, tile(x, y) {
    for (let row = 0; row < rows.length; row += ROW_BYTES) {
      if (rows[row] === x && rows[row + 1] === y) return { offset: view.getUint32(row + 4, true), bytes: view.getUint32(row + 8, true), sha256: hex(rows.subarray(row + 12, row + ROW_BYTES)) };
    }
    return undefined;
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
export async function decodeLaunchTile(stored: Uint8Array): Promise<LaunchTile> {
  const raw = await inflate(stored), view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const jsonBytes = raw.length < 4 ? Infinity : view.getUint32(0, true);
  if (jsonBytes > JSON_LIMIT || 4 + jsonBytes > raw.length) throw new RangeError('Launch tile is cut short');
  const header = tileSchema.parse(parseBoundedJson(raw.subarray(4, 4 + jsonBytes), JSON_TOKENS));
  const launches = header.pge + header.osm, hours = launches * header.frames.length;
  if (raw.length !== 4 + jsonBytes + launches * 12 + hours * (8 + header.layers.length * 6)) throw new RangeError('Launch tile bytes differ from its header');
  let at = 4 + jsonBytes;
  const planes = (cells: number) => { const array = fromBytePlanes(raw.subarray(at, at + cells * 4), 4); at += cells * 4; return array.buffer as ArrayBuffer; };
  const bytes = () => { const array = raw.subarray(at, at + hours); at += hours; return array; };
  return {
    ...header,
    latE5: new Int32Array(planes(launches)), lonE5: new Int32Array(planes(launches)), groundM: new Float32Array(planes(launches)),
    aloftMps: new Float32Array(planes(hours)), aloftFromDeg: new Float32Array(planes(hours)),
    values: header.layers.map(() => new Float32Array(planes(hours))), states: header.layers.map(bytes), marks: header.layers.map(bytes)
  };
}

async function inflate(stored: Uint8Array): Promise<Uint8Array> {
  const reader = new Blob([stored as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    total += next.value.length;
    if (total > LAUNCH_TILE_RAW_BYTES) { await reader.cancel(); throw new RangeError('Launch tile exceeds its budget'); }
    chunks.push(next.value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
  return out;
}
