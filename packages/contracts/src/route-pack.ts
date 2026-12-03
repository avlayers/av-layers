/**
 * Route packs: the route planner's layers for one block of grid points over one run of hours, so the browser
 * reads any route inside it without another request. `encodeRoutePack` (API) and `decodeRoutePack` (client) own
 * the bytes; `routePackLattice` owns which grid cells a pack holds.
 */
import { gridSpacingM, type Grid } from './geometry.js';
import type { LayerId } from './layers.js';

/**
 * The layers a route reads: lift, the Windgram's dome inputs, boundary-layer wind, the star rating's hazard, and
 * the surface weather the profile shows.
 */
export const ROUTE_LAYERS = [
  'usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'thermal-top-msl', 'surface-lcl-msl', 'bl-mean-wind-u', 'bl-mean-wind-v', 'star-rating', 'star-rating-reason',
  'sfc-temp-c', 'sfc-dewpoint-c', 'cloud-cover-total', 'cloud-cover-low', 'precip-rate'
] as const satisfies readonly LayerId[];

/** Lattice points along each side of a pack. */
export const ROUTE_PACK_SIDE = 16;
/** Hours per pack: pack `n` holds manifest frames `n * ROUTE_PACK_FRAMES` onward. */
export const ROUTE_PACK_FRAMES = 24;
/** Lattice points are at least this far apart: finer grids keep every second (or third) cell. */
const MIN_SPACING_M = 2500;
/** A pack's bytes before compression stay under this. */
export const MAX_ROUTE_PACK_BYTES = 1 << 20;
/** Value that stands for no value. */
export const ROUTE_PACK_NULL = -32768;
const MAGIC = 0x50525641; // "AVRP" little-endian

/** The lattice over `grid`: every `stride`-th cell, in `columns` × `rows` points and `blocks` packs across and down. */
export function routePackLattice(grid: Grid): { stride: number; columns: number; rows: number; blocks: [number, number] } {
  const stride = Math.max(1, Math.ceil(MIN_SPACING_M / gridSpacingM(grid)));
  const columns = Math.ceil(grid.width / stride), rows = Math.ceil(grid.height / stride);
  return { stride, columns, rows, blocks: [Math.ceil(columns / ROUTE_PACK_SIDE), Math.ceil(rows / ROUTE_PACK_SIDE)] };
}

export interface RoutePackHeader {
  readonly version: 1;
  readonly buildId: string;
  readonly block: readonly [number, number];
  /** Lattice points in this pack, across and down: `ROUTE_PACK_SIDE` except at the grid's edge. */
  readonly columns: number;
  readonly rows: number;
  readonly frames: readonly string[];
  readonly layers: readonly LayerId[];
  /** A stored value is the value times `scales[layer]`, rounded. */
  readonly scales: readonly number[];
}

/**
 * One pack: `values` and `flags` hold layer-major, then frame, then point (row-major) entries. A flag is the
 * sample's status code in its low two bits and its support bits above, as the sampler reports them.
 */
export interface RoutePack extends RoutePackHeader {
  readonly values: Int16Array;
  readonly flags: Uint8Array;
}

/** The scale that keeps `values` within 16 bits at the finest of 100, 10 or 1 per unit. */
export function routePackScale(values: Iterable<number>): number {
  let max = 0;
  for (const value of values) if (Number.isFinite(value)) max = Math.max(max, Math.abs(value));
  return [100, 10, 1].find(scale => max * scale <= 32767) ?? 1;
}

export function encodeRoutePack(pack: RoutePack): Uint8Array {
  const header = new TextEncoder().encode(JSON.stringify({ version: pack.version, buildId: pack.buildId, block: pack.block, columns: pack.columns, rows: pack.rows, frames: pack.frames, layers: pack.layers, scales: pack.scales }));
  const valuesAt = 8 + header.length + (header.length % 2);
  const out = new Uint8Array(valuesAt + pack.values.byteLength + pack.flags.byteLength), view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, true); view.setUint32(4, header.length, true);
  out.set(header, 8);
  for (let i = 0; i < pack.values.length; i++) view.setInt16(valuesAt + i * 2, pack.values[i]!, true);
  out.set(pack.flags, valuesAt + pack.values.byteLength);
  return out;
}

export function decodeRoutePack(bytes: Uint8Array): RoutePack {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 8 || view.getUint32(0, true) !== MAGIC) throw new RangeError('Not a route pack');
  const length = view.getUint32(4, true);
  if (8 + length > bytes.byteLength) throw new RangeError('Route pack header is cut short');
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + length))) as RoutePackHeader;
  const count = header.layers.length * header.frames.length * header.columns * header.rows, valuesAt = 8 + length + (length % 2);
  if (header.version !== 1 || header.scales.length !== header.layers.length || valuesAt + count * 3 !== bytes.byteLength) throw new RangeError('Route pack does not match its header');
  const values = new Int16Array(count);
  for (let i = 0; i < count; i++) values[i] = view.getInt16(valuesAt + i * 2, true);
  return { ...header, values, flags: bytes.slice(valuesAt + count * 2) };
}
