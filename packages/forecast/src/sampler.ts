import { FINE_CELL, FINE_CELL_OUTPUT, WIND_FINE_TILE_SIZE, fineCellOffset, windSlot, type TileMask } from '@av/contracts/wind-data';
import { STATUS_MASK, STATUS_OUTSIDE, STATUS_VALID } from '@av/contracts/layers';
import { locateSampleCell, nearerContributor, withinGeographicBounds, type Grid, type GridGeometry } from '@av/contracts/geometry';
export { nearerContributor } from '@av/contracts/geometry';
import { planSample, projectedGeometry, type SamplePlan } from '@av/contracts/sample-reduction';
export { planSample, publishedReduction, sampleCells, type Cell, type Sample, type SamplePlan } from '@av/contracts/sample-reduction';
import { isCovered, type CoverageMask, type SparseCoverageMask } from '@av/contracts/coverage-query';
import { sparseCoverageLookup, type SparseCoverage } from '@av/contracts/sparse-coverage';

/**
 * Map flags per cell. `storm` holds the rain field's unshifted storm level, including dry lightning.
 * `cloud` holds the surface-LCL field's shifted cloud tier, hilltop, land and stability bits.
 */
export interface GridField { values: Float32Array; flags: Uint8Array; storm?: Uint8Array; cloud?: Uint8Array }
export interface PackedGridField extends GridField { coverage: SparseCoverage }
export type SparseSamplingMask = SparseCoverageMask;
export type SamplingMask = CoverageMask | SparseSamplingMask;

/** Where grid cell `index` sits in `field`'s values: undefined outside a packed field's coverage. */
function coveredOffset(field: GridField, index: number, width: number): number | undefined {
  return 'coverage' in field ? sparseCoverageLookup((field as PackedGridField).coverage, index % width, Math.floor(index / width))?.offset : index;
}

export function fieldOffset(field: GridField, index: number, width: number): number {
  const offset = coveredOffset(field, index, width);
  if (offset === undefined) throw new RangeError('Sampling contributor is outside active coverage');
  return offset;
}

export function samplingCovered(mask: SamplingMask, lat: number, lon: number): boolean {
  if (!('coverage' in mask)) return isCovered(mask, lat, lon);
  if (!withinGeographicBounds(lat, lon, mask.bounds)) return false;
  let geometry: GridGeometry | null;
  try { geometry = projectedGeometry(mask.grid); } catch { return false; }
  const located = locateSampleCell(mask.grid, lat, lon, geometry);
  if (!located) return false;
  const { column, row, fractionX: fx, fractionY: fy } = located;
  const next = mask.grid.wrapLongitude ? (column + 1) % mask.grid.width : column + 1;
  const x = fx < 0.5 ? column : fx > 0.5 ? next : Math.min(column, next);
  const y = fy <= 0.5 ? row : Math.min(mask.grid.height - 1, row + 1);
  return sparseCoverageLookup(mask.coverage, x, y)?.output === true;
}

type Contributor = SamplePlan['contributors'][number];

/** The first heaviest output cell in a covered sample. Across the seam the last column comes first. */
export function profileDonorFromPlan(coverage: SparseCoverage, plan: SamplePlan): Contributor | null {
  let donor: Contributor | null = null;
  for (const cell of plan.contributors) {
    if (donor && cell.weight <= donor.weight) continue;
    if (sparseCoverageLookup(coverage, cell.column, cell.row)?.output) donor = cell;
  }
  return donor;
}

export function profileDonor(mask: SparseSamplingMask, lat: number, lon: number): Contributor | null {
  const plan = samplingCovered(mask, lat, lon) ? planSample(mask.grid, lat, lon) : null;
  return plan && profileDonorFromPlan(mask.coverage, plan);
}

/** The pack layout supplies the byte range for a native profile and its same-cell scalars. */
export function donorPlan(donor: Contributor): SamplePlan {
  return { contributors: [{ ...donor, weight: 1 }], byteRange: { offset: 0, length: 0 } };
}

/** Distinct fine DEM tiles a point needs, in contributor order. */
export function fineTerrainSlots(grid: Grid, plan: SamplePlan, mask: TileMask | null): number[] {
  const slots: number[] = [];
  for (const cell of plan.contributors) {
    const slot = windSlot(grid, WIND_FINE_TILE_SIZE, mask, cell);
    if (slot >= 0 && !slots.includes(slot)) slots.push(slot);
  }
  return slots;
}

interface FineTerrain {
  readonly elevationM: number | null;
  readonly status: 'valid' | 'outside-domain' | 'unavailable';
  readonly interpolated: boolean;
}

/** Static fine DEM in m MSL. A masked donor permits nearest fallback. A missing tile withholds the sample. */
export function sampleFineTerrain(
  grid: Grid, plan: SamplePlan, mask: TileMask | null, tiles: ReadonlyMap<number, DataView>,
  validCell: (view: DataView, pos: number) => boolean
): FineTerrain | 'invalid' {
  let nearest = plan.contributors[0]!, nearestPacked = STATUS_OUTSIDE, nearestM = 0;
  let missing = false, blended = 0;
  for (const cell of plan.contributors) {
    const slot = windSlot(grid, WIND_FINE_TILE_SIZE, mask, cell);
    let packed = STATUS_OUTSIDE, elevationM = 0;
    if (slot >= 0) {
      const view = tiles.get(slot);
      if (!view) return { elevationM: null, status: 'unavailable', interpolated: false };
      const pos = fineCellOffset(cell);
      if (!validCell(view, pos)) return 'invalid';
      packed = view.getUint8(pos + FINE_CELL.packed);
      elevationM = view.getInt16(pos + FINE_CELL.terrain, true);
    }
    missing ||= (packed & STATUS_MASK) !== STATUS_VALID;
    blended += elevationM * cell.weight;
    if (cell === nearest || nearerContributor(cell.weight, cell.row, cell.column, nearest.weight, nearest.row, nearest.column)) {
      nearest = cell;
      nearestPacked = packed;
      nearestM = elevationM;
    }
  }
  const status = nearestPacked & STATUS_MASK;
  if (!(nearestPacked & FINE_CELL_OUTPUT) || status === STATUS_OUTSIDE) return { elevationM: null, status: 'outside-domain', interpolated: false };
  if (status !== STATUS_VALID) return { elevationM: null, status: 'unavailable', interpolated: false };
  const interpolated = !missing && plan.contributors.length > 1;
  return { elevationM: interpolated ? blended : nearestM, status: 'valid', interpolated };
}
