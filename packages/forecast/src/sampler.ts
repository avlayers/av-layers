import { STATUS_OUTSIDE, type LayerId } from '@av/contracts/layers';
import { locateSampleCell, withinGeographicBounds, type GeographicBounds, type Grid, type GridGeometry } from '@av/contracts/geometry';
export { nearerContributor } from '@av/contracts/geometry';
import { planSample, projectedGeometry, sampleCells, type ReductionSpec, type Sample } from '@av/contracts/sample-reduction';
export { planSample, publishedReduction, sampleCells, type Cell, type Sample, type SamplePlan } from '@av/contracts/sample-reduction';
import { isCovered, type CoverageMask } from '@av/contracts/coverage-query';
import { sparseCoverageLookup, type SparseCoverage } from '@av/contracts/sparse-coverage';

/**
 * `storm`: deriveFrame's precip-rate storm level per grid cell (`PRECIP_STORM`, `PRECIP_LIGHTNING`); `cloud`: the surface-LCL field's cloud
 * tier, hilltop and land bits per stored cell, already shifted (`CLOUD_TIER_SHIFT`). Only map-data publishes either.
 */
export interface GridField { values: Float32Array; flags: Uint8Array; storm?: Uint8Array; cloud?: Uint8Array }
export interface PackedGridField extends GridField { coverage: SparseCoverage }
export interface SparseSamplingMask { grid: Grid; bounds?: GeographicBounds; tiles: Uint8Array; maxZoom: number; coverage: SparseCoverage }
export type SamplingMask = CoverageMask | SparseSamplingMask;

export function validateSamplingField(grid: Grid, field: GridField, mask?: SamplingMask): void {
  if (!(field.values instanceof Float32Array) || !(field.flags instanceof Uint8Array)) throw new RangeError('Invalid field arrays');
  const coverage = 'coverage' in field ? (field as PackedGridField).coverage : undefined;
  if (coverage) {
    if (coverage.width !== grid.width || coverage.height !== grid.height || coverage.wrapLongitude !== grid.wrapLongitude ||
        field.values.length !== coverage.offsets[coverage.offsets.length - 1] || field.flags.length !== field.values.length ||
        (mask && (!('coverage' in mask) || mask.coverage !== coverage))) throw new RangeError('Packed field does not match coverage');
  } else if (field.values.length !== grid.width * grid.height || field.flags.length !== field.values.length || (mask && 'coverage' in mask)) {
    throw new RangeError('field size differs from grid');
  }
}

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

/** @internal */
export function sampleGrid(grid: Grid, field: GridField | PackedGridField, lat: number, lon: number, layer: LayerId | ReductionSpec, mask?: SamplingMask): Sample {
  const outside: Sample = { value: null, status: STATUS_OUTSIDE, support: 0, interpolated: false };
  if (mask && !samplingCovered(mask, lat, lon)) return outside;
  const plan = planSample(grid, lat, lon);
  if (!plan) return outside;
  validateSamplingField(grid, field, mask);
  return sampleCells(plan, plan.contributors.map(c => { const i = fieldOffset(field, c.index, grid.width); return { value: field.values[i], flags: field.flags[i] }; }), layer);
}
