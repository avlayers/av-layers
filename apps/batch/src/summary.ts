import { coverageIndices, LAYER_IDS, layerSurface, STATUS_MASK, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, SUPPORT_PARCEL_CROSSING, SUPPORT_PBL_CLOSURE, SUPPORT_PROFILE_TOP, type CoverageMask, type LayerId, type SparseCoverage } from '@av/contracts';
import { fieldOffset, type GridField, type PackedGridField } from '@av/records/sampler';
import * as z from '@av/contracts/zod';

const cellCount = z.number().check(z.int(), z.nonnegative());
const statistic = z.nullable(z.number());
/** One layer's output cells in one frame, as `summarizeFields` writes it into the shard receipt. */
const layerSummarySchema = z.strictObject({
  valid: cellCount, noLift: cellCount, unavailable: cellCount, outside: cellCount, parcelCrossing: cellCount, profileTop: cellCount, pblClosure: cellCount,
  invalidValues: cellCount, noValidOutput: z.boolean(), min: statistic, max: statistic, mean: statistic
});
export type LayerSummary = z.infer<typeof layerSummarySchema>;
type FrameSummaries = Partial<Record<LayerId, LayerSummary>>;
const layerSummaries = Object.fromEntries(LAYER_IDS.map(layer => [layer, z.optional(layerSummarySchema)])) as Record<LayerId, z.ZodMiniOptional<typeof layerSummarySchema>>;
/** One frame's record in the shard receipt: its layer summaries beside its wall-clock `timings`. */
export const frameSummarySchema = z.strictObject({ ...layerSummaries, timings: z.record(z.string(), z.number()) });
export type FrameSummary = z.infer<typeof frameSummarySchema>;

export function summarizeFields(
  fields: Partial<Record<LayerId, GridField>>,
  mask: CoverageMask,
  outputIndices = coverageIndices(mask).output,
  layers: readonly LayerId[] = LAYER_IDS.filter(layer => fields[layer] !== undefined),
  invalidCounts?: Partial<Record<LayerId, number>>
): FrameSummaries {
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
    return [layer, { ...counts, invalidValues: invalidCounts?.[layer] ?? 0, noValidOutput: counts.valid === 0, min: counts.valid ? min : null, max: counts.valid ? max : null, mean: counts.valid ? total / counts.valid : null } satisfies LayerSummary];
  }));
}

// The fine-terrain layers are the lift layers, whose dark cells are no-lift.
const LIFT_LAYERS = LAYER_IDS.filter(layer => layerSurface(layer) === 'fine');

/**
 * Lift layers with no valid cell in any of `frames` and an unavailable cell in some: the run lacked an input lift needs.
 * Dark and stable cells are no-lift, so a night or a lift-free winter day passes; a model without lift layers passes.
 */
export function liftLayersWithoutData(frames: readonly FrameSummaries[]): LayerId[] {
  return LIFT_LAYERS.filter(layer => {
    const summaries = frames.flatMap(frame => frame[layer] ?? []);
    return summaries.every(summary => summary.valid === 0) && summaries.some(summary => summary.unavailable > 0);
  });
}

/** Frames of a layer that hold no valid cell and an unavailable one, out of the frames that carry the layer. */
export const emptyLayersSchema = z.record(z.string(), z.strictObject({ empty: cellCount, frames: cellCount }));
export type EmptyLayers = z.infer<typeof emptyLayersSchema>;

/**
 * Layers with frames that hold no valid cell and an unavailable one: an input the layer reads was missing in that hour.
 * `liftLayersWithoutData` owns the lift layers, whose dark cells are no-lift.
 */
export function emptyLayerFrames(frames: readonly FrameSummaries[]): EmptyLayers {
  const counts: EmptyLayers = {};
  for (const frame of frames) for (const layer of LAYER_IDS) {
    const summary = frame[layer];
    if (!summary || (LIFT_LAYERS as readonly LayerId[]).includes(layer)) continue;
    const count = counts[layer] ??= { empty: 0, frames: 0 };
    count.frames++;
    if (summary.valid === 0 && summary.unavailable > 0) count.empty++;
  }
  return Object.fromEntries(Object.entries(counts).filter(([, count]) => count.empty > 0));
}
