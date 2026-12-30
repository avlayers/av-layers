import { coverageIndices, LAYER_IDS, STATUS_MASK, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, SUPPORT_PARCEL_CROSSING, SUPPORT_PBL_CLOSURE, SUPPORT_PROFILE_TOP, type CoverageMask, type LayerId, type SparseCoverage } from '@av/contracts';
import { fieldOffset, type GridField, type PackedGridField } from '@av/records/sampler';

export function summarizeFields(
  fields: Partial<Record<LayerId, GridField>>,
  mask: CoverageMask,
  outputIndices = coverageIndices(mask).output,
  layers: readonly LayerId[] = LAYER_IDS.filter(layer => fields[layer] !== undefined),
  invalidCounts?: Partial<Record<LayerId, number>>
) {
  const packed = new Map<SparseCoverage, Uint32Array>();
  function offsetsFor(field: GridField | PackedGridField) {
    if (!('coverage' in field)) return outputIndices;
    let offsets = packed.get(field.coverage);
    if (!offsets) {
      offsets = outputIndices.map(index => fieldOffset(field, index, mask.grid.width));
      packed.set(field.coverage, offsets);
    }
    return offsets;
  }

  return Object.fromEntries(layers.map(layer => {
    const field = fields[layer];
    if (!field) throw new Error(`Missing derived field for layer ${layer}`);
    const counts = { valid: 0, noLift: 0, unavailable: 0, outside: 0, parcelCrossing: 0, profileTop: 0, pblClosure: 0 };
    let min = Infinity, max = -Infinity, total = 0;
    for (const offset of offsetsFor(field)) {
      const flags = field.flags[offset], status = flags & STATUS_MASK;
      if (status === STATUS_VALID) {
        const value = field.values[offset];
        if (!Number.isFinite(value)) throw new Error(`Non-finite valid sample in ${layer}`);
        counts.valid++; min = Math.min(min, value); max = Math.max(max, value); total += value;
      } else if (status === STATUS_NO_LIFT) counts.noLift++;
      else if (status === STATUS_UNAVAILABLE) counts.unavailable++;
      else if (status === STATUS_OUTSIDE) counts.outside++;
      if (flags & SUPPORT_PARCEL_CROSSING) counts.parcelCrossing++;
      if (flags & SUPPORT_PROFILE_TOP) counts.profileTop++;
      if (flags & SUPPORT_PBL_CLOSURE) counts.pblClosure++;
    }
    return [layer, { ...counts, invalidValues: invalidCounts?.[layer] ?? 0, noValidOutput: counts.valid === 0, min: counts.valid ? min : null, max: counts.valid ? max : null, mean: counts.valid ? total / counts.valid : null }];
  }));
}
