import { describe, expect, it } from 'vitest';
import {
  LENSCHOW_F_MAX, MINIMUM_THERMAL_VELOCITY_MPS, SINK_RATE_MPS, SINK_RATE_PRESETS_MPS, WXTOFLY_SINK_MPS, deriveLift,
  minimumConvectiveVelocityForSinkMps, usableLiftDepthM
} from './index.js';

const column = () => ({ terrainM: 500, surfacePressureHpa: 950, surfaceTemperatureC: 25, humidity: { specificHumidityKgKg: 0.007 },
  sensibleHeatFluxWm2: 20, latentHeatFluxWm2: 5, levels: ([[700, 22.85], [1300, 16.95], [1900, 11.25], [2500, 7.65], [3100, 5.35]] as const)
    .map(([heightM, temperatureC]) => ({ heightM, temperatureC })) });

describe('@av/soaring configurable m/s thresholds and presets', () => {
  it('exposes explicit m/s presets for sailplane, wxtofly, and paraglider sink rates', () => {
    expect([SINK_RATE_PRESETS_MPS.sailplane, SINK_RATE_PRESETS_MPS.wxtofly, WXTOFLY_SINK_MPS, SINK_RATE_PRESETS_MPS.paraglider, SINK_RATE_MPS,
      MINIMUM_THERMAL_VELOCITY_MPS])
      .toEqual([1.0, expect.closeTo(1.143, 6), expect.closeTo(1.143, 6), 1.2, 1.2, 0]);
  });

  it('computes minimum convective velocity w* (m/s) for any sink rate (m/s)', () => {
    const minWStarParaglider = minimumConvectiveVelocityForSinkMps(SINK_RATE_PRESETS_MPS.paraglider);
    const minWStarSailplane = minimumConvectiveVelocityForSinkMps(SINK_RATE_PRESETS_MPS.sailplane);
    expect(minWStarParaglider).toBeCloseTo(1.2 / LENSCHOW_F_MAX, 8);
    expect(minWStarSailplane).toBeLessThan(minWStarParaglider);

    // Just below the minimum w* threshold yields null usable lift depth
    expect(usableLiftDepthM(2000, minWStarParaglider * 0.999)).toBeNull();
    // Above the minimum w* threshold yields positive usable lift depth
    expect(usableLiftDepthM(2000, minWStarParaglider * 1.05)).toBeGreaterThan(600);
    // A custom shape moves the peak: b = 0.4 peaks at ζ = 0.625, where 0.48 × 4 × ∛0.625 × 0.75 ≈ 1.231 m/s beats 1.2.
    expect(usableLiftDepthM(1000, 0.48, { lenschowShape: 0.4 })).toBeCloseTo(851.469, 2);
    expect(usableLiftDepthM(1000, 0.48, { lenschowShape: 0.2 })).toBe(1000);
  });

  it('allows overriding sinkRateMps, minimumThermalVelocityMps, and dryLapseRateKperM in deriveLift', () => {
    const [defaultOut, wxtoflyOut, sailplaneOut, heavySinkOut, highMinWStarOut] = [{}, { sinkRateMps: SINK_RATE_PRESETS_MPS.wxtofly },
      { sinkRateMps: SINK_RATE_PRESETS_MPS.sailplane }, { sinkRateMps: 2.5 }, { minimumThermalVelocityMps: 5.0 }]
      .map(options => deriveLift(column(), 5, options));
    expect([defaultOut!.status, wxtoflyOut!.status, sailplaneOut!.status]).toEqual(['valid', 'valid', 'valid']);
    // Lower sink rate (1.0 m/s < 1.143 m/s < 1.2 m/s) achieves progressively higher usable lift ceiling
    expect(wxtoflyOut!.usableDepthM!).toBeGreaterThan(defaultOut!.usableDepthM!);
    expect(sailplaneOut!.usableDepthM!).toBeGreaterThan(wxtoflyOut!.usableDepthM!);
    // High sink rate or high minimum w* floor suppresses lift to 'no-lift'
    expect([heavySinkOut, highMinWStarOut]).toMatchObject(Array(2).fill({ status: 'no-lift', usableDepthM: 0 }));
  });
});

it('preserves production solver bytes across valid and unavailable branches', () => {
  const input = column();
  expect(JSON.stringify(deriveLift(input, 5))).toBe('{"status":"valid","usableDepthM":1166.3583159326154,"branch":"parcel-crossing","depthM":1407.8947368421057,"thermalVelocityMps":0.9471513891236684}');
  expect(JSON.stringify(deriveLift(input, 3))).toBe('{"status":"valid","usableDepthM":1158.4838004851847,"branch":"profile-top","depthM":1400,"thermalVelocityMps":0.945377693233115}');
  expect(JSON.stringify(deriveLift({ ...input, sensibleHeatFluxWm2: -100, latentHeatFluxWm2: 0 }, 5))).toBe('{"status":"no-lift","usableDepthM":0,"branch":"non-convective","depthM":0,"thermalVelocityMps":0}');
  expect(JSON.stringify(deriveLift({ ...input, humidity: { specificHumidityKgKg: 0.9 } }, 5))).toBe('{"status":"unavailable","usableDepthM":null,"branch":"unavailable","depthM":null,"thermalVelocityMps":null}');
});
