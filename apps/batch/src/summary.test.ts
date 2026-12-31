import { describe, expect, it, vi } from 'vitest';
import { STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, SUPPORT_PARCEL_CROSSING, SUPPORT_PBL_CLOSURE, SUPPORT_PROFILE_TOP, type CoverageMask, type LayerId } from '@av/contracts';
import * as sampler from '@av/records/sampler';
import type { GridField, PackedGridField } from '@av/records/sampler';
import { nativeSparseMask, sparseActiveIndices } from './whole-domain/coverage.js';
import { emptyLayerFrames, liftLayersWithoutData, summarizeFields, type LayerSummary } from './summary.js';

describe('per-frame scientific summaries', () => {
  it('counts output statuses and support and summarizes valid values only', () => {
    const mask: CoverageMask = { grid: { kind: 'regular-latlon' as const, earthRadiusM: 6371229, width: 5, height: 1, lon0: 0, lat0: 0, dx: 1, dy: -1, wrapLongitude: false }, output: new Uint8Array([15]), halo: new Uint8Array([16]), tiles: new Uint8Array(1), maxZoom: 0 };
    const lift: GridField = { values: new Float32Array([100, 300, 999, NaN, 5000]), flags: new Uint8Array([STATUS_VALID | SUPPORT_PARCEL_CROSSING, STATUS_VALID | SUPPORT_PROFILE_TOP, STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_OUTSIDE]) };
    const rain: GridField = { values: new Float32Array([0, 2, NaN, NaN, 99]), flags: new Uint8Array([STATUS_VALID, STATUS_VALID, STATUS_UNAVAILABLE, STATUS_UNAVAILABLE, STATUS_OUTSIDE]) };
    const fields: Partial<Record<LayerId, GridField>> = { 'usable-lift-msl': lift, 'usable-lift-agl': lift, 'precip-rate': rain };
    const result = summarizeFields(fields, mask);
    expect(result['usable-lift-msl']).toEqual({ valid: 2, noLift: 1, unavailable: 1, outside: 0, parcelCrossing: 1, profileTop: 1, pblClosure: 0, invalidValues: 0, noValidOutput: false, min: 100, max: 300, mean: 200 });
    expect(result['precip-rate']).toEqual({ valid: 2, noLift: 0, unavailable: 2, outside: 0, parcelCrossing: 0, profileTop: 0, pblClosure: 0, invalidValues: 0, noValidOutput: false, min: 0, max: 2, mean: 1 });
    rain.flags.fill(STATUS_UNAVAILABLE);
    expect(summarizeFields(fields, mask)['precip-rate']).toMatchObject({ valid: 0, unavailable: 4, min: null, max: null, mean: null, noValidOutput: true });
    expect(summarizeFields(fields, mask, undefined, ['precip-rate'], { 'precip-rate': 3 })['precip-rate']).toMatchObject({ invalidValues: 3, valid: 0 });
  });
});

describe('packed field summaries', () => {
  const mask: CoverageMask = {
    grid: { kind: 'regular-latlon', earthRadiusM: 6371229, width: 8, height: 1, lon0: 0, lat0: 0, dx: 1, dy: -1, wrapLongitude: false },
    output: Uint8Array.of(0b01111010), halo: Uint8Array.of(0b00000101), tiles: Uint8Array.of(1), maxZoom: 0
  };
  // Only 1, 3, 4, 5 and 6 are outputs. Reading a halo as a valid sample would throw.
  const dense: GridField = {
    values: Float32Array.of(NaN, 1e20, NaN, 1, -1e20, NaN, NaN, NaN),
    flags: Uint8Array.of(STATUS_VALID, STATUS_VALID | SUPPORT_PARCEL_CROSSING, STATUS_VALID,
      STATUS_VALID | SUPPORT_PROFILE_TOP, STATUS_VALID | SUPPORT_PBL_CLOSURE, STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID)
  };
  function pack(halo = mask.halo): PackedGridField {
    const { coverage } = nativeSparseMask({ ...mask, halo });
    const indices = [...sparseActiveIndices(coverage)];
    return { coverage, values: Float32Array.from(indices, i => dense.values[i]), flags: Uint8Array.from(indices, i => dense.flags[i]) };
  }

  it('resolves each offset once per layout even with equal-size masks and shifted halos', () => {
    const a = pack(), b = pack(Uint8Array.of(0b10000100));
    const mixed = { 'sfc-temp-c': a, 'cape-jkg': b, 'mslp-hpa': { ...a }, 'precip-rate': dense };
    const layers = ['precip-rate', 'sfc-temp-c', 'cape-jkg', 'mslp-hpa'] as const;
    const invalid = { 'cape-jkg': 2 };
    const reference = summarizeFields(Object.fromEntries(layers.map(id => [id, dense])), mask, undefined, layers, invalid);
    const lookup = vi.spyOn(sampler, 'fieldOffset');
    const result = summarizeFields(mixed, mask, undefined, layers, invalid);
    expect(lookup).toHaveBeenCalledTimes(2 * 5);
    lookup.mockRestore();
    expect(Object.keys(result)).toEqual(layers);
    expect(result).toStrictEqual(reference);
    expect(result['sfc-temp-c']).toMatchObject({ mean: 0, parcelCrossing: 1, profileTop: 1, pblClosure: 1 });
  });

  it('follows each partial list in order, even when reordering changes the sum', () => {
    const fields = { 'cape-jkg': pack() };
    const read = (...indices: number[]) => summarizeFields(fields, mask, Uint32Array.from(indices))['cape-jkg']!;
    expect(read(4, 1, 3).mean).toBe(1 / 3);
    expect(read(1, 3, 4).mean).toBe(0);
    expect(read(5, 6)).toMatchObject({ noLift: 1, unavailable: 1, noValidOutput: true, min: null, max: null, mean: null });
    expect(read()).toMatchObject({ valid: 0, noLift: 0, unavailable: 0, noValidOutput: true });
  });

  it('rejects missing layers, absent cells and non-finite values even on reused offsets', () => {
    const field = pack();
    expect(() => summarizeFields({}, mask, undefined, ['cape-jkg'])).toThrow('Missing derived field for layer cape-jkg');
    expect(() => summarizeFields({ 'cape-jkg': field }, mask, Uint32Array.of(7))).toThrow('outside active coverage');
    const bad = { ...field, values: field.values.slice().fill(Infinity) };
    expect(() => summarizeFields({ 'sfc-temp-c': field, 'cape-jkg': bad }, mask, undefined, ['sfc-temp-c', 'cape-jkg']))
      .toThrow('Non-finite valid sample in cape-jkg');
  });
});

describe('lift layers without data', () => {
  const summary = (counts: Partial<LayerSummary>): LayerSummary => ({ valid: 0, noLift: 0, unavailable: 0, outside: 0, parcelCrossing: 0, profileTop: 0, pblClosure: 0,
    invalidValues: 0, noValidOutput: counts.valid === undefined || counts.valid === 0, min: null, max: null, mean: null, ...counts });
  const lift = (counts: Partial<LayerSummary>) => ({ 'usable-lift-msl': summary(counts), 'usable-lift-agl': summary(counts) });

  it('names a lift layer with unavailable cells and no valid cell in any frame', () => {
    expect(liftLayersWithoutData([lift({ noLift: 30, unavailable: 10 }), lift({ unavailable: 40 })])).toEqual(['usable-lift-msl', 'usable-lift-agl']);
    expect(liftLayersWithoutData([{ ...lift({ unavailable: 40 }), 'usable-lift-agl': summary({ valid: 1, unavailable: 39 }) }])).toEqual(['usable-lift-msl']);
  });

  it('passes one blank hour, a night, a lift-free day, other blank layers and models without lift', () => {
    expect(liftLayersWithoutData([lift({ unavailable: 40 }), lift({ valid: 1, unavailable: 39 })])).toEqual([]);
    expect(liftLayersWithoutData([lift({ noLift: 40 }), lift({ noLift: 40 })])).toEqual([]);
    expect(liftLayersWithoutData([lift({}), { 'precip-rate': summary({ unavailable: 40 }) }])).toEqual([]);
    expect(liftLayersWithoutData([{ 'precip-rate': summary({ unavailable: 40 }) }])).toEqual([]);
    expect(liftLayersWithoutData([])).toEqual([]);
  });

  it('counts the frames of each layer that hold no valid cell and an unavailable one', () => {
    const frame = (rain: Partial<LayerSummary>, liftCounts: Partial<LayerSummary> = { valid: 10, noLift: 30 }) => ({ ...lift(liftCounts), 'precip-rate': summary(rain), 'bl-convergence': summary({ noLift: 40 }) });
    expect(emptyLayerFrames([frame({ unavailable: 40 }), frame({ valid: 1, unavailable: 39 }), frame({ unavailable: 40 })])).toEqual({ 'precip-rate': { empty: 2, frames: 3 } });
    expect(emptyLayerFrames([frame({ valid: 40 }, { noLift: 30, unavailable: 10 }), frame({ valid: 40 })]))
      .toEqual({ 'usable-lift-msl': { empty: 1, frames: 2 }, 'usable-lift-agl': { empty: 1, frames: 2 } });
    expect(emptyLayerFrames([frame({ valid: 40 }), { 'bl-convergence': summary({ noLift: 30, unavailable: 10 }) }])).toEqual({ 'bl-convergence': { empty: 1, frames: 2 } });
    expect(emptyLayerFrames([frame({ valid: 40 }, { noLift: 40 }), frame({ valid: 0 })])).toBeUndefined();
  });
});
