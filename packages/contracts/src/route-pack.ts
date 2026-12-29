/**
 * Route packs: the route planner's layers for one block of grid points over one local day (`routePackDays`), so
 * the browser reads any route inside it without another request. `encodeRoutePack` (API) and `decodeRoutePack`
 * (client) own the bytes; `routePackBlocks` counts the packs over a grid. `version=2` adds native categorical
 * donors. Version 1 stays readable; fine-grid categories leave hazard completeness unknown.
 */
import { renderedFrames, type ManifestV5 } from './publication.js';
import { SAMPLE_BLOCK_SIZE } from './format.js';
import { locateSampleCell, prepareGridGeometry, type Grid } from './geometry.js';
import { STAR_RATING_LAYER_IDS, type LayerId } from './layers.js';

/**
 * The layers a route reads: lift, the Windgram's dome inputs, boundary-layer wind, the star rating's hazard and storm
 * level, and the surface weather the profile shows.
 */
export const ROUTE_LAYERS = [
  'usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'thermal-top-msl', 'surface-lcl-msl', 'bl-mean-wind-u', 'bl-mean-wind-v', 'star-rating', 'star-rating-reason', 'storm-level',
  'sfc-temp-c', 'sfc-dewpoint-c', 'cloud-cover-total', 'cloud-cover-low', 'precip-rate'
] as const satisfies readonly LayerId[];

/** Categorical route layers kept on their native cells in v2 packs. */
export const ROUTE_NATIVE_LAYERS = [...STAR_RATING_LAYER_IDS, 'storm-level'] as const satisfies readonly LayerId[];

/** Grid cells along each side of a pack: one sample block, so a pack reads one stored block per shard. */
export const ROUTE_PACK_SIDE = SAMPLE_BLOCK_SIZE;
/** Most frames in a pack. */
const ROUTE_PACK_FRAMES = 24;
/** Packs change over at this local solar hour, when nobody flies. */
const ROUTE_PACK_DAY_START_HOUR = 3;
/** A pack's bytes before compression stay under this. */
export const MAX_ROUTE_PACK_BYTES = 1 << 20;
/**
 * `…/route-packs?blocks=x,y;x,y&day=n` answers several packs of one day in one response: at most this many, of at most
 * this many value and flag bytes together, each as its length (`u32`, little-endian) and its bytes, in the order asked.
 * A request's time is the wait for its storage reads, which run together, so a download asks for as many as fit.
 */
export const ROUTE_PACKS_MAX = 8, ROUTE_PACKS_MAX_BYTES = 512 * 1024;
/** The value and flag bytes of a pack of `layers` layers over `frames` frames of `cells` grid cells. */
export const routePackDataBytes = (layers: number, frames: number, cells: number): number => layers * frames * cells * 3;
/** Grid cells in the pack at `block`: `ROUTE_PACK_SIDE` a side except at the grid's edge. */
export function routePackCells(grid: Pick<Grid, 'width' | 'height'>, block: readonly [number, number]): [number, number] {
  return [Math.min(ROUTE_PACK_SIDE, grid.width - block[0] * ROUTE_PACK_SIDE), Math.min(ROUTE_PACK_SIDE, grid.height - block[1] * ROUTE_PACK_SIDE)];
}
/** A `route-packs` response from its packs' bytes. */
export function joinRoutePacks(packs: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(packs.reduce((sum, pack) => sum + 4 + pack.byteLength, 0)), view = new DataView(out.buffer);
  let at = 0;
  for (const pack of packs) { view.setUint32(at, pack.byteLength, true); out.set(pack, at + 4); at += 4 + pack.byteLength; }
  return out;
}
/** The packs' bytes in a `route-packs` response; throws when it is not `count` whole packs. */
export function splitRoutePacks(bytes: Uint8Array, count: number): Uint8Array[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), packs: Uint8Array[] = [];
  let at = 0;
  while (at + 4 <= bytes.byteLength && packs.length < count) {
    const length = view.getUint32(at, true);
    if (at + 4 + length > bytes.byteLength) break;
    packs.push(bytes.subarray(at + 4, at + 4 + length));
    at += 4 + length;
  }
  if (packs.length !== count || at !== bytes.byteLength) throw new RangeError('Route packs are cut short');
  return packs;
}
/** Value that stands for no value. */
export const ROUTE_PACK_NULL = -32768;
const MAGIC = 0x50525641; // "AVRP" little-endian

/**
 * The surface whose grid packs follow: the fine surface where a build has one, so lift keeps its terrain detail;
 * layers on a coarser surface are sampled at its cells.
 */
export function routePackSurface<S extends { readonly kind: string; readonly grid: Grid }>(surfaces: readonly S[]): S | undefined {
  return surfaces.find(surface => surface.kind === 'fine') ?? surfaces.find(surface => surface.kind === 'native');
}

/** Packs across and down `grid`. */
export function routePackBlocks(grid: Grid): [number, number] {
  return [Math.ceil(grid.width / ROUTE_PACK_SIDE), Math.ceil(grid.height / ROUTE_PACK_SIDE)];
}

function dayOffsetMs(grid: Grid): number {
  let centre: { lon: number } | null = null;
  if (!grid.wrapLongitude) { try { centre = prepareGridGeometry(grid).gridToGeographic((grid.width - 1) / 2, (grid.height - 1) / 2); } catch { /* UTC */ } }
  return ((centre?.lon ?? 0) / 15 - ROUTE_PACK_DAY_START_HOUR) * 3_600_000;
}

/**
 * The run's frames in packs, as `[first, count]`: a pack ends where solar time at the centre of `grid` passes
 * 03:00, or at `ROUTE_PACK_FRAMES` frames, so a day's flying reads one pack per block. A grid that wraps the globe
 * has no local time and takes UTC.
 */
export function routePackDays(frames: readonly { readonly validTime: string }[], grid: Grid): (readonly [number, number])[] {
  const offsetMs = dayOffsetMs(grid);
  const days: [number, number][] = [];
  let last = NaN;
  frames.forEach((frame, index) => {
    const day = Math.floor((Date.parse(frame.validTime) + offsetMs) / 86_400_000), open = days.at(-1);
    if (open && day === last && open[1] < ROUTE_PACK_FRAMES) open[1]++; else days.push([index, 1]);
    last = day;
  });
  return days;
}

interface RoutePackHeader {
  readonly version: 1 | 2;
  readonly buildId: string;
  readonly block: readonly [number, number];
  /** Grid cells in this pack, across and down: `ROUTE_PACK_SIDE` except at the grid's edge. */
  readonly columns: number;
  readonly rows: number;
  readonly frames: readonly string[];
  readonly layers: readonly LayerId[];
  /** A stored value is the value times `scales[layer]`, rounded. */
  readonly scales: readonly number[];
}

interface PackLayout {
  readonly grid: Grid;
  readonly isNative: boolean;
  readonly slots: ReadonlyMap<string, { day: number; frame: number }>;
  readonly days: readonly (readonly string[])[];
}
type PackManifest = Pick<ManifestV5, 'buildId' | 'surfaces' | 'frames' | 'mapFrameCount'>;
const layouts = new WeakMap<PackManifest, PackLayout>();

/** One day's ordered ids and each frame's inverse lookup, shared by admission and both route readers. */
export function routePackLayout(manifest: PackManifest): PackLayout | null {
  const prior = layouts.get(manifest);
  if (prior) return prior;
  const surface = routePackSurface(manifest.surfaces);
  if (!surface) return null;
  const frames = renderedFrames(manifest), slots = new Map<string, { day: number; frame: number }>();
  const days = routePackDays(frames, surface.grid).map(([first, count], day) =>
    Array.from({ length: count }, (_, frame) => {
      const id = frames[first + frame]!.id;
      slots.set(id, { day, frame });
      return id;
    }));
  const layout = { grid: surface.grid, isNative: surface.kind === 'native', slots, days };
  layouts.set(manifest, layout);
  return layout;
}

/** Accept exactly the clipped block and ordered frame ids requested from this run. */
export function routePackMatches(header: RoutePackHeader, manifest: PackManifest, block: readonly [number, number], day: number): boolean {
  if (!Number.isInteger(day) || day < 0 || !Array.isArray(block) || block.length !== 2
    || !Number.isInteger(block[0]) || block[0] < 0 || !Number.isInteger(block[1]) || block[1] < 0) return false;
  const layout = routePackLayout(manifest), ids = layout?.days[day];
  if (!layout || !ids || !header || typeof header !== 'object' || (header.version !== 1 && header.version !== 2)
    || !Array.isArray(header.block) || header.block.length !== 2 || !Array.isArray(header.frames)
    || header.buildId !== manifest.buildId || header.block[0] !== block[0] || header.block[1] !== block[1]) return false;
  const [cols, rows] = routePackCells(layout.grid, block);
  return cols > 0 && rows > 0 && header.columns === cols && header.rows === rows
    && header.frames.length === ids.length && ids.every((id, i) => header.frames[i] === id);
}

/**
 * One pack: `values` and `flags` hold layer-major, then frame, then cell (row-major) entries. Each entry is the
 * `/samples` sample at the cell's centre, a no-lift sample keeping its own value; a flag is the sample's status
 * code in its low two bits and its support bits above.
 */
export interface RoutePack extends RoutePackHeader {
  readonly values: Int16Array;
  readonly flags: Uint8Array;
  /** Version 2 keeps categorical values on their native cells, layer then frame then cell. */
  readonly native?: {
    readonly cells: readonly number[];
    readonly layers: readonly LayerId[];
    readonly scales: readonly number[];
    readonly values: Int16Array;
    readonly flags: Uint8Array;
  };
}

/** Native contributors surrounding this pack's fine cells, bounded by four per pack cell. */
export function routePackNativeCells(grid: Grid, native: Grid, block: readonly [number, number]): number[] {
  const [columns, rows] = routePackCells(grid, block), geometry = prepareGridGeometry(grid), nativeGeometry = prepareGridGeometry(native);
  const cells = new Set<number>();
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const point = geometry.gridToGeographic(block[0] * ROUTE_PACK_SIDE + column, block[1] * ROUTE_PACK_SIDE + row);
    const at = point && locateSampleCell(native, point.lat, point.lon, nativeGeometry);
    if (!at) continue;
    for (const dy of [0, 1]) for (const dx of [0, 1]) {
      if ((dx && at.fractionX === 0) || (dy && at.fractionY === 0)) continue;
      cells.add((at.row + dy) * native.width + (at.column + dx) % native.width);
    }
  }
  return [...cells].sort((a, b) => a - b);
}

/** The scale that keeps `values` within 16 bits at the finest of 100, 10 or 1 per unit. */
export function routePackScale(values: Iterable<number>): number {
  let max = 0;
  for (const value of values) if (Number.isFinite(value)) max = Math.max(max, Math.abs(value));
  return [100, 10, 1].find(scale => max * scale <= 32767) ?? 1;
}

export function encodeRoutePack(pack: RoutePack): Uint8Array {
  const native = pack.native ? { cells: pack.native.cells, layers: pack.native.layers, scales: pack.native.scales } : undefined;
  const header = new TextEncoder().encode(JSON.stringify({ native, version: pack.version, buildId: pack.buildId, block: pack.block, columns: pack.columns, rows: pack.rows, frames: pack.frames, layers: pack.layers, scales: pack.scales }));
  const valuesAt = 8 + header.length + (header.length % 2);
  const out = new Uint8Array(valuesAt + pack.values.byteLength + pack.flags.byteLength + (pack.native ? pack.native.values.byteLength + pack.native.flags.byteLength : 0)), view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, true); view.setUint32(4, header.length, true);
  out.set(header, 8);
  for (let i = 0; i < pack.values.length; i++) view.setInt16(valuesAt + i * 2, pack.values[i]!, true);
  out.set(pack.flags, valuesAt + pack.values.byteLength);
  if (pack.native) {
    const at = valuesAt + pack.values.byteLength + pack.flags.byteLength;
    for (let i = 0; i < pack.native.values.length; i++) view.setInt16(at + i * 2, pack.native.values[i]!, true);
    out.set(pack.native.flags, at + pack.native.values.byteLength);
  }
  return out;
}

function readPackLayout(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 8 || view.getUint32(0, true) !== MAGIC) throw new RangeError('Not a route pack');
  const length = view.getUint32(4, true);
  if (8 + length > bytes.byteLength) throw new RangeError('Route pack header is cut short');
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + length))) as RoutePackHeader & { native?: Omit<NonNullable<RoutePack['native']>, 'values' | 'flags'> };
  if (!header || typeof header !== 'object' || typeof header.buildId !== 'string'
    || !Array.isArray(header.block) || header.block.length !== 2 || !header.block.every(i => Number.isSafeInteger(i) && i >= 0)
    || !Array.isArray(header.frames) || !Array.isArray(header.layers) || !Array.isArray(header.scales)
    || !Number.isSafeInteger(header.columns) || header.columns <= 0 || !Number.isSafeInteger(header.rows) || header.rows <= 0
    || (header.native !== undefined && (!header.native || typeof header.native !== 'object'
      || !Array.isArray(header.native.layers) || !Array.isArray(header.native.cells) || !Array.isArray(header.native.scales)))) {
    throw new RangeError('Route pack does not match its header');
  }
  const count = header.layers.length * header.frames.length * header.columns * header.rows, valuesAt = 8 + length + (length % 2);
  const nativeCount = header.native ? header.native.layers.length * header.frames.length * header.native.cells.length : 0;
  if ((header.version !== 1 && header.version !== 2) || (header.version === 1 && header.native) ||
      ![count, nativeCount].every(n => Number.isSafeInteger(n) && n >= 0) ||
      header.scales.length !== header.layers.length || (header.native && (header.native.scales.length !== header.native.layers.length || header.native.cells.length > ROUTE_PACK_SIDE ** 2 * 4)) || valuesAt + (count + nativeCount) * 3 !== bytes.byteLength) throw new RangeError('Route pack does not match its header');
  return { header, view, valuesAt, count, nativeCount };
}

/** Validate the full pack before caching it without allocating cell arrays. */
export function routePackHeader(bytes: Uint8Array): RoutePackHeader {
  return readPackLayout(bytes).header;
}

export function decodeRoutePack(bytes: Uint8Array): RoutePack {
  const { header, view, valuesAt, count, nativeCount } = readPackLayout(bytes);
  const values = new Int16Array(count);
  for (let i = 0; i < count; i++) values[i] = view.getInt16(valuesAt + i * 2, true);
  let native: RoutePack['native'];
  if (header.native) {
    const at = valuesAt + count * 3, nativeValues = new Int16Array(nativeCount);
    for (let i = 0; i < nativeCount; i++) nativeValues[i] = view.getInt16(at + i * 2, true);
    native = { ...header.native, values: nativeValues, flags: bytes.slice(at + nativeCount * 2) };
  }
  return { ...header, native, values, flags: bytes.slice(valuesAt + count * 2, valuesAt + count * 3) };
}
