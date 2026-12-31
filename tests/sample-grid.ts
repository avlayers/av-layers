/** Point-samples a whole dense or packed field through the live plan, coverage and reduction steps, for sampler parity tests. */
import { STATUS_OUTSIDE, type LayerId } from '@av/contracts/layers';
import type { Grid } from '@av/contracts/geometry';
import { fieldOffset, samplingCovered, type GridField, type PackedGridField, type SamplingMask } from '@av/records/sampler';
import { planSample, sampleCells, type ReductionSpec, type Sample } from '@av/contracts/sample-reduction';

function validateSamplingField(grid: Grid, field: GridField, mask?: SamplingMask): void {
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

export function sampleGrid(grid: Grid, field: GridField | PackedGridField, lat: number, lon: number, layer: LayerId | ReductionSpec, mask?: SamplingMask, retainNoLiftValue = false): Sample {
  const outside: Sample = { value: null, status: STATUS_OUTSIDE, support: 0, interpolated: false };
  if (mask && !samplingCovered(mask, lat, lon)) return outside;
  const plan = planSample(grid, lat, lon);
  if (!plan) return outside;
  validateSamplingField(grid, field, mask);
  return sampleCells(plan, plan.contributors.map(c => { const i = fieldOffset(field, c.index, grid.width); return { value: field.values[i], flags: field.flags[i] }; }), layer, retainNoLiftValue);
}
