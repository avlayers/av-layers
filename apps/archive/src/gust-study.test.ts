import { describe, expect, it } from 'vitest';
import {
  BASELINE_IFS_GUST_COEFF,
  evaluateStarGustCap,
  predictGustMps,
  runIfsGustCoeffSweep,
  type GustStudySample
} from './gust-study.js';

describe('IFS_GUST_COEFF stratified residual-sweep study harness', () => {
  it('matches star-rating.ts:224-230 linear gust taper over 24–36 km/h', () => {
    // At 24 km/h (taper = 1), convective bonus (4.3 * 2 = 8 -> capped at 8 km/h) subtracts fully down to wind10m.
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

  it('recovers true IFS_GUST_COEFF across regimes with week-4 holdout and improves over 7.71 baseline', () => {
    const trueCoeff = 5.5;
    const startMs = Date.parse('2026-12-01T18:00:00.000Z');
    const samples: GustStudySample[] = [];

    // Generate 28 days of synthetic WRF + station matchups across 4 regimes (days 0–20 calibration, days 21–27 week-4 holdout).
    for (let day = 0; day < 28; day++) {
      const validUtc = new Date(startMs + day * 86_400_000).toISOString();
      const regimeConfigs = [
        { stationId: 'KMTN', wind: 6.5, uStar: 0.9, wStar: 1.0, elevationM: 1850, expectedRegime: 'mountain-ridge' },
        { stationId: 'KCNV', wind: 4.5, uStar: 0.7, wStar: 2.4, elevationM: 450, expectedRegime: 'convective' },
        { stationId: 'KMCH', wind: 8.5, uStar: 0.85, wStar: 0.5, elevationM: 300, expectedRegime: 'strong-mechanical' },
        { stationId: 'KLGT', wind: 3.0, uStar: 0.4, wStar: 0.4, elevationM: 200, expectedRegime: 'light-wind' }
      ];
      for (const cfg of regimeConfigs) {
        // Deterministic tiny zero-mean noise (+/- 0.1 m/s)
        const noise = day % 2 === 0 ? 0.1 : -0.1;
        const forecastGustAtBaseline = cfg.wind + BASELINE_IFS_GUST_COEFF * cfg.uStar;
        const observedGust = cfg.wind + trueCoeff * cfg.uStar + noise;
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

    expect(report.totalInputSamples).toBe(28 * 4 + 1);
    expect(report.excludedNonComparable).toBe(1);
    expect(report.calibrationCount).toBe(21 * 4);
    expect(report.holdoutCount).toBe(7 * 4);
    expect(report.holdoutStartUtc).toBe('2026-12-22T18:00:00.000Z');
    expect(report.recommendedCoeff).toBe(5.5);

    const best = report.candidates.find(c => c.coeff === 5.5)!;
    const baseline = report.candidates.find(c => c.coeff === BASELINE_IFS_GUST_COEFF)!;

    // Best candidate beats 7.71 baseline on both calibration and week-4 holdout.
    expect(best.calibration.overall!.rmseMps).toBeLessThan(0.15);
    expect(best.holdout.overall!.rmseMps).toBeLessThan(0.15);
    expect(baseline.holdout.overall!.biasMps).toBeGreaterThan(1.0);
    expect(report.baselineHoldoutComparison.deltaRmseMps!).toBeLessThan(-1.0);
    expect(report.baselineHoldoutComparison.deltaMaeMps!).toBeLessThan(-1.0);
    expect(report.baselineHoldoutComparison.deltaFalseAlarm36Kmh!).toBeLessThanOrEqual(0);

    // All 4 regimes are stratified cleanly in both splits.
    expect(Object.keys(best.holdout.byRegime).sort()).toEqual([
      'convective',
      'light-wind',
      'mountain-ridge',
      'strong-mechanical'
    ]);
    // Strong-mechanical and mountain-ridge have observed gusts >= 10 m/s (tail).
    expect(best.holdout.byRegime['strong-mechanical']!.tailCount).toBe(7);
    expect(best.holdout.byRegime['mountain-ridge']!.tailCount).toBe(7);
    expect(best.holdout.byRegime['light-wind']!.tailCount).toBe(0);
    expect(best.holdout.byRegime['light-wind']!.tailBiasMps).toBeNull();
  });

  it('rescales mechanical excess identically without explicit uStarMps and honors embargoHours', () => {
    const sampleWithUStar: GustStudySample = {
      stationId: 'KDEN',
      validUtc: '2026-12-10T18:00:00.000Z',
      observedGustMps: 9.0,
      forecastWind10mMps: 5.0,
      forecastGustMps: 5.0 + 7.71 * 0.8 + 1.0,
      uStarMps: 0.8,
      convectiveGustMps: 1.0
    };
    const sampleWithoutUStar: GustStudySample = {
      stationId: 'KDEN',
      validUtc: '2026-12-10T18:00:00.000Z',
      observedGustMps: 9.0,
      forecastWind10mMps: 5.0,
      forecastGustMps: 5.0 + 7.71 * 0.8 + 1.0,
      convectiveGustMps: 1.0
    };
    expect(predictGustMps(sampleWithUStar, 5.5)).toBeCloseTo(predictGustMps(sampleWithoutUStar, 5.5), 10);

    const embargoReport = runIfsGustCoeffSweep({
      samples: [
        { ...sampleWithoutUStar, validUtc: '2026-12-01T12:00:00.000Z' },
        { ...sampleWithoutUStar, validUtc: '2026-12-14T18:00:00.000Z' }, // inside 24h embargo before 12-15T12:00
        { ...sampleWithoutUStar, validUtc: '2026-12-16T12:00:00.000Z' }
      ],
      holdoutStartUtc: '2026-12-15T12:00:00.000Z',
      embargoHours: 24,
      candidates: [5.0, 6.0, 7.71]
    });
    expect(embargoReport.calibrationCount).toBe(1);
    expect(embargoReport.excludedEmbargo).toBe(1);
    expect(embargoReport.holdoutCount).toBe(1);
  });
});
