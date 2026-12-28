import { describe, expect, it } from 'vitest';
import {
  CONVERGENCE_PARAMETERS, LENSCHOW_F_MAX, NATIVE_DIAGNOSTIC_PARAMETERS, SINK_RATE_MPS, STAR_RATING_PARAMETERS,
  STAR_WIND_SOFTENING_PARAMETERS, STORM_BOLT_PARAMETERS, SURFACE_VISIBILITY_BANDS_M, WXTOFLY_SINK_MPS, deriveLift,
  shearedLift, usableLiftDepthM
} from './index.js';
import { DEFAULT_SOARING_PARAMETERS } from './parameters.js';

const column = () => ({ terrainM: 500, surfacePressureHpa: 950, surfaceTemperatureC: 25, humidity: { specificHumidityKgKg: 0.007 },
  sensibleHeatFluxWm2: 20, latentHeatFluxWm2: 5, levels: ([[700, 22.85], [1300, 16.95], [1900, 11.25], [2500, 7.65], [3100, 5.35]] as const)
    .map(([heightM, temperatureC]) => ({ heightM, temperatureC })) });

describe('usableLiftDepthM', () => {
  it('finds the bisection root at thresholds, near the peak and across seeded brackets', () => {
    const reference = (depth: number, velocity: number): number | null => {
      const curve = (z: number) => 4 * Math.cbrt(z) * (1 - 0.8 * z);
      if (!Number.isFinite(depth) || !Number.isFinite(velocity) || depth <= 0 || velocity <= 0 || velocity * LENSCHOW_F_MAX < 1.2) return null;
      if (velocity * curve(1) >= 1.2) return depth;
      let lo = 0.3125, hi = 1;
      for (let i = 0; i < 60; i++) {
        const mid = (lo + hi) / 2;
        if (velocity * curve(mid) >= 1.2) lo = mid; else hi = mid;
      }
      return depth * ((lo + hi) / 2);
    };
    let seed = 0x6352e7;
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
    const peak = 1.2 / LENSCHOW_F_MAX;
    const thresholds = [Number.MIN_VALUE, 1, 10_000, Number.MAX_VALUE, NaN, -1].flatMap(depth =>
      [0, peak, peak * (1 + Number.EPSILON), peak * (1 + 1e-9), 1.5, 1.5 * (1 - Number.EPSILON), 10, NaN].map(velocity => [depth, velocity] as const));
    const seeded = Array.from({ length: 10_000 }, () => [10 ** (random() * 8 - 3), 0.5 + random() * 1.2] as const);
    for (const [depth, velocity] of [...thresholds, ...seeded]) {
      const actual = usableLiftDepthM(depth, velocity), expected = reference(depth, velocity);
      if (expected === null) { expect(actual).toBeNull(); continue; }
      expect(actual).not.toBeNull();
      if (expected > 0) expect(Math.abs(actual! - expected) / expected).toBeLessThan(1e-7);
      expect(actual).toBeGreaterThanOrEqual(0.3125 * depth); expect(actual).toBeLessThanOrEqual(depth);
    }
    // A sink/w that rounds just past the curve's maximum still returns the peak height.
    expect(usableLiftDepthM(1, 0.12288322958983301, 0.25016730238703944)).toBeGreaterThanOrEqual(0.3125);
  });
  it('applies the 1.2 m/s threshold at peak and resolved top', () => {
    expect(usableLiftDepthM(1000, 1.2 / LENSCHOW_F_MAX - 1e-6)).toBeNull();
    expect(usableLiftDepthM(1000, 1.2 / LENSCHOW_F_MAX)).toBeCloseTo(312.5, 3);
    expect(usableLiftDepthM(1000, 1.5)).toBe(1000);
    expect(usableLiftDepthM(1000, 1)).toBeGreaterThan(312.5); expect(usableLiftDepthM(1000, 1)).toBeLessThan(1000);
  });
  it('reaches higher for a lower sink rate', () => {
    const [paraglider, wxtofly, sailplane] = [SINK_RATE_MPS, WXTOFLY_SINK_MPS, 1].map(sink => usableLiftDepthM(2000, 0.9, sink)!);
    expect(wxtofly).toBeGreaterThan(paraglider);
    expect(sailplane).toBeGreaterThan(wxtofly);
    expect(usableLiftDepthM(2000, 0.9, 2.5)).toBeNull();
  });
});

it('preserves production solver bytes across valid and unavailable branches', () => {
  const input = column();
  expect(JSON.stringify(deriveLift(input, 5))).toBe('{"status":"valid","usableDepthM":1166.3583159326147,"branch":"parcel-crossing","depthM":1407.8947368421057,"thermalVelocityMps":0.9471513891236684}');
  expect(JSON.stringify(deriveLift(input, 3))).toBe('{"status":"valid","usableDepthM":1158.4838004851847,"branch":"profile-top","depthM":1400,"thermalVelocityMps":0.945377693233115}');
  expect(JSON.stringify(deriveLift({ ...input, sensibleHeatFluxWm2: -100, latentHeatFluxWm2: 0 }, 5))).toBe('{"status":"no-lift","usableDepthM":0,"branch":"non-convective","depthM":0,"thermalVelocityMps":0}');
  expect(JSON.stringify(deriveLift({ ...input, humidity: { specificHumidityKgKg: 0.9 } }, 5))).toBe('{"status":"unavailable","usableDepthM":null,"branch":"unavailable","depthM":null,"thermalVelocityMps":null}');
});

describe('shearedLift', () => {
  it('flags dry climbing thermals at or below B/S 0.35 and suppresses on weak lift, rain, or missing input', () => {
    expect(shearedLift(0.2, 0.35)).toBe(true);
    expect(shearedLift(1.5, 0.2, 0.04)).toBe(true);
    expect(shearedLift(0.19, 0.35)).toBe(false);
    expect(shearedLift(1.5, 0.36)).toBe(false);
    expect(shearedLift(1.5, 0.2, 0.05)).toBe(false);
    expect(shearedLift(null, 0.2)).toBe(false);
    expect(shearedLift(1.5, null)).toBe(false);
    expect(shearedLift(NaN, 0.2)).toBe(false);
  });
});

it('keeps surface visibility band edges frozen and separate from hashed method parameters', () => {
  expect(SURFACE_VISIBILITY_BANDS_M).toEqual({ veryLow: 1500, reduced: 5000 });
  expect(Object.isFrozen(SURFACE_VISIBILITY_BANDS_M)).toBe(true);
  for (const params of [
    DEFAULT_SOARING_PARAMETERS, NATIVE_DIAGNOSTIC_PARAMETERS, CONVERGENCE_PARAMETERS,
    STAR_RATING_PARAMETERS, STAR_WIND_SOFTENING_PARAMETERS, STORM_BOLT_PARAMETERS
  ]) {
    expect(Object.keys(params).some(key => /vis|sight/i.test(key))).toBe(false);
  }
});
