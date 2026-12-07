import { describe, expect, it } from 'vitest';
import { SUPPORT_CLOUD_CAPPED, SUPPORT_CUMULUS } from '@av/contracts/layers';
import { deriveLift, deriveNativeColumnDiagnostics, finishStarRating, rateStarColumn, SINK_RATE_MPS, usableLiftTopM, windFromComponents, type StarRatingInput } from '@av/soaring';
import { fixtureBuild } from '../../../tests/forecast-fixture';
import { routeSampleValues, usableCeilingM } from './client-route';
import { pointCardValues } from './client-view';

// The product audit's MET-01 sounding: ground 500 m, a saturated layer at 1,400 m, surface LCL 2,493 m, dry top 3,101 m.
const levels = [[700, 25, 14, 930], [1000, 22, 13, 900], [1400, 17, 16.8, 850], [1800, 13, 5, 805], [2200, 9, 0, 770],
  [2600, 5, -5, 736], [3000, 2, -8, 705], [3400, 4, -8, 670], [3800, 7, -12, 633]]
  .map(([heightM, temperatureC, dewPointC, pressureHpa]) => ({ heightM: heightM!, temperatureC: temperatureC!, dewPointC: dewPointC!, pressureHpa: pressureHpa!, uMps: 4, vMps: 0 }));
const column = { terrainM: 500, surfaceTemperatureC: 28, surfaceDewPointC: 12, surfacePressureHpa: 955, sensibleHeatFluxWm2: 300, latentHeatFluxWm2: 90,
  wind10mU: 3, wind10mV: 0, daylight: true, levels };

describe('one ceiling on stars, route, card and compare', () => {
  const native = deriveNativeColumnDiagnostics(column);
  const fine = deriveLift({ ...column, humidity: { dewPointC: 12 } }, levels.length);
  const fineTopM = column.terrainM + fine.usableDepthM!;
  const support = (native.cumulus ? SUPPORT_CUMULUS : 0) | (native.cloudCapped ? SUPPORT_CLOUD_CAPPED : 0);
  const cell = (value: number) => ({ value, status: 'valid' as const, support, interpolated: false, surfaceId: 'gfs-native' });
  const layers = {
    'usable-lift-msl': cell(fineTopM), 'usable-lift-agl': cell(fine.usableDepthM!), 'thermal-velocity': cell(native.thermalVelocityMps!),
    'surface-lcl-msl': cell(native.surfaceLclM!)
  };

  it('keeps the stratus layer out of the cloud limit', () => {
    expect([native.saturatedLayerM, native.effectiveCloudLimitM, fineTopM]).toEqual([1400, expect.closeTo(2492.7, 1), expect.closeTo(3101.4, 1)]);
    expect(native.cloudCapped).toBe(true);
  });

  // The star rating's inputs as `starInput` builds them from these diagnostics: calm, dry and stable.
  const starColumn = (limitM: number | null): StarRatingInput => {
    const wind = windFromComponents(native.blMeanWindU, native.blMeanWindV).speedMps;
    return { daylight: true, terrainM: column.terrainM, reliefM: 0, ridgeM: column.terrainM, thermalTopM: native.thermalTopM, thermalVelocityMps: native.thermalVelocityMps,
      effectiveCloudLimitM: limitM, surfaceLclM: native.surfaceLclM, mixedLayerLclM: native.mixedLayerLclM, saturatedLayerM: native.saturatedLayerM,
      thermalTopRhPercent: native.thermalTopRhPercent, surfacePressureHpa: column.surfacePressureHpa, wind10mMps: 3, gust10mMps: 5,
      blMeanWindMps: wind, crestWindMps: 4, lowWindMps: 4, nearWindMps: 4, clearWindMps: 4, clearHazardWindMps: 4, capeJkg: 0, lowCloudPercent: 0 };
  };
  const model = { convectionResolving: false, climbScale: 1, capeFactor: 1, gustWindowH: 0, lowCloudPressureBounded: true };
  const rate = (limitM: number | null) => finishStarRating(rateStarColumn(starColumn(limitM), model), 0, 0);

  it('rates the stars on the LCL ceiling: the stratus layer leaves their height alone', () => {
    const stars = rate(native.effectiveCloudLimitM);
    expect(stars).toMatchObject({ status: 'valid', factor: 'climb' });
    // The same column with the height factor taken at the 1,400 m stratus layer (v2's limit) rates lower.
    expect(stars.stars!).toBeGreaterThan(rate(native.saturatedLayerM).stars!);
    expect(stars).toEqual(rate(native.surfaceLclM));
  });

  it('gives the same 2,493 m ceiling everywhere', () => {
    const stars = usableLiftTopM({ terrainM: column.terrainM, thermalTopM: native.thermalTopM, thermalVelocityMps: native.thermalVelocityMps, effectiveCloudLimitM: native.effectiveCloudLimitM }, SINK_RATE_MPS, true);
    const route = usableCeilingM(routeSampleValues({ layers }));
    const card = pointCardValues({ ...fixtureBuild().manifest.frames[0]!, layers });
    expect(stars).toBeCloseTo(native.surfaceLclM!, 6);
    expect(route).toBeCloseTo(native.surfaceLclM!, 6);
    expect(card).toMatchObject({ liftMslM: expect.closeTo(native.surfaceLclM!, 6), liftAglM: expect.closeTo(native.surfaceLclM! - column.terrainM, 6), cloudBase: true });
  });

  it('clamps the card at 0 above ground when cloud base sits at or below it', () => {
    const low = { ...layers, 'usable-lift-msl': cell(1600), 'usable-lift-agl': cell(100), 'surface-lcl-msl': cell(1400) };
    expect(pointCardValues({ ...fixtureBuild().manifest.frames[0]!, layers: low })).toMatchObject({ liftMslM: 1400, liftAglM: 0, cloudBase: true });
    const blue = { ...layers, 'thermal-velocity': { ...cell(2), support: 0 } };
    expect(pointCardValues({ ...fixtureBuild().manifest.frames[0]!, layers: blue })).toMatchObject({ liftMslM: fineTopM, cloudBase: false });
  });
});
