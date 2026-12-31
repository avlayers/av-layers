import { gridSpacingM, type Grid } from './geometry.ts';
import { renderedFrames, sameObjectRef, type ManifestV5 } from './publication.ts';
import { hexSlice } from './reader-digest.ts';

/**
 * Route inputs before the window-dependent decisions in @av/xc. Each part stores tiles in row
 * order. Each record is one gzip member
 * [hour][row][column][cell bytes], zero padded on the last row, column and time window.
 */
export const ROUTE_STEP_M = 6000;
export const ROUTE_CELL_BYTES = 40;
export const ROUTE_POOLED_BYTES = 80;
const GLOBAL_TILE = 16;
// GFS's 103 map frames make five 24 h windows: about 755 KB of index.
export const ROUTE_INDEX_LIMIT = 1024 * 1024;
export const ROUTE_RANGE_LIMIT = 512 * 1024;
const MAX_PART = 32 * 1024 * 1024;
const REF_BYTES = 4 + 32;
interface Ref { readonly bytes: number; readonly sha256: string }
/** The manifest fields this format reads. A build's shards settle them before it is published. */
export type RouteWeatherManifest = Pick<ManifestV5, 'model' | 'buildId' | 'expiresAt' | 'frames' | 'mapFrameCount' | 'mapData'> & {
  readonly surfaces: readonly Pick<ManifestV5['surfaces'][number], 'kind' | 'grid' | 'gridHash'>[];
};

/** A decoded window contains an impossible cell or incomplete frame. */
export class InvalidRouteWeather extends Error {}

/** Reach, suggestions and the archive must partition native cells identically, including partial edges. */
export function routeGrid(grid: Grid, targetStepM = ROUTE_STEP_M) {
  const stride = Math.max(1, Math.round(targetStepM / Math.max(500, gridSpacingM(grid))));
  return {
    stride, width: Math.max(2, Math.ceil(grid.width / stride)), height: Math.max(2, Math.ceil(grid.height / stride)),
    cellBytes: stride === 1 ? ROUTE_CELL_BYTES : ROUTE_POOLED_BYTES
  };
}

/**
 * `v4` packs each cell's lowest ground next to its crest (#1987). Writers make `v4`; readers also take the `v3` copies
 * of builds published before it, until they expire.
 */
export type RouteWeatherVersion = 'v3' | 'v4';
export const routeWeatherPrefix = (model: string, buildId: string, version: RouteWeatherVersion = 'v4'): string =>
  `route-weather/${version}/${model}/${buildId}`;
/** Previous route-weather prefixes, exported solely for transitional pruning and storage tallying until they empty. */
export const legacyRouteWeatherPrefixes = (model: string, buildId = ''): readonly [string, string, string] => [
  `route-weather/v3/${model}/${buildId}`,
  `route-weather/v2/${model}/${buildId}`,
  `route-weather/v1/${model}/${buildId}`
];

export const routeWeatherKey = (prefix: string, part?: number): string =>
  part === undefined ? `${prefix}/index.bin` : `${prefix}/${part}.bin`;

export function routeWeatherLayout(m: RouteWeatherManifest) {
  const grid = m.surfaces.find(s => s.kind === 'native')?.grid;
  if (!grid || !m.surfaces.some(s => s.kind === 'fine')) return;
  const cells = routeGrid(grid), { width, height, stride, cellBytes } = cells;
  if (width > 1440 || height > 721) return;
  // Preserve the published global layout. Regional searches span more cells: use wider tiles
  // with fewer hours so one selected window fits the existing scratch pool.
  const global = grid.wrapLongitude && stride === 1;
  const tile = global ? GLOBAL_TILE : 32, hours = global ? 24 : stride === 1 ? 6 : 4;
  const windows = Math.ceil(renderedFrames(m).length / hours);
  if (!windows || windows > 21) return;
  const columns = Math.ceil(width / tile), rows = Math.ceil(height / tile);
  const recordBytes = hours * tile * tile * cellBytes;
  // Allow for gzip framing and incompressible data without padding each part to the joined range limit.
  const maxRecord = global ? 256 * 1024 : recordBytes + 8192;
  // Published global builds (three windows) keep their 32 tiles a part; longer ones take fewer.
  const tilesPerPart = Math.min(global ? 32 : Infinity, Math.floor(MAX_PART / (windows * maxRecord)));
  const parts = Math.ceil(columns * rows / tilesPerPart);
  if ((columns * rows * windows + parts) * REF_BYTES > ROUTE_INDEX_LIMIT || tilesPerPart * windows * maxRecord > MAX_PART) return;
  return { ...cells, spatial: !global, tile, hours, recordBytes, columns, rows, windows, parts, tilesPerPart, maxRecord };
}

/** Adjacent tiles share a range on regional grids. Existing global files group all hours of a tile. */
export function routeRecordIndex(layout: { spatial: boolean; windows: number }, tileWithinPart: number, window: number, tilesInPart: number) {
  return layout.spatial ? window * tilesInPart + tileWithinPart : tileWithinPart * layout.windows + window;
}

// Recreate the prefix from the admitted manifest. No dimensions, offsets or keys come from untrusted JSON.
function directory(m: RouteWeatherManifest, map: Ref, version: RouteWeatherVersion) {
  const layout = routeWeatherLayout(m);
  if (!layout || (m.mapData && !sameObjectRef(m.mapData, map))) throw new Error('Route weather identity mismatch');
  const header = new TextEncoder().encode(JSON.stringify([
    `route-weather/${version}`, m.model, m.buildId, map.bytes, map.sha256, m.expiresAt,
    m.surfaces.map(s => [s.kind, s.gridHash, s.grid.width, s.grid.height]),
    renderedFrames(m).map(f => [f.id, f.validTime]),
    ...(layout.spatial ? [['spatial', layout.stride, layout.cellBytes, layout.tile, layout.hours, layout.tilesPerPart]] : [])
  ]));
  const records = layout.rows * layout.columns * layout.windows;
  const length = header.length + (layout.parts + records) * REF_BYTES;
  if (length > ROUTE_INDEX_LIMIT) throw new RangeError('Route weather index too large');
  return { ...layout, header, length, records };
}

/** The index lists all part references then all record references in file order. */
export function encodeRouteWeatherIndex(
  m: RouteWeatherManifest, map: Ref, parts: readonly Ref[], records: readonly Ref[], version: RouteWeatherVersion = 'v4'
): Uint8Array {
  const expected = directory(m, map, version);
  if (parts.length !== expected.parts || records.length !== expected.records) throw new RangeError('Incomplete route weather');
  const out = new Uint8Array(expected.length), view = new DataView(out.buffer);
  out.set(expected.header);
  let at = expected.header.length;
  for (const ref of [...parts, ...records]) {
    if (!/^[a-f0-9]{64}$/.test(ref.sha256) || !Number.isSafeInteger(ref.bytes) || ref.bytes <= 0 || ref.bytes > MAX_PART) {
      throw new RangeError('Invalid route weather reference');
    }
    view.setUint32(at, ref.bytes, true);
    for (let i = 0; i < 32; i++) out[at + 4 + i] = parseInt(ref.sha256.slice(i * 2, i * 2 + 2), 16);
    at += REF_BYTES;
  }
  parseRouteWeatherIndex(out, m, map, version);
  return out;
}

export function parseRouteWeatherIndex(bytes: Uint8Array, m: RouteWeatherManifest, map: Ref, version: RouteWeatherVersion = 'v4') {
  const layout = directory(m, map, version);
  const { header, length, records, windows, parts, columns, rows, tilesPerPart, maxRecord } = layout;
  if (bytes.length !== length || header.some((v, i) => bytes[i] !== v)) throw new Error('Wrong route weather index');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const position = (i: number) => header.length + i * REF_BYTES;
  const size = (i: number) => view.getUint32(position(i), true);
  const ref = (i: number) => ({ bytes: size(i), sha256: hexSlice(bytes, position(i) + 4, position(i) + REF_BYTES) });
  const offsets = new Uint32Array(records), perPart = tilesPerPart * windows;
  for (let part = 0; part < parts; part++) {
    let offset = 0;
    for (let i = part * perPart; i < Math.min(records, (part + 1) * perPart); i++) {
      const n = size(parts + i);
      if (!n || n > maxRecord) throw new RangeError('Invalid route weather record');
      offsets[i] = offset;
      offset += n;
    }
    if (offset !== size(part)) throw new RangeError('Invalid route weather part');
  }
  return (tile: number, window: number) => {
    if (!Number.isInteger(tile) || tile < 0 || tile >= columns * rows || !Number.isInteger(window) || window < 0 || window >= windows) {
      throw new RangeError('Invalid route weather selection');
    }
    const part = Math.floor(tile / tilesPerPart);
    const count = Math.min(tilesPerPart, columns * rows - part * tilesPerPart);
    const i = part * perPart + routeRecordIndex(layout, tile % tilesPerPart, window, count);
    return { part, stored: ref(part), offset: offsets[i]!, ...ref(parts + i) };
  };
}
