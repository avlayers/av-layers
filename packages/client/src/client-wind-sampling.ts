import { nearerContributor, prepareGridGeometry, type GeographicBounds, type Grid, type GridGeometry } from '@av/contracts/geometry';
import { STATUS_MASK, STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID, SUPPORT_MASK } from '@av/contracts/layers';
import { planPreparedSample, sampleScratch, type SamplePlan } from '@av/contracts/sample-reduction';
import { WIND_SURFACE, validLiftFlags, LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_TILE_SIZE, WIND_FINE_CELL_BYTES, interleaveBytePlanesInPlace, validateOverviewMode, windSlot, type TileMask } from '@av/contracts/wind-data';
import { decodePackedWindChunk, type PackedWindChunk } from '@av/records/wind';
import { MAX_CHUNKS, tileCellsForBounds, validFineCell } from './client-wind-tiles.ts';
export { MAX_CHUNKS, tileCellsForBounds, validFineCell };

// Scratch shared by every sample on the main thread; callers reset lengths after use.
const plans = [/* @__PURE__ */ sampleScratch(), /* @__PURE__ */ sampleScratch()];
export const chunks: (PackedWindChunk | undefined)[] = [], offsets: number[] = [], values = /* @__PURE__ */ new Float64Array(4), flags = /* @__PURE__ */ new Uint8Array(4);

export function samplingPlan(grid: Grid, geometry: GridGeometry, lat: number, lon: number, slot: number): SamplePlan | null {
  return planPreparedSample(grid, geometry, lat, lon, plans[slot]);
}

export function targetHeight(plan: SamplePlan, height: number | 'lift', reference: 'agl' | 'msl' = 'agl'): { value: number | null; status: number } {
  if (height !== 'lift' && (!Number.isFinite(height) || height < 0)) throw new RangeError('Invalid AGL height');
  let missing = false, allNoLift = true, noLiftWeight = 0, nearest = 0;
  for (let i = 0; i < plan.contributors.length; i++) {
    const status = flags[i]! & STATUS_MASK, item = plan.contributors[i]!, best = plan.contributors[nearest]!;
    if (height !== 'lift' && (status === STATUS_NO_LIFT || (flags[i]! & SUPPORT_MASK) !== 0)) throw new RangeError('Terrain cell has lift status or support');
    missing ||= status >= STATUS_UNAVAILABLE; allNoLift &&= status === STATUS_NO_LIFT;
    if (status === STATUS_NO_LIFT) noLiftWeight += item.weight;
    if (nearerContributor(item.weight, item.row, item.column, best.weight, best.row, best.column)) nearest = i;
  }
  if (missing || plan.contributors.length === 1) {
    const idx = missing ? nearest : 0, status = flags[idx]! & STATUS_MASK;
    if (status !== STATUS_VALID) return { value: null, status };
    if (height === 'lift') return { value: values[idx]!, status: STATUS_VALID };
    if (reference === 'msl') return height <= values[idx]! ? { value: null, status: STATUS_NO_LIFT } : { value: height, status: STATUS_VALID };
    return { value: values[idx]! + height, status: STATUS_VALID };
  }
  if (height === 'lift' && (allNoLift || noLiftWeight > 0.5)) return { value: null, status: STATUS_NO_LIFT };
  let value = 0, lo = Infinity, hi = -Infinity;
  for (let i = 0; i < plan.contributors.length; i++) {
    const v = values[i]!;
    value += v * plan.contributors[i]!.weight;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (height === 'lift') return { value, status: STATUS_VALID };
  if (lo <= hi) value = Math.min(hi, Math.max(lo, value));
  if (reference === 'msl') return height <= value ? { value: null, status: STATUS_NO_LIFT } : { value: height, status: STATUS_VALID };
  return { value: value + height, status: STATUS_VALID };
}

export interface WindSampleGrid {
  readonly latitudes: readonly number[];
  readonly longitudes: readonly number[];
}

/** Exact bilinear donors for fixed samples. Consume each scratch plan before projecting the next point. */
export function tilesForSamples(grid: Grid, samples: readonly WindSampleGrid[], size: number, mask?: TileMask): number[] | null {
  const geometry = prepareGridGeometry(grid), slots = new Set<number>();
  for (const { latitudes, longitudes } of samples) for (const lat of latitudes) for (const lon of longitudes) {
    const plan = samplingPlan(grid, geometry, lat, lon, 0);
    if (!plan) continue;
    for (const item of plan.contributors) {
      const slot = windSlot(grid, size, mask, item);
      if (slot >= 0 && slots.add(slot).size > MAX_CHUNKS) return null;
    }
  }
  return [...slots].sort((a, b) => a - b);
}

export function tilesForBounds(grid: Grid, bounds: GeographicBounds, size: number, padding = 2, mask?: TileMask): number[] | null {
  return tileCellsForBounds(grid, bounds, size, padding, mask)?.map(cell => cell.slot) ?? null;
}

export function overviewCoordinate(point: number, length: number, stride: number, wrap = false): number {
  const last = Math.ceil(length / stride) - 1, center = (stride - 1) / 2, tail = length - last * stride;
  if (!last) return 0;
  if (tail < stride) {
    if (point > (last - 1) * stride + center) return last - 1 + (point - (last - 1) * stride - center) / ((stride + tail) / 2);
    if (wrap && point < center) return (point - center) / ((stride + tail) / 2);
  }
  return (point - center) / stride;
}

/**
 * A lift pyramid tile: 32×32 six-byte cells with valid flag bytes, stored as byte planes. It is
 * interleaved in place first, so the cache holds one copy; decode each fetched buffer once.
 */
export function validateLiftChunk(stored: Uint8Array): DataView {
  if (stored.length !== LIFT_OVERVIEW_TILE_SIZE ** 2 * LIFT_OVERVIEW_CELL_BYTES) throw new Error('Invalid lift chunk size');
  const bytes = interleaveBytePlanesInPlace(stored, LIFT_OVERVIEW_CELL_BYTES);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < bytes.length; i += LIFT_OVERVIEW_CELL_BYTES) {
    if (!validLiftFlags(view.getUint8(i + 4)) || !validLiftFlags(view.getUint8(i + 5))) throw new Error('Invalid lift chunk');
  }
  return view;
}

/**
 * Validates one fetched chunk. Fine and lift chunks, stored as byte planes, are interleaved in place,
 * so readers see one layout and the cache holds one copy; decode each fetched buffer once.
 */
export function validateChunk(kind: string, stored: Uint8Array, tileSize: number, levels: number, isOverview: boolean): PackedWindChunk | DataView {
  let bytes = stored;
  if (kind.startsWith('wind')) {
    const surface = kind === WIND_SURFACE;
    const columns = decodePackedWindChunk(bytes, surface);
    if (columns.count !== tileSize ** 2 || columns.levels !== (surface ? 0 : levels)) throw new Error('Numeric chunk dimensions mismatch');
    return columns;
  }
  if (kind.startsWith('lift-')) return validateLiftChunk(bytes);
  if (isOverview) return validateOverviewMode(bytes);
  bytes = interleaveBytePlanesInPlace(bytes, WIND_FINE_CELL_BYTES);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < bytes.length; i += WIND_FINE_CELL_BYTES) if (!validFineCell(view, i)) throw new Error('Invalid numeric companion');
  return view;
}
