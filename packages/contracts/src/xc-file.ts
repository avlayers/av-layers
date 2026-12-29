import { XC_POLARS, type XcPolarId } from './layers.ts';
import * as z from './zod.ts';
import { normalizeLon, type GeographicBounds } from './geometry.ts';
import { encodeTileFile, inflateTile, parseTileFile, ROW_BYTES, tileRange, type TileRange } from './tile-file.ts';

export { XC_POLARS, type XcPolarId };

/**
 * The precomputed XC distance file of a build: whole-domain reachable Open and Closed-circuit distances and optimal
 * headings across all daylight frames and canonical wing polars (`XC_POLARS`), packed into one immutable object
 * `xc/v1/{model}/{buildId}.bin`:
 * - `u32` magic (`AXC1`), `u32` JSON bytes, `u32` tile count, `XcFileHeader` JSON, then 44-byte directory rows in `(z, x, y)` order:
 *   `u8` z (`0` domain overview or `5` detail tile), `u8` x, `u8` y, `u8` 0, `u32` offset, `u32` bytes, 32-byte SHA-256.
 * - `deflate-raw` compressed tiles (`encodeXcTile`), served directly by byte range and inflated on the client.
 */
export const XC_OVERVIEW_ZOOM = 0;
export const XC_DETAIL_ZOOM = 5;
export const XC_HEAD_BYTES = 128 * 1024;
export const XC_TILE_BYTES = 2 * 1024 * 1024;
/** Decompressed raw tile cap: fits 4-polar `128×128` detail and `180×86` overview tiles through 120 active summer-solstice frames (~24.4 MiB) with headroom. */
export const XC_TILE_RAW_BYTES = 32 * 1024 * 1024;
const MAGIC = 0x31_43_58_41; // "AXC1"
const FORMAT = { name: 'XC', magic: MAGIC, headBytes: XC_HEAD_BYTES, tileBytes: XC_TILE_BYTES, rawBytes: XC_TILE_RAW_BYTES } as const;

/** Canonical horizontal bar/cruise speeds (km/h) corresponding to `XC_POLARS`, used for continuous bracket interpolation. */
export const XC_POLAR_SPEEDS_KMH: Readonly<Record<XcPolarId, number>> = {
  'pg-club': 36,
  'pg-sport': 39,
  'pg-comp': 42,
  'hang-glider': 50
};
/** A low task average still needs a wing that can penetrate a headwind. */
export function solverTrimKmh(speedKmh: number): number {
  return speedKmh < 36 ? 34.5 + ((speedKmh - 5) / 31) * 1.5 : speedKmh;
}

const REFERENCE_POLAR_INDEX = 1; // `pg-sport` anchor for modulo-256 delta planes

/** `cellFlags` bits per tile grid cell. */
export const XC_CELL_COVERED = 1, XC_CELL_LAND = 2;
/** `frameFlags` bits per `(activeFrame, cell)`: bit 0 daylight, bit 1 hazard, bit 2 unavailable/missing input. */
export const XC_FRAME_DAYLIGHT = 1, XC_FRAME_HAZARD = 2, XC_FRAME_UNAVAILABLE = 4;

export const xcFileKey = (model: string, buildId: string): string => `xc/v1/${model}/${buildId}.bin`;

/** Piecewise uint8 distance code: 1 km steps in 0..160 km, 4 km steps in 164..540 km. */
export function encodeXcKm(km: number): number {
  if (!(km > 0)) return 0;
  if (km <= 160) return Math.min(160, Math.round(km));
  return Math.min(255, 160 + Math.round((km - 160) / 4));
}

export function decodeXcKm(code: number): number {
  const c = code & 0xff;
  return c <= 160 ? c : 160 + (c - 160) * 4;
}

/** Encodes a bearing in degrees (`0..360`, or `< 0` for none) into `0` (none) or `1..32` (`11.25°` sectors). */
export function encodeXcBearing(deg: number): number {
  if (!Number.isFinite(deg) || deg < 0) return 0;
  const norm = ((deg % 360) + 360) % 360;
  return ((Math.round((norm / 360) * 32) & 31) + 1);
}

/** Decodes an `encodeXcBearing` byte (`0` -> `null`, `1..32` -> `0..348.75°`). */
export function decodeXcBearing(code: number): number | null {
  const c = code & 0xff;
  if (c < 1 || c > 32) return null;
  return (((c - 1) * 11.25) % 360);
}

const DEG = 180 / Math.PI;

/** Web Mercator geographic bounds `[west, south, east, north]` of tile `(z, x, y)`. */
export function xcTileBounds(z: number, x: number, y: number): GeographicBounds {
  const n = 1 << z, lat = (ty: number) => Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / n))) * DEG;
  return [(x / n) * 360 - 180, lat(y + 1), ((x + 1) / n) * 360 - 180, lat(y)];
}

/** Packed Web Mercator tile address `(x << 8) | y` at zoom `z` (`z <= 8`) containing `(lat, lon)` with zero heap allocation. */
export function xcTileAddr(lat: number, lon: number, z = XC_DETAIL_ZOOM): number {
  const n = 1 << z, s = Math.sin(Math.max(-85.051128, Math.min(85.051128, lat)) / DEG);
  const cl = (v: number) => Math.min(n - 1, Math.max(0, Math.floor(v)));
  return (cl(((normalizeLon(lon) + 180) / 360) * n) << 8) | cl((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n);
}

type HeaderSchema = ReturnType<typeof createHeaderSchema>;
type TileHeaderSchema = ReturnType<typeof createTileHeaderSchema>;
let cachedHeaderSchema: HeaderSchema | undefined;
let cachedTileHeaderSchema: TileHeaderSchema | undefined;

const DETAIL_GRID_SIDE = 1 << XC_DETAIL_ZOOM;
const FRAME_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function createFramesSchema() {
  return z.array(z.string()).check(z.minLength(1), z.maxLength(256));
}

function createPolarsSchema() {
  return z.array(z.enum(XC_POLARS)).check(z.minLength(1), z.maxLength(XC_POLARS.length));
}

function validateLists(h: { readonly frames: readonly string[]; readonly polars: readonly XcPolarId[] }): void {
  if (!h.frames.every(f => FRAME_ID_RE.test(f)) || new Set(h.polars).size !== h.polars.length) {
    throw new RangeError('Invalid XC header');
  }
}

function createHeaderSchema() {
  return z.strictObject({ model: z.string(), buildId: z.string(), frames: createFramesSchema(), polars: createPolarsSchema() });
}

function validateTileHeader(h: {
  readonly z: number; readonly x: number; readonly y: number;
  readonly bounds: readonly [number, number, number, number];
  readonly frames: readonly string[]; readonly activeFrames: readonly number[];
  readonly polars: readonly XcPolarId[];
  readonly detailTiles?: readonly number[];
}): void {
  validateLists(h);
  const [w, s, e, n] = h.bounds, m = 1 << h.z;
  if (![w, s, e, n].every(Number.isFinite) || w < -180 || w > 180 || e < -180 || e > 180 || s < -90 || n > 90 || s >= n
    || h.x >= m || h.y >= m
    || h.activeFrames.some((idx, i) => idx >= h.frames.length || (i > 0 && idx <= h.activeFrames[i - 1]!))
    || h.detailTiles?.some(a => (a >> 8) >= DETAIL_GRID_SIDE || (a & 255) >= DETAIL_GRID_SIDE)) {
    throw new RangeError('Invalid XC tile header');
  }
}

const intRange = (lo: number, hi: number) => z.number().check(z.int(), z.gte(lo), z.lte(hi));

function createTileHeaderSchema() {
  const num = z.number();
  return z.strictObject({
    model: z.string(),
    buildId: z.string(),
    z: intRange(0, 8),
    x: intRange(0, 255),
    y: intRange(0, 255),
    bounds: z.tuple([num, num, num, num]),
    columns: intRange(2, 256),
    rows: intRange(2, 256),
    frames: createFramesSchema(),
    activeFrames: z.array(intRange(0, 255)).check(z.maxLength(256)),
    polars: createPolarsSchema(),
    hasDirPlanes: z.optional(z.boolean()),
    detailTiles: z.optional(z.array(intRange(0, 65535)).check(z.maxLength(4096)))
  });
}

const getHeaderSchema = () => (cachedHeaderSchema ??= createHeaderSchema());
const getTileHeaderSchema = () => (cachedTileHeaderSchema ??= createTileHeaderSchema());

interface XcFileHeader {
  readonly model: string;
  readonly buildId: string;
  readonly frames: readonly string[];
  readonly polars: readonly XcPolarId[];
}
interface XcTileRow extends TileRange { readonly z: number; readonly x: number; readonly y: number }
export interface XcFileIndex {
  readonly header: XcFileHeader;
  readonly bytes: number;
  tile(z: number, x: number, y: number): XcTileRow | undefined;
}

/** Regular geographic grid covering `bounds` (`row 0` = `north`, `row rows - 1` = `south`; `col 0` = `west`, `col columns - 1` = `east`). */
export interface XcTile {
  readonly model: string;
  readonly buildId: string;
  readonly z: number;
  readonly x: number;
  readonly y: number;
  readonly bounds: GeographicBounds;
  readonly columns: number;
  readonly rows: number;
  readonly frames: readonly string[];
  /** Sorted indices into `frames` stored in this tile; unlisted frames are dark (`0 km`) across the tile. */
  readonly activeFrames: readonly number[];
  readonly polars: readonly XcPolarId[];
  /** On `z === 0` overview tiles, packed `(x << 8) | y` addresses of all stored `XC_DETAIL_ZOOM` tiles in the file. */
  readonly detailTiles?: readonly number[];
  /** Length `columns * rows`: `XC_CELL_COVERED | XC_CELL_LAND`. */
  readonly cellFlags: Uint8Array;
  /** Length `activeFrames.length * columns * rows`: `XC_FRAME_DAYLIGHT | XC_FRAME_HAZARD | XC_FRAME_UNAVAILABLE`. */
  readonly frameFlags: Uint8Array;
  /** Per-polar `encodeXcKm` plane, each length `activeFrames.length * columns * rows`. */
  readonly openCodes: readonly Uint8Array[];
  /** Per-polar closed-circuit `encodeXcKm` plane, each length `activeFrames.length * columns * rows`. */
  readonly closedCodes: readonly Uint8Array[];
  /** Per-polar `encodeXcBearing` plane (`0` none, `1..32` `11.25°` sector), each length `activeFrames.length * columns * rows`. */
  readonly dirCodes?: readonly Uint8Array[];
}

export function encodeXcFile(
  header: XcFileHeader,
  tiles: readonly { readonly z: number; readonly x: number; readonly y: number; readonly bytes: Uint8Array; readonly sha256: string }[]
): Uint8Array {
  const parsedHeader = getHeaderSchema().parse({ ...header, frames: [...header.frames], polars: [...header.polars] });
  validateLists(parsedHeader);
  return encodeTileFile(FORMAT, parsedHeader, tiles, tile => [tile.z, tile.x, tile.y]);
}

export function parseXcFile(head: Uint8Array): XcFileIndex {
  const { header, rows, view } = parseTileFile(FORMAT, head, value => {
    const parsed = getHeaderSchema().parse(value);
    validateLists(parsed);
    return parsed;
  });
  return { header, bytes: rows.length, tile(z, x, y) {
    let row = 0;
    while (row < rows.length && (rows[row] !== z || rows[row + 1] !== x || rows[row + 2] !== y)) row += ROW_BYTES;
    return row === rows.length ? undefined : { z, x, y, ...tileRange(view, row) };
  } };
}

function deltaEncodePlane(plane: Uint8Array, ref: Uint8Array): Uint8Array {
  const out = new Uint8Array(plane.length);
  for (let i = 0; i < plane.length; i++) out[i] = (plane[i]! - ref[i]!) & 0xff;
  return out;
}

function deltaDecodeInPlace(delta: Uint8Array, ref: Uint8Array): Uint8Array {
  for (let i = 0; i < delta.length; i++) delta[i] = (delta[i]! + ref[i]!) & 0xff;
  return delta;
}

/** Raw tile bytes before `deflate-raw`: `u32` JSON length, JSON header, `cellFlags`, `frameFlags`, then delta-coded polar planes. */
export function encodeXcTile(tile: XcTile): Uint8Array {
  const { model, buildId, z, x, y, bounds, columns, rows, frames, activeFrames, polars, detailTiles, cellFlags, frameFlags, openCodes, closedCodes, dirCodes } = tile;
  const hasDirPlanes = dirCodes !== undefined;
  const headerObj = getTileHeaderSchema().parse({
    model, buildId, z, x, y, bounds: [...bounds], columns, rows,
    frames: [...frames], activeFrames: [...activeFrames], polars: [...polars],
    ...(hasDirPlanes ? { hasDirPlanes: true } : {}),
    ...(detailTiles !== undefined ? { detailTiles: [...detailTiles] } : {})
  });
  validateTileHeader(headerObj);
  const cells = columns * rows, slots = activeFrames.length * cells, P = polars.length;
  if (cellFlags.length !== cells || frameFlags.length !== slots || openCodes.length !== P || closedCodes.length !== P
    || openCodes.some(a => a.length !== slots) || closedCodes.some(a => a.length !== slots)
    || (dirCodes !== undefined && (dirCodes.length !== P || dirCodes.some(a => a.length !== slots)))) {
    throw new RangeError('XC tile arrays differ from its header');
  }
  const json = new TextEncoder().encode(JSON.stringify(headerObj));
  const planesPerPolar = hasDirPlanes ? 3 : 2;
  const totalBytes = 4 + json.length + cells + slots * (1 + P * planesPerPolar);
  if (totalBytes > XC_TILE_RAW_BYTES) throw new RangeError('XC tile exceeds its budget');
  const out = new Uint8Array(totalBytes);
  new DataView(out.buffer).setUint32(0, json.length, true);
  out.set(json, 4);
  let at = 4 + json.length;
  out.set(cellFlags, at); at += cells;
  out.set(frameFlags, at); at += slots;
  const refIdx = Math.min(REFERENCE_POLAR_INDEX, P - 1);
  const refOpen = openCodes[refIdx]!, refClosed = closedCodes[refIdx]!;
  for (let p = 0; p < P; p++) {
    out.set(p === refIdx ? openCodes[p]! : deltaEncodePlane(openCodes[p]!, refOpen), at);
    at += slots;
  }
  for (let p = 0; p < P; p++) {
    out.set(p === refIdx ? closedCodes[p]! : deltaEncodePlane(closedCodes[p]!, refClosed), at);
    at += slots;
  }
  if (dirCodes) {
    const refDir = dirCodes[refIdx]!;
    for (let p = 0; p < P; p++) {
      out.set(p === refIdx ? dirCodes[p]! : deltaEncodePlane(dirCodes[p]!, refDir), at);
      at += slots;
    }
  }
  return out;
}

/** Inflates and validates one stored `deflate-raw` XC tile. */
export async function decodeXcTile(stored: Uint8Array): Promise<XcTile> {
  const { header: json, body: raw } = await inflateTile(FORMAT, stored);
  const header = getTileHeaderSchema().parse(json);
  validateTileHeader(header);
  const cells = header.columns * header.rows, slots = header.activeFrames.length * cells, P = header.polars.length;
  const hasDirPlanes = header.hasDirPlanes === true;
  if (raw.length !== cells + slots * (1 + P * (hasDirPlanes ? 3 : 2))) {
    throw new RangeError('Invalid XC tile');
  }
  let at = 0;
  const slice = (len: number) => { const s = raw.subarray(at, at + len); at += len; return s; };
  const cellFlags = slice(cells), frameFlags = slice(slots), refIdx = Math.min(REFERENCE_POLAR_INDEX, P - 1);
  const readGroup = () => {
    const g = Array.from({ length: P }, () => slice(slots));
    return g.map((pl, p) => (p === refIdx ? pl : deltaDecodeInPlace(pl, g[refIdx]!)));
  };
  const openCodes = readGroup(), closedCodes = readGroup(), dirCodes = hasDirPlanes ? readGroup() : undefined;
  const { hasDirPlanes: _omit, ...restHeader } = header;
  return {
    ...restHeader,
    bounds: header.bounds as GeographicBounds,
    cellFlags,
    frameFlags,
    openCodes,
    closedCodes,
    ...(dirCodes ? { dirCodes } : {})
  };
}
