import { nearerContributor, normalizeLon, prepareGridGeometry, snapGridCoordinate, withinGeographicBounds, type GeographicBounds, type Grid, type GridGeometry } from '@av/contracts/geometry';
import { STATUS_MASK, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, SUPPORT_MASK } from '@av/contracts/layers';
import type { SamplePlan } from '@av/contracts/sample-reduction';
import { FINE_CELL, LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_TILE_SIZE, WIND_FINE_CELL_BYTES, interleaveBytePlanesInPlace, validateOverviewMode, type TileMask } from '@av/contracts/wind-data';
import { decodePackedWindChunk, type PackedWindChunk } from '@av/forecast/wind';

export const MAX_CHUNKS = 64;

// Scratch shared by every sample on the main thread; callers reset lengths after use.
const plans: SamplePlan[] = Array.from({ length: 2 }, () => ({ contributors: Array.from({ length: 4 }, () => ({ index: 0, row: 0, column: 0, weight: 0 })), byteRange: { offset: 0, length: 0 } }));
const planContributors = plans.map(plan => [...plan.contributors]);
export const chunks: (PackedWindChunk | undefined)[] = [], offsets: number[] = [], values = new Float64Array(4), flags = new Uint8Array(4);

export function samplingPlan(grid: Grid, geometry: GridGeometry, lat: number, lon: number, slot: number): SamplePlan | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isSafeInteger(grid.width) || !Number.isSafeInteger(grid.height) || grid.width <= 0 || grid.height <= 0) return null;
  let x: number, y: number;
  if (grid.kind === 'regular-latlon') {
    if (!Number.isFinite(grid.lon0) || !Number.isFinite(grid.lat0) || !Number.isFinite(grid.dx) || !Number.isFinite(grid.dy) || !grid.dx || !grid.dy || lat < -90 || lat > 90) return null;
    x = snapGridCoordinate((lon - grid.lon0) / grid.dx); y = snapGridCoordinate((lat - grid.lat0) / grid.dy);
    if (grid.wrapLongitude) x = snapGridCoordinate(((x % grid.width) + grid.width) % grid.width);
  } else {
    const point = geometry.geographicToGrid(lat, lon);
    if (!point) return null;
    x = point.x; y = point.y;
  }
  if (!Number.isFinite(x) || !Number.isFinite(y) || (!grid.wrapLongitude && (x < 0 || x > grid.width - 1)) || y < 0 || y > grid.height - 1) return null;
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, plan = plans[slot];
  let count = 0;
  for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) {
    if ((dx && fx === 0) || (dy && fy === 0)) continue;
    const item = planContributors[slot][count++];
    item.row = y0 + dy; item.column = (x0 + dx) % grid.width; item.index = item.row * grid.width + item.column;
    item.weight = (dy ? fy : 1 - fy) * (dx ? fx : 1 - fx);
    plan.contributors[count - 1] = item;
  }
  plan.contributors.length = count;
  return plan;
}

export function targetHeight(plan: SamplePlan, height: number | 'lift', reference: 'agl' | 'msl' = 'agl'): { value: number | null; status: number } {
  if (height !== 'lift' && (!Number.isFinite(height) || height < 0)) throw new RangeError('Invalid AGL height');
  let missing = false, allNoLift = true, noLiftWeight = 0, nearest = 0;
  for (let i = 0; i < plan.contributors.length; i++) {
    const status = flags[i] & STATUS_MASK, item = planContributors[1][i], best = plan.contributors[nearest];
    if (height !== 'lift' && (status === STATUS_NO_LIFT || (flags[i] & SUPPORT_MASK) !== 0)) throw new RangeError('Terrain cell has lift status or support');
    missing ||= status >= STATUS_UNAVAILABLE; allNoLift &&= status === STATUS_NO_LIFT;
    if (status === STATUS_NO_LIFT) noLiftWeight += item.weight;
    if (nearerContributor(item.weight, item.row, item.column, best.weight, best.row, best.column)) nearest = i;
  }
  if (missing || plan.contributors.length === 1) {
    const idx = missing ? nearest : 0, status = flags[idx] & STATUS_MASK;
    if (status !== STATUS_VALID) return { value: null, status };
    if (height === 'lift') return { value: values[idx], status: STATUS_VALID };
    if (reference === 'msl') return height <= values[idx] ? { value: null, status: STATUS_NO_LIFT } : { value: height, status: STATUS_VALID };
    return { value: values[idx] + height, status: STATUS_VALID };
  }
  if (height === 'lift' && (allNoLift || noLiftWeight > 0.5)) return { value: null, status: STATUS_NO_LIFT };
  let value = 0, lo = Infinity, hi = -Infinity;
  for (let i = 0; i < plan.contributors.length; i++) {
    const v = values[i];
    value += v * plan.contributors[i].weight;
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

export function windSlot(grid: Grid, size: number, mask: TileMask | undefined, item: SamplePlan['contributors'][number]): number {
  const tile = Math.floor(item.row / size) * Math.ceil(grid.width / size) + Math.floor(item.column / size);
  return mask ? mask.slot(tile) : tile;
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

/**
 * Stored tiles of `size` grid cells a side that cover `bounds` (plus `padding` cells), as logical
 * tile index and storage slot. Null when more than `maxChunks` tiles would be needed.
 */
export function tileCellsForBounds(grid: Grid, bounds: GeographicBounds, size: number, padding = 2, mask?: TileMask, maxChunks = MAX_CHUNKS): Array<{ logical: number; slot: number }> | null {
  const geometry = prepareGridGeometry(grid), [west, south, east, north] = bounds;
  const span = west <= east ? east - west : east + 360 - west;
  const w = Math.ceil(grid.width / size), h = Math.ceil(grid.height / size);
  if (span > 180) {
    if ((mask ? mask.count : w * h) > maxChunks) return null;
    const cells: Array<{ logical: number; slot: number }> = [];
    for (let logical = 0; logical < w * h; logical++) {
      const slot = mask ? mask.slot(logical) : logical;
      if (slot >= 0) cells.push({ logical, slot });
    }
    return cells;
  }
  const points: Array<{ x: number; y: number }> = [];
  for (let y = 0; y <= 32; y++) for (let x = 0; x <= 32; x++) {
    const point = geometry.geographicToGrid(south + (north - south) * y / 32, normalizeLon(west + span * x / 32));
    if (point) points.push(point);
  }
  for (const x of [0, (grid.width - 1) / 2, grid.width - 1]) for (const y of [0, (grid.height - 1) / 2, grid.height - 1]) {
    const point = geometry.gridToGeographic(x, y);
    if (point && withinGeographicBounds(point.lat, point.lon, bounds)) points.push({ x, y });
  }
  if (!points.length) return [];
  const xs = points.map(p => p.x), ys = points.map(p => p.y), minX = Math.min(...xs), maxX = Math.max(...xs);
  const y0 = Math.max(0, Math.floor((Math.min(...ys) - padding) / size)), y1 = Math.min(h - 1, Math.floor((Math.max(...ys) + padding) / size));
  const intervals = grid.wrapLongitude && maxX - minX > grid.width / 2
    ? [[0, Math.max(...xs.filter(x => x < grid.width / 2)) + padding], [Math.min(...xs.filter(x => x >= grid.width / 2)) - padding, grid.width - 1]]
    : [[minX - padding, maxX + padding]];
  if (grid.wrapLongitude) for (const [s, e] of [...intervals]) {
    if (s < 0) intervals.push([grid.width + s, grid.width - 1]);
    if (e >= grid.width) intervals.push([0, e - grid.width]);
  }
  const result = new Map<number, number>();
  for (const [s, e] of intervals) {
    const x0 = Math.max(0, Math.floor(s / size)), x1 = Math.min(w - 1, Math.floor(e / size));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const logical = y * w + x, slot = mask ? mask.slot(logical) : logical;
      if (slot >= 0 && !result.has(slot) && result.set(slot, logical).size > maxChunks) return null;
    }
  }
  return Array.from(result, ([slot, logical]) => ({ logical, slot }));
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

/** A lift flags byte: status bits 0–1 and support bits 2–7; outside carries no support. */
const validLiftFlags = (flags: number): boolean => (flags & ~(STATUS_MASK | SUPPORT_MASK)) === 0 && ((flags & STATUS_MASK) !== STATUS_OUTSIDE || flags === STATUS_OUTSIDE);

/** A v4 fine cell: packed uses bits 0–1 and 4 only, terrain is never no-lift, both lift flag bytes are valid. */
export function validFineCell(view: DataView, pos: number): boolean {
  const packed = view.getUint8(pos + FINE_CELL.packed);
  return (packed & ~(STATUS_MASK | 16)) === 0 && (packed & STATUS_MASK) !== STATUS_NO_LIFT && view.getUint8(pos + 9) === 0
    && validLiftFlags(view.getUint8(pos + FINE_CELL.mslFlags)) && validLiftFlags(view.getUint8(pos + FINE_CELL.aglFlags));
}

/**
 * A lift pyramid tile: 32×32 six-byte cells with valid flag bytes. A planar (v5) tile is
 * interleaved in place first, so the cache holds one copy; decode each fetched buffer once.
 */
export function validateLiftChunk(stored: Uint8Array, planar = false): DataView {
  if (stored.length !== LIFT_OVERVIEW_TILE_SIZE ** 2 * LIFT_OVERVIEW_CELL_BYTES) throw new Error('Invalid lift chunk size');
  const bytes = planar ? interleaveBytePlanesInPlace(stored, LIFT_OVERVIEW_CELL_BYTES) : stored;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < bytes.length; i += LIFT_OVERVIEW_CELL_BYTES) {
    if (!validLiftFlags(view.getUint8(i + 4)) || !validLiftFlags(view.getUint8(i + 5))) throw new Error('Invalid lift chunk');
  }
  return view;
}

/**
 * Validates one fetched chunk. `planar` (v5) fine and lift chunks are interleaved in place as in
 * v4, so readers see one layout and the cache holds one copy; decode each fetched buffer once.
 */
export function validateChunk(kind: string, stored: Uint8Array, tileSize: number, levels: number, isOverview: boolean, planar = false): PackedWindChunk | DataView {
  let bytes = stored;
  if (kind === 'wind') {
    const columns = decodePackedWindChunk(bytes);
    if (columns.count !== tileSize ** 2 || columns.levels !== levels) throw new Error('Numeric chunk dimensions mismatch');
    return columns;
  }
  if (kind.startsWith('lift-')) return validateLiftChunk(bytes, planar);
  if (isOverview) return validateOverviewMode(bytes);
  if (planar) bytes = interleaveBytePlanesInPlace(bytes, WIND_FINE_CELL_BYTES);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < bytes.length; i += WIND_FINE_CELL_BYTES) if (!validFineCell(view, i)) throw new Error('Invalid numeric companion');
  return view;
}
