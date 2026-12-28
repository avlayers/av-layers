import { renderedFrames, type ManifestV5 } from './publication.ts';
import { hexSlice } from './reader-digest.ts';

/**
 * GFS route inputs, before the window-dependent decisions in @av/xc. A part stores adjacent
 * 16×16 tiles in row order, all the hours of one tile first. Each record is one gzip member
 * [hour][row][column][cell bytes], zero padded on the last row, column and time window.
 */
export const ROUTE_CELL_BYTES = 40;
export const ROUTE_TILE = 16;
export const ROUTE_HOURS = 24;
export const ROUTE_TILES_PER_PART = 32;
export const ROUTE_RECORD_BYTES = ROUTE_HOURS * ROUTE_TILE ** 2 * ROUTE_CELL_BYTES;
export const ROUTE_INDEX_LIMIT = 512 * 1024;
const MAX_RECORD = 256 * 1024;
const REF_BYTES = 4 + 32;
interface Ref { readonly bytes: number; readonly sha256: string }

/** A decoded window contains an impossible cell or incomplete frame. */
export class InvalidRouteWeather extends Error {}

export const routeWeatherModel = (model: string): boolean => model === 'gfs';
export const routeWeatherPrefix = (model: string, buildId: string): string => `route-weather/v1/${model}/${buildId}`;

export const routeWeatherKey = (prefix: string, part?: number): string =>
  part === undefined ? `${prefix}/index.bin` : `${prefix}/${part}.bin`;

export function routeWeatherLayout(m: ManifestV5) {
  const grid = m.surfaces.find(s => s.kind === 'native')?.grid;
  if (!routeWeatherModel(m.model) || !grid || !m.surfaces.some(s => s.kind === 'fine') || grid.width > 1440 || grid.height > 721) return;
  const windows = Math.ceil(renderedFrames(m).length / ROUTE_HOURS);
  if (!windows || windows > 3) return;
  const { width, height } = grid, columns = Math.ceil(width / ROUTE_TILE), rows = Math.ceil(height / ROUTE_TILE);
  return { width, height, columns, rows, windows, parts: Math.ceil(columns * rows / ROUTE_TILES_PER_PART) };
}

// Recreate the prefix from the admitted manifest. No dimensions, offsets or keys come from untrusted JSON.
function directory(m: ManifestV5, map: Ref) {
  const layout = routeWeatherLayout(m);
  if (!layout || (m.mapData && (m.mapData.bytes !== map.bytes || m.mapData.sha256 !== map.sha256))) throw new Error('Route weather identity mismatch');
  const header = new TextEncoder().encode(JSON.stringify([
    'route-weather/v1', m.model, m.buildId, map.bytes, map.sha256, m.expiresAt,
    m.surfaces.map(s => [s.kind, s.gridHash, s.grid.width, s.grid.height]),
    renderedFrames(m).map(f => [f.id, f.validTime])
  ]));
  const records = layout.rows * layout.columns * layout.windows;
  const length = header.length + (layout.parts + records) * REF_BYTES;
  if (length > ROUTE_INDEX_LIMIT) throw new RangeError('Route weather index too large');
  return { ...layout, header, length, records };
}

/** The index lists all part references then all record references in file order. */
export function encodeRouteWeatherIndex(m: ManifestV5, map: Ref, parts: readonly Ref[], records: readonly Ref[]): Uint8Array {
  const expected = directory(m, map);
  if (parts.length !== expected.parts || records.length !== expected.records) throw new RangeError('Incomplete route weather');
  const out = new Uint8Array(expected.length), view = new DataView(out.buffer);
  out.set(expected.header);
  let at = expected.header.length;
  for (const ref of [...parts, ...records]) {
    if (!/^[a-f0-9]{64}$/.test(ref.sha256) || !Number.isSafeInteger(ref.bytes) || ref.bytes <= 0 || ref.bytes > 32 * 1024 * 1024) {
      throw new RangeError('Invalid route weather reference');
    }
    view.setUint32(at, ref.bytes, true);
    for (let i = 0; i < 32; i++) out[at + 4 + i] = parseInt(ref.sha256.slice(i * 2, i * 2 + 2), 16);
    at += REF_BYTES;
  }
  parseRouteWeatherIndex(out, m, map);
  return out;
}

export function parseRouteWeatherIndex(bytes: Uint8Array, m: ManifestV5, map: Ref) {
  const { header, length, records, windows, parts, columns, rows } = directory(m, map);
  if (bytes.length !== length || header.some((v, i) => bytes[i] !== v)) throw new Error('Wrong route weather index');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const position = (i: number) => header.length + i * REF_BYTES;
  const size = (i: number) => view.getUint32(position(i), true);
  const ref = (i: number) => ({ bytes: size(i), sha256: hexSlice(bytes, position(i) + 4, position(i) + REF_BYTES) });
  const offsets = new Uint32Array(records), perPart = ROUTE_TILES_PER_PART * windows;
  for (let part = 0; part < parts; part++) {
    let offset = 0;
    for (let i = part * perPart; i < Math.min(records, (part + 1) * perPart); i++) {
      const n = size(parts + i);
      if (!n || n > MAX_RECORD) throw new RangeError('Invalid route weather record');
      offsets[i] = offset;
      offset += n;
    }
    if (offset !== size(part)) throw new RangeError('Invalid route weather part');
  }
  return (tile: number, window: number) => {
    if (!Number.isInteger(tile) || tile < 0 || tile >= columns * rows || !Number.isInteger(window) || window < 0 || window >= windows) {
      throw new RangeError('Invalid route weather selection');
    }
    const i = tile * windows + window, part = Math.floor(tile / ROUTE_TILES_PER_PART);
    return { part, stored: ref(part), offset: offsets[i]!, ...ref(parts + i) };
  };
}
