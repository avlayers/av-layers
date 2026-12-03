/**
 * Route packs: the route planner's layers for one block of grid points over one run of hours, so the browser
 * reads any route inside it without another request. `encodeRoutePack` (API) and `decodeRoutePack` (client) own
 * the bytes; `routePackBlocks` counts the packs over a grid.
 */
import { SAMPLE_BLOCK_SIZE } from './format.js';
import type { Grid } from './geometry.js';
import type { LayerId } from './layers.js';

/**
 * The layers a route reads: lift, the Windgram's dome inputs, boundary-layer wind, the star rating's hazard, and
 * the surface weather the profile shows.
 */
export const ROUTE_LAYERS = [
  'usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'thermal-top-msl', 'surface-lcl-msl', 'bl-mean-wind-u', 'bl-mean-wind-v', 'star-rating', 'star-rating-reason',
  'sfc-temp-c', 'sfc-dewpoint-c', 'cloud-cover-total', 'cloud-cover-low', 'precip-rate'
] as const satisfies readonly LayerId[];

/** Grid cells along each side of a pack: one sample block, so a pack reads one stored block per shard. */
export const ROUTE_PACK_SIDE = SAMPLE_BLOCK_SIZE;
/** Hours per pack: pack `n` holds manifest frames `n * ROUTE_PACK_FRAMES` onward. */
export const ROUTE_PACK_FRAMES = 24;
/** A pack's bytes before compression stay under this. */
export const MAX_ROUTE_PACK_BYTES = 1 << 20;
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

export interface RoutePackHeader {
  readonly version: 1;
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

/**
 * One pack: `values` and `flags` hold layer-major, then frame, then cell (row-major) entries. Each entry is the
 * `/samples` sample at the cell's centre, a no-lift sample keeping its own value; a flag is the sample's status
 * code in its low two bits and its support bits above.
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
