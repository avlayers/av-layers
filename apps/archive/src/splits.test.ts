import { describe, expect, it } from 'vitest';
import {
  assertNoSplitLeakage,
  buildVerificationEligibilityMatrix,
  coarseGfsDonorIds,
  coarseGfsFootprintId,
  generateHoldoutSplits
} from './splits.js';

describe('manifest-driven verification eligibility matrix & holdout splits', () => {
  it('derives eligibility matrix from models.json capturing wrf-va-1km 36h overlapping runs and GFS 72h fine / 3h tail cutoffs', () => {
    const matrix = buildVerificationEligibilityMatrix();
    expect(matrix.models.length).toBeGreaterThan(0);

    const gfs = matrix.models.find(m => m.modelId === 'gfs')!;
    expect(gfs.observationCalibrationEligible).toBe(true);
    expect(gfs.revisionPredictionEligible).toBe(true);
    expect(gfs.fineMaxLeadHour).toBe(72);
    expect(gfs.nativeMaxLeadHour).toBe(168);
    expect(gfs.hasThreeHourlyTail).toBe(true);

    const wrf = matrix.models.find(m => m.modelId === 'wrf-va-1km')!;
    expect(wrf.observationCalibrationEligible).toBe(true);
    expect(wrf.nativeMaxLeadHour).toBe(36);
    expect(wrf.overlappingCycles).toBe(true);
    expect(wrf.revisionPredictionEligible).toBe(true);
  });

  it('groups connected station epochs and coarse 0.25° GFS footprints atomically with embargoed temporal episodes', () => {
    // s1 epoch1 and s1 epoch2 moved slightly into an adjacent 0.25° cell that also contains s2.
    // Union-find MUST keep s1-e1, s1-e2, and s2-e1 in the exact same fold!
    const stations = [
      { stationId: 's1', epochId: 's1-e1', coordId: '1', latE5: 3810000, lonE5: -7810000, allowRetention: true, allowEvaluation: true },
      { stationId: 's1', epochId: 's1-e2', coordId: '2', latE5: 3830000, lonE5: -7810000, allowRetention: true, allowEvaluation: true },
      { stationId: 's2', epochId: 's2-e1', coordId: '3', latE5: 3831000, lonE5: -7811000, allowRetention: true, allowEvaluation: true },
      { stationId: 's3', epochId: 's3-e1', coordId: '4', latE5: 4650000, lonE5: 1050000, allowRetention: true, allowEvaluation: true },
      { stationId: 's4-no-eval', epochId: 's4-e1', coordId: '5', latE5: 4700000, lonE5: 1100000, allowRetention: true, allowEvaluation: false }
    ];

    expect(coarseGfsFootprintId(3830000, -7810000)).toBe(coarseGfsFootprintId(3831000, -7811000));

    const split = generateHoldoutSplits({
      splitVersion: 'v2026-12-14',
      seed: 'windmark-seed-1',
      taskTrack: 'observation-calibration',
      stations,
      trainEndUtc: '2026-09-01T00:00:00.000Z',
      valEndUtc: '2026-10-15T00:00:00.000Z',
      testEndUtc: '2026-12-01T00:00:00.000Z',
      embargoHours: 48
    });

    // s4-no-eval must be excluded.
    expect(split.stationEpochFold['s4-e1']).toBeUndefined();
    // Connected component {s1-e1, s1-e2, s2-e1} must share one fold.
    expect(split.stationEpochFold['s1-e1']).toBe(split.stationEpochFold['s1-e2']);
    expect(split.stationEpochFold['s1-e1']).toBe(split.stationEpochFold['s2-e1']);
    expect(split.temporal.valStartUtc).toBe('2026-09-03T00:00:00.000Z');
    expect(split.temporal.testStartUtc).toBe('2026-10-17T00:00:00.000Z');

    // Deterministic across runs.
    const repeat = generateHoldoutSplits({
      splitVersion: 'v2026-12-14',
      seed: 'windmark-seed-1',
      taskTrack: 'observation-calibration',
      stations,
      trainEndUtc: '2026-09-01T00:00:00.000Z',
      valEndUtc: '2026-10-15T00:00:00.000Z',
      testEndUtc: '2026-12-01T00:00:00.000Z',
      embargoHours: 48
    });
    expect(repeat.contentSha256).toBe(split.contentSha256);

    // Leakage verifier rejects tampered cross-fold station sharing and invalid timestamps.
    expect(() => assertNoSplitLeakage({
      ...split,
      spatialClusters: [
        { clusterId: 'a', fold: 'train', stationIds: ['s1'], coarseGfsCellIds: ['c1'], epochIds: ['e1'] },
        { clusterId: 'b', fold: 'test', stationIds: ['s1'], coarseGfsCellIds: ['c2'], epochIds: ['e2'] }
      ],
      stationEpochFold: { e1: 'train', e2: 'test' }
    })).toThrow('Spatial leakage');

    expect(() => assertNoSplitLeakage({
      ...split,
      temporal: { ...split.temporal, trainEndUtc: 'not-a-date' }
    })).toThrow('Temporal leakage');

    // Duplicate epochId and NaN spatial fractions must reject.
    expect(() => generateHoldoutSplits({
      splitVersion: 'v2026-12-14',
      seed: 'windmark-seed-1',
      taskTrack: 'observation-calibration',
      stations: [stations[0]!, stations[0]!],
      trainEndUtc: '2026-09-01T00:00:00.000Z',
      valEndUtc: '2026-10-15T00:00:00.000Z',
      testEndUtc: '2026-12-01T00:00:00.000Z'
    })).toThrow('Duplicate epochId');

    expect(() => generateHoldoutSplits({
      splitVersion: 'v2026-12-14',
      seed: 'windmark-seed-1',
      taskTrack: 'observation-calibration',
      stations,
      trainEndUtc: '2026-09-01T00:00:00.000Z',
      valEndUtc: '2026-10-15T00:00:00.000Z',
      testEndUtc: '2026-12-01T00:00:00.000Z',
      spatialValFraction: Number.NaN
    })).toThrow('finite');

    // Adjacent stations straddling an integer 0.25° GFS grid center (38.249° vs 38.251°) share the 38.25° bilinear donor node and never split across folds.
    const southDonors = coarseGfsDonorIds(3824900, -7810000);
    const northDonors = coarseGfsDonorIds(3825100, -7810000);
    expect(southDonors.filter(id => northDonors.includes(id)).length).toBeGreaterThan(0);
    const boundarySplit = generateHoldoutSplits({
      splitVersion: 'v2026-12-14',
      seed: 'windmark-boundary-seed',
      taskTrack: 'observation-calibration',
      stations: [
        { stationId: 'south', epochId: 'south-e1', coordId: '10', latE5: 3824900, lonE5: -7810000, allowRetention: true, allowEvaluation: true },
        { stationId: 'north', epochId: 'north-e1', coordId: '11', latE5: 3825100, lonE5: -7810000, allowRetention: true, allowEvaluation: true }
      ],
      trainEndUtc: '2026-09-01T00:00:00.000Z',
      valEndUtc: '2026-10-15T00:00:00.000Z',
      testEndUtc: '2026-12-01T00:00:00.000Z'
    });
    expect(boundarySplit.stationEpochFold['south-e1']).toBe(boundarySplit.stationEpochFold['north-e1']);
  });
});
