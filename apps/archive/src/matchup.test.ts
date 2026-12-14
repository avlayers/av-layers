import { describe, expect, it } from 'vitest';
import { STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, type ActivationConfirmation } from '@av/contracts';
import { encodeLayerState, type PointSampleRow } from './extract.js';
import type { LedgerSegment } from './ledger.js';
import { joinAsIssuedStationForecast, type ObservationRecord } from './matchup.js';
import { compileRightsClearedRoster } from './roster.js';

const BUILD_WRF = '20261214T060000Z-11111111-1111-1111-1111-111111111111';

describe('as-issued station-epoch verification matchup', () => {
  const roster = compileRightsClearedRoster([{
    sourceNetwork: 'noaa_awc', stationId: 'KCHO', epochId: 'ep1', lat: 38.1386, lon: -78.4529,
    elevationM: 195, sensorHeightM: 10, gustWindowSeconds: 600,
    effectiveFrom: '2026-01-01T00:00:00.000Z', effectiveTo: '2027-01-01T00:00:00.000Z',
    isPrivate: false, license: { allowRetention: true, allowEvaluation: true, allowMlTraining: true, allowRedistribution: true }
  }]);
  const stationEpoch = roster.sources.noaa_awc![0]!;

  const segments: LedgerSegment[] = [{
    version: 1, environment: 'production', model: 'wrf-va-1km', epoch: 1, firstSeq: 1, lastSeq: 1,
    entries: [{ seq: 1, kind: 'publish', buildId: BUILD_WRF, cycle: '2026-12-14T06:00:00.000Z', intentAt: '2026-12-14T07:30:00.000Z' }]
  }];
  const confirmations: ActivationConfirmation[] = [{
    version: 1, environment: 'production', model: 'wrf-va-1km', epoch: 1, seq: 1, buildId: BUILD_WRF,
    cycle: '2026-12-14T06:00:00.000Z', kind: 'publish', intentAt: '2026-12-14T07:30:00.000Z',
    confirmedAt: '2026-12-14T07:32:00.000Z', preSeq: 1, postSeq: 1, status: 'verified'
  }];

  const rows: PointSampleRow[] = [{
    coordId: stationEpoch.coordId, frameIndex: 0, frameId: 'f006', validTime: '2026-12-14T12:00:00.000Z',
    donorCellIndex: 42,
    values: { 'wind-10m-u': 4.2, 'wind-10m-v': -1.5, 'wind-gust-10m': 9.8, 'sfc-temp-c': 14.1, 'sfc-dewpoint-c': 5.0 },
    states: {
      'wind-10m-u': encodeLayerState(STATUS_VALID, true, true),
      'wind-10m-v': encodeLayerState(STATUS_VALID, true, true),
      'wind-gust-10m': encodeLayerState(STATUS_VALID, true, true),
      'sfc-temp-c': encodeLayerState(STATUS_VALID, true, true),
      'sfc-dewpoint-c': encodeLayerState(STATUS_VALID, true, true)
    }
  }];

  const builds = new Map([[BUILD_WRF, {
    descriptors: {
      model: 'wrf-va-1km', buildId: BUILD_WRF, cycle: '2026-12-14T06:00:00.000Z', forcingCycle: '2026-12-14T00:00:00.000Z',
      descriptors: { layers: { 'wind-gust-10m': { timeSupport: 'valid-time', definition: 'WRF instantaneous turbulent gust' } } }
    },
    rows
  }]]);

  const observations: ObservationRecord[] = [
    {
      stationId: 'KCHO', epochId: 'ep1', observedAt: '2026-12-14T11:55:00.000Z', windowSeconds: 120,
      receivedAt: '2026-12-14T11:58:00.000Z', revision: 1, qcPassed: true,
      windUMps: 3.5, windVMps: -1.0, gustMps: 8.2, gustWindowSeconds: 600, tempC: 13.8, dewpointC: 4.9
    },
    {
      // Later authoritative correction arriving at 13:00Z
      stationId: 'KCHO', epochId: 'ep1', observedAt: '2026-12-14T11:55:00.000Z', windowSeconds: 120,
      receivedAt: '2026-12-14T13:00:00.000Z', revision: 2, qcPassed: true,
      windUMps: 3.9, windVMps: -1.2, gustMps: 8.9, gustWindowSeconds: 600, tempC: 14.0, dewpointC: 5.0
    }
  ];

  it('joins confirmed forecast with observation vintage cutoff, forcingCycle, and compatible gust window', () => {
    // At truthCutoff 12:15Z, only revision 1 is visible
    const earlyTruth = joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T08:00:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T12:15:00.000Z', epoch: 1, stationEpoch, observations, segments, confirmations, builds
    });
    expect(earlyTruth.status).toBe('matched');
    expect(earlyTruth.forcingCycle).toBe('2026-12-14T00:00:00.000Z');
    expect(earlyTruth.observation?.revision).toBe(1);
    expect(earlyTruth.gustComparable).toBe(true);

    // At truthCutoff 14:00Z, revision 2 replaces revision 1
    const finalTruth = joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T08:00:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T14:00:00.000Z', epoch: 1, stationEpoch, observations, segments, confirmations, builds
    });
    expect(finalTruth.observation?.revision).toBe(2);
    expect(finalTruth.observation?.gustMps).toBe(8.9);
  });

  it('handles silent sensors, unconfirmed future runs, missing leads, and incompatible gust windows explicitly', () => {
    // Silent sensor still preserves the forecast row
    const silent = joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T08:00:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T14:00:00.000Z', epoch: 1, stationEpoch, observations: [], segments, confirmations, builds
    });
    expect(silent.status).toBe('sensor-silent');
    expect(silent.forecast?.windGust10m).toBe(9.8);
    expect(silent.observation).toBeNull();

    // Decision before confirmedAt (07:31Z < 07:32Z) refuses future build
    const beforeConfirm = joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T07:31:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T14:00:00.000Z', epoch: 1, stationEpoch, observations, segments, confirmations, builds
    });
    expect(beforeConfirm.status).toBe('forecast-unconfirmed');
    expect(beforeConfirm.forecast).toBeNull();

    // Missing forecast lead surfaces explicit gap while preserving observation
    const missingLead = joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T08:00:00.000Z', validUtc: '2026-12-14T15:00:00.000Z',
      truthCutoffUtc: '2026-12-14T16:00:00.000Z', epoch: 1, stationEpoch, observations, segments, confirmations, builds
    });
    expect(missingLead.status).toBe('forecast-missing-lead');

    // Incompatible gust window (instantaneous WRF gust vs 1-hour station interval-max gust) flags gustComparable=false
    const hourlyGustObs: ObservationRecord[] = [{ ...observations[0]!, gustWindowSeconds: 3600 }];
    const incompatible = joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T08:00:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T14:00:00.000Z', epoch: 1, stationEpoch, observations: hourlyGustObs, segments, confirmations, builds
    });
    expect(incompatible.status).toBe('matched');
    expect(incompatible.gustComparable).toBe(false);
    expect(incompatible.gustExclusionReason).toBe('incompatible-gust-window');

    // Retraction formatted without milliseconds (.000Z vs Z) still supersedes revision 1
    const retractedObs: ObservationRecord[] = [
      observations[0]!,
      { ...observations[0]!, observedAt: '2026-12-14T11:55:00Z', revision: 2, retracted: true, receivedAt: '2026-12-14T12:05:00.000Z' }
    ];
    const retracted = joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T08:00:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T14:00:00.000Z', epoch: 1, stationEpoch, observations: retractedObs, segments, confirmations, builds
    });
    expect(retracted.status).toBe('sensor-silent');

    // Evaluation-disallowed station returns license-disallowed
    const noEvalEpoch = { ...stationEpoch, license: { ...stationEpoch.license, allowEvaluation: false } };
    expect(joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T08:00:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T14:00:00.000Z', epoch: 1, stationEpoch: noEvalEpoch, observations, segments, confirmations, builds
    }).status).toBe('license-disallowed');

    // truthCutoffUtc < validUtc rejects
    expect(() => joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T08:00:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T11:00:00.000Z', epoch: 1, stationEpoch, observations, segments, confirmations, builds
    })).toThrow('truthCutoffUtc must be >= validUtc');

    // Outlook frame past mapFrameCount (fine lift STATUS_UNAVAILABLE, native verification layers STATUS_OUTSIDE) classifies as outside-domain
    const outlookOutsideBuilds = new Map([[BUILD_WRF, {
      descriptors: {
        ...builds.get(BUILD_WRF)!.descriptors,
        frames: [{ id: 'f075', validTime: '2026-12-14T12:00:00.000Z' }]
      },
      rows: [{
        coordId: stationEpoch.coordId,
        frameIndex: 0,
        frameId: 'f075',
        validTime: '2026-12-14T12:00:00.000Z',
        donorCellIndex: null,
        values: { 'usable-lift-agl': null, 'wind-10m-u': null, 'wind-10m-v': null, 'wind-gust-10m': null, 'sfc-temp-c': null, 'sfc-dewpoint-c': null },
        states: {
          'usable-lift-agl': encodeLayerState(STATUS_UNAVAILABLE, false, false),
          'wind-10m-u': encodeLayerState(STATUS_OUTSIDE, false, false),
          'wind-10m-v': encodeLayerState(STATUS_OUTSIDE, false, false),
          'wind-gust-10m': encodeLayerState(STATUS_OUTSIDE, false, false),
          'sfc-temp-c': encodeLayerState(STATUS_OUTSIDE, false, false),
          'sfc-dewpoint-c': encodeLayerState(STATUS_OUTSIDE, false, false)
        }
      }]
    }]]);
    expect(joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T08:00:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T14:00:00.000Z', epoch: 1, stationEpoch, observations, segments, confirmations, builds: outlookOutsideBuilds
    }).status).toBe('outside-domain');

    // Missing row with omitUncoveredPoints distinguishes in-roster outside-domain from newly-added unarchived station
    const omittedRosterBuilds = new Map([[BUILD_WRF, {
      descriptors: {
        ...builds.get(BUILD_WRF)!.descriptors,
        frames: [{ id: 'f006', validTime: '2026-12-14T12:00:00.000Z' }]
      },
      rows: [],
      omitUncoveredPoints: true,
      rosterCoordIds: new Set([stationEpoch.coordId])
    }]]);
    expect(joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T08:00:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T14:00:00.000Z', epoch: 1, stationEpoch, observations, segments, confirmations, builds: omittedRosterBuilds
    }).status).toBe('outside-domain');

    const unarchivedStationBuilds = new Map([[BUILD_WRF, {
      descriptors: {
        ...builds.get(BUILD_WRF)!.descriptors,
        frames: [{ id: 'f006', validTime: '2026-12-14T12:00:00.000Z' }]
      },
      rows: [],
      omitUncoveredPoints: true,
      rosterCoordIds: new Set(['other-coord'])
    }]]);
    expect(joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T08:00:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T14:00:00.000Z', epoch: 1, stationEpoch, observations, segments, confirmations, builds: unarchivedStationBuilds
    }).status).toBe('forecast-unarchived');

    // Fail-closed: omitUncoveredPoints without rosterCoordIds must NEVER assume outside-domain
    const missingRosterSetBuilds = new Map([[BUILD_WRF, {
      descriptors: {
        ...builds.get(BUILD_WRF)!.descriptors,
        frames: [{ id: 'f006', validTime: '2026-12-14T12:00:00.000Z' }]
      },
      rows: [],
      omitUncoveredPoints: true
    }]]);
    expect(joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T08:00:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T14:00:00.000Z', epoch: 1, stationEpoch, observations, segments, confirmations, builds: missingRosterSetBuilds
    }).status).toBe('forecast-unarchived');
  });
});
