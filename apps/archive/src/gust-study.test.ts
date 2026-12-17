import { describe, expect, it } from 'vitest';
import {
  BASELINE_IFS_GUST_COEFF,
  evaluateStarGustCap,
  predictGustMps,
  runIfsGustCoeffSweep,
  type GustStudySample
} from './gust-study.js';

const CONVECTIVE_EDDY_FACTOR = (0.5 * 0.40) / 12;

describe('IFS_GUST_COEFF stratified residual-sweep study harness', () => {
  it('matches star-rating.ts:224-230 linear gust taper over 24–36 km/h using @av/soaring parameters', () => {
    // At 24 km/h (taper = 1), convective bonus (4.3 * 2 = 8.6 -> capped at 8 km/h) subtracts fully down to wind10m.
    const low = evaluateStarGustCap(4, 24 / 3.6, 2.0, 0);
    expect(low.taper).toBeCloseTo(1, 6);
    expect(low.effectiveGustKmh).toBeCloseTo(16, 4);
    expect(low.starCap).toBe(5);

    // Mid-taper at 30 km/h (taper = 0.5): 30 - 0.5 * 8 = 26 km/h -> starCap between 5 (24) and 3 (30) = 4.3333.
    const mid = evaluateStarGustCap(4, 30 / 3.6, 2.0, 0);
    expect(mid.taper).toBeCloseTo(0.5, 6);
    expect(mid.effectiveGustKmh).toBeCloseTo(26, 4);
    expect(mid.starCap).toBeCloseTo(5 - (2 / 6) * 2, 4);

    // At 36 km/h and above (taper = 0), every model reads raw launch gust regardless of convective/window excess.
    const high = evaluateStarGustCap(4, 36 / 3.6, 3.0, 3);
    expect(high.taper).toBe(0);
    expect(high.effectiveGustKmh).toBeCloseTo(36, 4);
    expect(high.starCap).toBe(1);
  });

  it('matches av-wrf thermo.py:194-197 verbatim and agrees between uStar+wStar and rescaled-excess branches on convective samples', () => {
    const wind = 5.0;
    const uStar = 0.75;
    const wStar = 2.6;
    const eddyScale = Math.cbrt(uStar ** 3 + CONVECTIVE_EDDY_FACTOR * wStar ** 3);
    const baselineGust = wind + BASELINE_IFS_GUST_COEFF * eddyScale;

    const withUStar: GustStudySample = {
      stationId: 'KDEN',
      validUtc: '2026-12-10T18:00:00.000Z',
      observedGustMps: 9.5,
      forecastWind10mMps: wind,
      forecastGustMps: baselineGust,
      uStarMps: uStar,
      wStarMps: wStar
    };
    const withoutUStar: GustStudySample = {
      stationId: 'KDEN',
      validUtc: '2026-12-10T18:00:00.000Z',
      observedGustMps: 9.5,
      forecastWind10mMps: wind,
      forecastGustMps: baselineGust,
      wStarMps: wStar
    };

    const expectedAt55 = wind + 5.5 * eddyScale;
    expect(predictGustMps(withUStar, 5.5)).toBeCloseTo(expectedAt55, 10);
    expect(predictGustMps(withoutUStar, 5.5)).toBeCloseTo(expectedAt55, 10);
    expect(predictGustMps(withUStar, 5.5)).toBeCloseTo(predictGustMps(withoutUStar, 5.5), 10);
  });

  it('recovers true IFS_GUST_COEFF across meteorological regimes with week-4 holdout + 24h default embargo', () => {
    const trueCoeff = 5.5;
    const startMs = Date.parse('2026-12-01T18:00:00.000Z');
    const samples: GustStudySample[] = [];

    // Generate 28 days of synthetic WRF + station matchups across 3 meteorological regimes
    // (days 0–19 calibration, day 20 inside default 24h embargo, days 21–27 week-4 holdout).
    for (let day = 0; day < 28; day++) {
      const validUtc = new Date(startMs + day * 86_400_000).toISOString();
      const regimeConfigs = [
        { stationId: 'KCNV', wind: 4.5, uStar: 0.7, wStar: 2.4, elevationM: 1655 },
        { stationId: 'KMCH', wind: 8.5, uStar: 0.85, wStar: 0.5, elevationM: 300 },
        { stationId: 'KLGT', wind: 3.0, uStar: 0.4, wStar: 0.4, elevationM: 200 }
      ];
      for (const cfg of regimeConfigs) {
        const noise = day % 2 === 0 ? 0.1 : -0.1;
        const eddy = Math.cbrt(cfg.uStar ** 3 + CONVECTIVE_EDDY_FACTOR * cfg.wStar ** 3);
        const forecastGustAtBaseline = cfg.wind + BASELINE_IFS_GUST_COEFF * eddy;
        const observedGust = cfg.wind + trueCoeff * eddy + noise;
        samples.push({
          stationId: cfg.stationId,
          validUtc,
          observedGustMps: Number(observedGust.toFixed(4)),
          forecastWind10mMps: cfg.wind,
          forecastGustMps: Number(forecastGustAtBaseline.toFixed(4)),
          uStarMps: cfg.uStar,
          wStarMps: cfg.wStar,
          elevationM: cfg.elevationM,
          gustComparable: true
        });
      }
    }

    // Add one non-comparable sample that must be excluded.
    samples.push({
      stationId: 'KBAD',
      validUtc: new Date(startMs + 2 * 86_400_000).toISOString(),
      observedGustMps: 25,
      forecastWind10mMps: 5,
      forecastGustMps: 10,
      gustComparable: false
    });

    const report = runIfsGustCoeffSweep({ samples });

    expect(report.embargoHours).toBe(24);
    expect(report.totalInputSamples).toBe(28 * 3 + 1);
    expect(report.excludedNonComparable).toBe(1);
    expect(report.excludedEmbargo).toBe(3); // day 20 (exact 24h before day 21)
    expect(report.calibrationCount).toBe(20 * 3);
    expect(report.holdoutCount).toBe(7 * 3);
    expect(report.holdoutStartUtc).toBe('2026-12-22T18:00:00.000Z');
    expect(report.recommendedCoeff).toBe(5.5);

    const best = report.candidates.find(c => c.coeff === 5.5)!;
    const baseline = report.candidates.find(c => c.coeff === BASELINE_IFS_GUST_COEFF)!;

    expect(best.calibration.overall.rmseMps).toBeLessThan(0.15);
    expect(best.holdout.overall.rmseMps).toBeLessThan(0.15);
    expect(baseline.holdout.overall.biasMps).toBeGreaterThan(1.0);
    expect(report.baselineHoldoutComparison.deltaRmseMps).toBeLessThan(-1.0);
    expect(report.baselineHoldoutComparison.deltaMaeMps).toBeLessThan(-1.0);
    expect(report.baselineHoldoutComparison.deltaTailBiasMps).not.toBeNull();
    expect(report.baselineHoldoutComparison.deltaTailBiasMps!).toBeLessThan(-1.0);
    expect(report.baselineHoldoutComparison.deltaMissedHazard44Kmh).toBe(0);
    expect(report.baselineHoldoutComparison.deltaFalseAlarm36Kmh).toBeLessThanOrEqual(0);

    // Purely meteorological regimes (high-elevation KCNV classifies as convective, not mountain-ridge).
    expect(Object.keys(best.holdout.byRegime)).toEqual([
      'convective',
      'light-wind',
      'strong-mechanical'
    ]);
    expect(best.holdout.byRegime['strong-mechanical']!.tailCount).toBe(7);
    expect(best.holdout.byRegime['light-wind']!.tailCount).toBe(0);
    expect(best.holdout.byRegime['light-wind']!.tailBiasMps).toBeNull();
  });

  it('rejects an empty holdout split explicitly', () => {
    const sample: GustStudySample = {
      stationId: 'KDEN',
      validUtc: '2026-12-01T12:00:00.000Z',
      observedGustMps: 9.0,
      forecastWind10mMps: 5.0,
      forecastGustMps: 11.0,
      uStarMps: 0.8
    };
    expect(() => runIfsGustCoeffSweep({
      samples: [sample],
      holdoutStartUtc: '2026-12-20T00:00:00.000Z'
    })).toThrow('Holdout split is empty');
  });
});
