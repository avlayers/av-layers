import { describe, expect, it } from 'vitest';
import { deriveLift, deriveNativeColumnDiagnostics, deriveSoaringViews, nativeColumnWindAtHeight, nativeColumnWindReach, nativeColumnCloudDiagnostics, type NativeDiagnosticInput, type NativeDiagnosticLevel } from './index.js';
import { boltonLclHeightMetersAgl, dewPointFromMixingRatioC, mixingRatioFromDewPointKgKg } from '@av/thermodynamics';
import { deriveCloudRegime } from './views.js';

const column = (): NativeDiagnosticInput & { levels: NativeDiagnosticLevel[] } => ({
  terrainM: 100, surfaceTemperatureC: 25, surfaceDewPointC: 12, surfacePressureHpa: 990,
  sensibleHeatFluxWm2: 8, latentHeatFluxWm2: 0, wind10mU: 0, wind10mV: -4,
  levels: [
    { heightM: 200, temperatureC: 23, dewPointC: 12, pressureHpa: 975, uMps: 0, vMps: -5 },
    { heightM: 600, temperatureC: 19.1, dewPointC: 9, pressureHpa: 925, uMps: 2, vMps: -6 },
    { heightM: 1100, temperatureC: 16.2, dewPointC: 4, pressureHpa: 850, uMps: 4, vMps: -8 },
  ]
});

describe('native diagnostics', () => {
  it('finds the height where the wind first reaches a speed, along the straight wind between levels', () => {
    const input = column(), speed = (z: number) => { const w = nativeColumnWindAtHeight(input, z); return Math.hypot(w.blTopWindU!, w.blTopWindV!); };
    const z = nativeColumnWindReach(input, 200, 7)!;
    expect(z).toBeGreaterThan(600); expect(z).toBeLessThan(1100);
    expect(speed(z)).toBeCloseTo(7, 5);
    expect(nativeColumnWindReach(input, 600, Math.hypot(2, 6))).toBeCloseTo(600, 6);
    expect(nativeColumnWindReach(input, 200, 4)).toBe(200);
    expect(nativeColumnWindReach(input, 200, 20)).toBe(Infinity);
    input.levels[2]!.uMps = Number.NaN;
    expect(nativeColumnWindReach(input, 200, 7)).toBeNull();
    expect(nativeColumnWindReach(input, 200, 6)).toBeCloseTo(nativeColumnWindReach(column(), 200, 6)!, 6);
    input.levels[2]!.uMps = 4; input.levels[2]!.heightM = Number.NaN;
    expect(nativeColumnWindReach(input, 200, 7)).toBeNull();
    // Sub-20 m AGL levels without wind are screened out consistently with nativeColumnWindAtHeight when fromM = terrainM.
    const withNearSurface = column();
    withNearSurface.levels.unshift({ heightM: 112, temperatureC: 24.5, dewPointC: 12, pressureHpa: 988, uMps: null, vMps: null });
    expect(nativeColumnWindReach(withNearSurface, 100, 7)).toBeCloseTo(z, 6);
  });

  it('retains resolved depth and positive convection below the map sink threshold', () => {
    const input = column(), out = deriveNativeColumnDiagnostics(input);
    expect([out.thermalDepthM, out.thermalTopM]).toEqual([expect.closeTo(750), expect.closeTo(850)]);
    expect(out.thermalVelocityMps).toBeGreaterThan(0);
    const fine = deriveLift({ ...input, surfacePressureHpa: 990, sensibleHeatFluxWm2: 8, latentHeatFluxWm2: 0, humidity: { dewPointC: 12 } }, 3);
    expect([fine.status, out.thermalVelocityMps]).toEqual(['no-lift', expect.closeTo(fine.thermalVelocityMps!)]);
    const views = deriveSoaringViews({ ...out, terrainM: 100 });
    expect(views.usableLiftTopV2M).toBeGreaterThan(100);
    expect(views.hcritWxtoflyM).toBeNull();
  });

  it('keeps independent LCL and layer wind when heat flux is missing', () => {
    const input = column(); delete input.sensibleHeatFluxWm2;
    const out = deriveNativeColumnDiagnostics(input);
    expect([out.thermalTopM, out.thermalVelocityMps]).toEqual([expect.closeTo(850), null]);
    expect(out.surfaceLclM).toBeGreaterThan(100);
    expect(out.mixedLayerLclM).toBeGreaterThan(100);
    expect(out.blMeanWindV).toBeLessThan(0);
    expect(deriveSoaringViews({ ...out, terrainM: 100 }).usableLiftTopV2M).toBeNull();
  });

  it('distinguishes known non-convection from an unknown shallow-layer closure', () => {
    const input = column(); input.levels[0] = { ...input.levels[0], temperatureC: 26 };
    const stable = deriveNativeColumnDiagnostics({ ...input, sensibleHeatFluxWm2: 0, latentHeatFluxWm2: 0 });
    const missing = deriveNativeColumnDiagnostics({ ...input, sensibleHeatFluxWm2: undefined });
    expect([stable.thermalDepthM, stable.thermalVelocityMps, stable.thermalTopM, stable.blTopWindV]).toEqual([0, 0, input.terrainM, -4]);
    expect([missing.thermalDepthM, missing.thermalVelocityMps, missing.blTopWindV]).toEqual([null, null, null]);
  });

  it('clips vector and pressure-mass integrals to a shallow model PBL', () => {
    const input: NativeDiagnosticInput = {
      terrainM: 0, surfaceTemperatureC: 20, surfaceDewPointC: 10, surfacePressureHpa: 1000,
      sensibleHeatFluxWm2: 100, latentHeatFluxWm2: 0, pblHeightM: 100, wind10mU: 0, wind10mV: 10,
      levels: [500, 1000, 1500].map((heightM, i) => ({ heightM, temperatureC: 18 - i * 4, dewPointC: 8 - i * 4, pressureHpa: 940 - i * 60, uMps: 10, vMps: 0 }))
    };
    const out = deriveNativeColumnDiagnostics(input);
    expect([out.depthBranch, out.thermalTopM, out.blTopWindU, out.blTopWindV, out.blMeanWindU, out.blMeanWindV])
      .toEqual(['model-pbl-fallback', 100, ...[2, 8, 1, 9].map(value => expect.closeTo(value))]);
    const pTop = 1000 * (940 / 1000) ** 0.2, fraction = (1000 - pTop) / 60;
    const thetaSurface = 293.15, thetaLevel = 291.15 * (1000 / 940) ** 0.2854;
    const mixedT = thetaSurface + 0.5 * fraction * (thetaLevel - thetaSurface) - 273.15;
    const rSurface = mixingRatioFromDewPointKgKg(10, 1000), rLevel = mixingRatioFromDewPointKgKg(8, 940);
    const mixedTd = dewPointFromMixingRatioC(rSurface + 0.5 * fraction * (rLevel - rSurface), 1000);
    expect(out.mixedLayerLclM).toBeCloseTo(boltonLclHeightMetersAgl(mixedT, mixedTd), 8);
  });

  it('does not bridge missing wind or moisture inside the integration layer', () => {
    const input = column(); input.levels[1] = { ...input.levels[1], dewPointC: null, uMps: null };
    const out = deriveNativeColumnDiagnostics(input);
    expect([out.mixedLayerLclM, out.blMeanWindU, out.thermalTopM]).toEqual([null, null, expect.closeTo(850)]);
    expect(out.surfaceLclM).not.toBeNull();
  });

  it('requires full layer support and rejects invalid level counts', () => {
    const input = column(); input.levels[2] = { ...input.levels[2], temperatureC: 10 };
    input.levels[1] = { ...input.levels[1], uMps: undefined };
    expect([deriveNativeColumnDiagnostics(input).blMeanWindU, deriveNativeColumnDiagnostics(input, 1).thermalTopM]).toEqual([null, null]);
    expect(() => deriveNativeColumnDiagnostics(input, 4)).toThrow(RangeError);
  });

  it('caps the climb at the surface LCL and keeps a stratus layer below it as its own output', () => {
    const input = column(); input.levels[0] = { ...input.levels[0], dewPointC: 22.8 };
    const out = deriveNativeColumnDiagnostics(input);
    expect(out.saturatedLayerM).toBe(200);
    expect(out.effectiveCloudLimitM).toBe(out.surfaceLclM);
    expect(out.effectiveCloudLimitM).toBeGreaterThan(1000);
  });

  it('skips night convection while retaining surface LCL and model-PBL winds', () => {
    const input = { ...column(), daylight: false, pblHeightM: 300 };
    delete input.sensibleHeatFluxWm2;
    const out = deriveNativeColumnDiagnostics(input);
    expect([out.thermalDepthM, out.thermalTopM, out.thermalVelocityMps, out.blTopWindU, out.blTopWindV])
      .toEqual([0, 100, 0, expect.closeTo(1), expect.closeTo(-5.5)]);
    expect(out.surfaceLclM).toBeGreaterThan(100); expect(out.mixedLayerLclM).toBeGreaterThan(100);
  });

  it.each(['surface-temperature', 'level-temperature', 'level-height', 'short-profile'] as const)('keeps missing nighttime %s distinct from physical zero', missing => {
    const input = { ...column(), daylight: false, pblHeightM: 300 };
    delete input.sensibleHeatFluxWm2; delete input.latentHeatFluxWm2;
    if (missing === 'surface-temperature') input.surfaceTemperatureC = NaN;
    if (missing === 'level-temperature') input.levels[1]!.temperatureC = NaN;
    if (missing === 'level-height') input.levels[1]!.heightM = NaN;
    const out = deriveNativeColumnDiagnostics(input, missing === 'short-profile' ? 2 : 3);
    expect([out.thermalDepthM, out.thermalTopM, out.thermalVelocityMps, out.depthBranch]).toEqual([null, null, null, 'unavailable']);
    if (missing !== 'level-height') expect(out.blTopWindU).toBeCloseTo(1);
  });

  it('requires pressure and moisture for nighttime velocity while dry depth remains independently known', () => {
    const input = { ...column(), daylight: false, pblHeightM: 300 };
    for (const missing of ['pressure', 'moisture'] as const) {
      const incomplete = { ...input, ...(missing === 'pressure' ? { surfacePressureHpa: null,
        levels: input.levels.map(level => ({ ...level, pressureHpa: null })) } : { surfaceDewPointC: null }) };
      const out = deriveNativeColumnDiagnostics(incomplete);
      expect([out.thermalDepthM, out.thermalTopM, out.thermalVelocityMps, out.blTopWindU]).toEqual([0, 100, null, expect.closeTo(1)]);
    }
    delete input.sensibleHeatFluxWm2; delete input.latentHeatFluxWm2;
    expect(deriveNativeColumnDiagnostics(input).thermalVelocityMps).toBe(0);
  });

  it('interpolates humidity at the thermal top and preserves a missing humidity bracket', () => {
    const input = column(), out = deriveNativeColumnDiagnostics(input);
    expect(out.thermalTopRhPercent).toBeGreaterThan(0); expect(out.thermalTopRhPercent).toBeLessThan(100);
    input.levels[0] = { ...input.levels[0], dewPointC: null };
    expect(deriveNativeColumnDiagnostics(input).thermalTopRhPercent).toBe(out.thermalTopRhPercent);
    input.levels[1] = { ...input.levels[1], dewPointC: null };
    expect(deriveNativeColumnDiagnostics(input).thermalTopRhPercent).toBeNull();
  });

  it('derives layer winds and cloud levels at an emitted top without resolving convection', () => {
    const input = column(); delete input.sensibleHeatFluxWm2;
    const wind = nativeColumnWindAtHeight(input, 400);
    expect([wind.blTopWindU, wind.blTopWindV, wind.blMeanWindU, wind.blMeanWindV]).toEqual([1, -5.5, 1 / 3, -5].map(value => expect.closeTo(value)));
    const cloud = nativeColumnCloudDiagnostics(input, 400);
    expect(cloud.surfaceLclM).toBeGreaterThan(100); expect(cloud.mixedLayerLclM).toBeGreaterThan(100);
    expect([nativeColumnCloudDiagnostics(input, null).mixedLayerLclM, nativeColumnCloudDiagnostics(input, null).surfaceLclM])
      .toEqual([null, cloud.surfaceLclM]);
    expect(() => nativeColumnWindAtHeight(input, 400, 4)).toThrow(RangeError);
  });
});

describe('neutral layers', () => {
  // One neutral atmosphere stored as Float32 Kelvin, translated by 0.01 K: an inversion at 2000 m caps it near 1600 m.
  const column = (kelvin: number) => {
    const levels = [100, 400, 800, 1200, 1600, 2000].map(z => ({ heightM: z, pressureHpa: 1000 * Math.exp(-z / 8400), dewPointC: -5, uMps: 2, vMps: 0,
      temperatureC: Math.fround(kelvin - 0.0098 * z + (z === 2000 ? 1 : 0)) - 273.15 }));
    return { terrainM: 0, surfaceTemperatureC: Math.fround(kelvin) - 273.15, surfaceDewPointC: -5, surfacePressureHpa: 1000,
      sensibleHeatFluxWm2: 300, latentHeatFluxWm2: 100, pblHeightM: 1800, wind10mU: 2, wind10mV: 0, levels };
  };
  it.each([293.14, 293.15, 293.16, 298.15])('keeps the same top as strict lift through a neutral layer at %f K', kelvin => {
    const input = column(kelvin), native = deriveNativeColumnDiagnostics(input), strict = deriveLift({ ...input, humidity: { dewPointC: -5 } }, input.levels.length);
    expect([native.depthBranch, native.thermalDepthM, native.thermalDepthM])
      .toEqual(['parcel-crossing', expect.closeTo(1600, 0), expect.closeTo(strict.depthM!, 3)]);
  });
});

describe('point views', () => {
  it('interpolates North as vector components and keeps calm direction absent', () => {
    const a = 350 * Math.PI / 180, b = 10 * Math.PI / 180;
    const out = deriveSoaringViews({ wind10mU: (-Math.sin(a) - Math.sin(b)) / 2, wind10mV: (-Math.cos(a) - Math.cos(b)) / 2, blMeanWindU: 0, blMeanWindV: 0 });
    expect([out.wind10mSpeedMps, out.wind10mDirDeg, out.blMeanWindSpeedMps, out.blMeanWindDirDeg])
      .toEqual([expect.closeTo(Math.cos(b)), expect.closeTo(0), 0, null]);
  });

  it('rejects a cloud cap below the lower updraft crossing', () => {
    const input = { terrainM: 100, thermalTopM: 2100, thermalVelocityMps: 1, effectiveCloudLimitM: 101 };
    const out = deriveSoaringViews(input);
    expect(out.dryHcritM).toBeGreaterThan(100);
    expect([out.usableLiftTopV2M, out.cloudCapped, deriveSoaringViews({ ...input, effectiveCloudLimitM: 800 }).usableLiftTopV2M]).toEqual([null, true, 800]);
  });

  it('keeps cloud, shear and buoyancy dependencies explicit', () => {
    const out = deriveSoaringViews({ thermalTopM: 2000, surfaceLclM: 1500, thermalVelocityMps: 1, wind10mU: 3, wind10mV: 4, blTopWindU: 6, blTopWindV: 8 });
    expect([out.cuPotentialM, out.cumulus, out.odPotentialM, out.overdeveloped, out.blWindShearMps, out.buoyancyShearRatio, out.usableLiftTopV2M])
      .toEqual([500, true, null, null, 5, 0.2, null]);
  });

  it('requires humid air at thermal top before marking overdevelopment', () => {
    const input = { thermalTopM: 2000, mixedLayerLclM: 1500, thermalVelocityMps: 1 };
    expect([{}, { thermalTopRhPercent: 84 }, { thermalTopRhPercent: 85 }, { mixedLayerLclM: 2500 }, { thermalVelocityMps: 0, thermalTopRhPercent: 90 }]
      .map(change => deriveSoaringViews({ ...input, ...change }).overdeveloped)).toEqual([null, false, true, false, false]);
  });

  it('evaluates whole-grid cloud caps without solving each sink crossing', () => {
    const actual: unknown[] = [], expected: unknown[] = [];
    for (const w of [0, 0.2, 0.5, 0.6, 1, 1.3, 3]) for (const cap of [-1, 0, 5, 100, 625, 1000, 1800, 1999, 2000, 2100]) {
      const basis = { terrainM: 0, thermalTopM: 2000, thermalVelocityMps: w, effectiveCloudLimitM: cap };
      const dry = deriveSoaringViews(basis).dryHcritM;
      actual.push(deriveCloudRegime(basis).cloudCapped);
      expected.push(dry === null ? null : cap < dry);
    }
    expect(actual).toEqual(expected);
  });

  it('preserves surface-to-top endpoint shear and buoyancy-to-shear ratio when an interior jet is present', () => {
    const jetColumn: NativeDiagnosticInput = {
      terrainM: 100, surfaceTemperatureC: 26, surfaceDewPointC: 10, surfacePressureHpa: 990, sensibleHeatFluxWm2: 240, latentHeatFluxWm2: 20,
      wind10mU: 2, wind10mV: 0, levels: [
        { heightM: 450, temperatureC: 22.0, dewPointC: 8, pressureHpa: 950, uMps: 14, vMps: 0 },
        { heightM: 900, temperatureC: 17.5, dewPointC: 6, pressureHpa: 900, uMps: 2, vMps: 0 },
        { heightM: 1400, temperatureC: 15.0, dewPointC: 2, pressureHpa: 850, uMps: 2, vMps: 0 },
      ],
    };
    const diag = deriveNativeColumnDiagnostics(jetColumn);
    expect(diag.thermalTopM).toBeGreaterThan(900);
    expect(diag.blTopWindU).toBeCloseTo(2, 5);
    const views = deriveSoaringViews({ ...diag, terrainM: 100, wind10mU: 2, wind10mV: 0 });
    expect([views.blWindShearMps, views.buoyancyShearRatio]).toEqual([expect.closeTo(0, 6), expect.closeTo(diag.thermalVelocityMps! / 0.2, 5)]);
  });
});
