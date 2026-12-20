import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, type ActivationConfirmation } from '@av/contracts';
import { main } from './cli.js';
import { encodeLayerState, type PointSampleRow } from './extract.js';
import type { LedgerSegment } from './ledger.js';
import { joinAsIssuedStationForecast, type MatchupBuildInput, type ObservationRecord } from './matchup.js';
import { compileRightsClearedRoster } from './roster.js';
import { sha256Hex } from './storage.js';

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

  const builds = new Map<string, MatchupBuildInput>([[BUILD_WRF, {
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

  it.each([
    ['gfs', 1_375_920],
    ['icon-eu', 752_112],
    ['wrf-va-1km', 4]
  ] as const)('streams %s from %i rows with the same result as a small join', async (model, rowCount) => {
    const root = await mkdtemp(join(tmpdir(), 'archive-matchup-'));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const generationHash = 'a'.repeat(64);
      const prefix = `runs/production/${model}/${BUILD_WRF}/${generationHash}/`;
      await mkdir(join(root, prefix), { recursive: true });
      const put = async (file: string, data: Buffer) => {
        const key = prefix + file;
        await writeFile(join(root, key), data);
        return { key, sha256: sha256Hex(data), bytes: data.length };
      };
      const descriptors = {
        ...builds.get(BUILD_WRF)!.descriptors, model,
        frames: [{ id: 'f006', validTime: rows[0]!.validTime }, { id: 'f007', validTime: '2026-12-14T13:00:00Z' }]
      };
      const desc = await put('descriptors.json', Buffer.from(JSON.stringify(descriptors)));
      const other = { ...rows[0]!, coordId: 'other', values: {}, states: {} };
      const wrongTime = { ...other, coordId: stationEpoch.coordId, validTime: descriptors.cycle };
      const points = await put('points.json.zst', zstdCompressSync(JSON.stringify([wrongTime, other])));
      const additionalPoints: (typeof points)[] = [];
      const partSize = 16_000;
      const filler = (count: number) => zstdCompressSync(JSON.stringify(Array(count).fill(other)));
      const full = rowCount > partSize ? filler(partSize) : undefined;
      const addPart = async (data: Buffer) => {
        const index = String(additionalPoints.length + 1).padStart(4, '0');
        additionalPoints.push(await put(`points-part-${index}.json.zst`, data));
      };
      for (let left = rowCount - 4; left > 0; left -= partSize) {
        await addPart(full && left >= partSize ? full : filler(left));
      }
      await addPart(zstdCompressSync(JSON.stringify(rows)));
      await addPart(filler(1));
      const rosterDir = join(root, 'rosters/v1/production/coords');
      await mkdir(rosterDir, { recursive: true });
      await writeFile(join(rosterDir, roster.rosterHash + '.json.zst'), zstdCompressSync(JSON.stringify({
        version: 1, rosterHash: roster.rosterHash, coordinateCount: roster.coords.length, coordinates: roster.coords
      })));
      const manifest = await put('manifest.json', Buffer.from(JSON.stringify({
        version: 1, environment: 'production', model, buildId: BUILD_WRF, generationHash,
        sourceManifestSha256: 'b'.repeat(64), sourceCreatedAt: descriptors.cycle, rosterHash: roster.rosterHash, omitUncoveredPoints: true,
        schemaVersion: '1', extractorVersion: '1', rowCount, pointCount: rowCount / 2, frameCount: 2,
        inputIntegrity: 'object-sha256', surfaces: [], files: { points, additionalPoints, descriptors: desc }
      })));
      const input = {
        decisionUtc: '2026-12-14T08:00:00Z', validUtc: '2026-12-14T12:00:00Z', truthCutoffUtc: '2026-12-14T12:15:00Z',
        epoch: 1, stationEpoch, observations, segments: [{ ...segments[0]!, model }], confirmations: [{ ...confirmations[0]!, model }]
      };
      const path = join(root, 'input.json');
      const buildManifestKeys = [
        manifest.key.replace(generationHash, 'b'.repeat(64)), manifest.key,
        manifest.key.replace(BUILD_WRF, 'unrelated'), manifest.key.replace('production', 'staging')
      ];
      const run = async (overrides = {}) => {
        await writeFile(path, JSON.stringify({ ...input, buildManifestKeys, ...overrides }));
        await main(['matchup', '--archive', root, '--input', path]);
        return JSON.parse(log.mock.lastCall![0]);
      };
      const small = new Map([[BUILD_WRF, { descriptors, rows }]]);
      expect(await run()).toEqual(joinAsIssuedStationForecast({ ...input, builds: small }));
      if (rowCount === 4) {
        const missing = { validUtc: descriptors.frames[1]!.validTime, truthCutoffUtc: '2026-12-14T14:00:00Z' };
        expect((await run(missing)).status).toBe('outside-domain');
        expect((await run({ ...missing, stationEpoch: { ...stationEpoch, coordId: 'new' } })).status).toBe('forecast-unarchived');
        const minLeadMs = 16_080_001;
        expect(await run({ minLeadMs })).toEqual(joinAsIssuedStationForecast({ ...input, minLeadMs, builds: small }));
        const tail = additionalPoints.at(-1)!;
        await writeFile(join(root, tail.key), Buffer.alloc(tail.bytes));
        await expect(run()).rejects.toThrow('Points missing or corrupt');
        expect((await run({ confirmations: [] })).status).toBe('forecast-unconfirmed');
      }
    } finally {
      log.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('joins confirmed forecast with observation vintage cutoff, forcingCycle, and compatible gust window', () => {
    // At truthCutoff 12:15Z, only revision 1 is visible
    const earlyTruth = joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T08:00:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T12:15:00.000Z', epoch: 1, stationEpoch, observations, segments, confirmations, builds
    });
    expect(earlyTruth.status).toBe('matched');
    expect(earlyTruth.mode).toBe('evaluation');
    expect(earlyTruth.effectiveLeadMs).toBe(Date.parse('2026-12-14T12:00:00.000Z') - Date.parse('2026-12-14T07:32:00.000Z'));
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

  it('breaks equal-revision ties by receipt time, then deterministically inside a receipt', () => {
    const early = observations[0]!, update = { ...early, receivedAt: '2026-12-14T12:02:00Z', gustMps: 9 };
    const tie = { ...update, gustMps: 8 };
    for (const records of [[early, update, tie], [tie, update, early]]) {
      const result = joinAsIssuedStationForecast({
        decisionUtc: '2026-12-14T08:00:00Z', validUtc: '2026-12-14T12:00:00Z', truthCutoffUtc: update.receivedAt,
        epoch: 1, stationEpoch, observations: records, segments, confirmations, builds
      });
      expect(result.observation?.gustMps).toBe(9);
    }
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

  it('gates late-arriving corrected builds, future decisions, rollbacks, and min-lead boundaries in evaluation mode while allowing retrospective opt-in', () => {
    const BUILD_WRF_B = '20261214T080000Z-22222222-2222-2222-2222-222222222222';
    const BUILD_WRF_CORRECTED = '20261214T120000Z-33333333-3333-3333-3333-333333333333';
    const correctedRows: PointSampleRow[] = [{
      ...rows[0]!,
      values: { ...rows[0]!.values, 'wind-gust-10m': 8.9 }
    }];
    const multiBuilds = new Map([
      ...builds.entries(),
      [BUILD_WRF_B, {
        descriptors: { ...builds.get(BUILD_WRF)!.descriptors, buildId: BUILD_WRF_B, cycle: '2026-12-14T08:00:00.000Z' },
        rows
      }],
      [BUILD_WRF_CORRECTED, {
        descriptors: { ...builds.get(BUILD_WRF)!.descriptors, buildId: BUILD_WRF_CORRECTED, cycle: '2026-12-14T12:00:00.000Z' },
        rows: correctedRows
      }]
    ]);

    // 1. Late-arriving corrected build: valid 12:00Z, corrected build confirmed 13:32Z, decision 14:00Z
    const correctedSegments: LedgerSegment[] = [{
      version: 1, environment: 'production', model: 'wrf-va-1km', epoch: 1, firstSeq: 1, lastSeq: 2,
      entries: [
        { seq: 1, kind: 'publish', buildId: BUILD_WRF, cycle: '2026-12-14T06:00:00.000Z', intentAt: '2026-12-14T07:30:00.000Z' },
        { seq: 2, kind: 'publish', buildId: BUILD_WRF_CORRECTED, cycle: '2026-12-14T12:00:00.000Z', intentAt: '2026-12-14T13:30:00.000Z', previousBuildId: BUILD_WRF }
      ]
    }];
    const correctedConfirmations: ActivationConfirmation[] = [
      confirmations[0]!,
      {
        version: 1, environment: 'production', model: 'wrf-va-1km', epoch: 1, seq: 2, buildId: BUILD_WRF_CORRECTED,
        cycle: '2026-12-14T12:00:00.000Z', kind: 'publish', intentAt: '2026-12-14T13:30:00.000Z',
        confirmedAt: '2026-12-14T13:32:00.000Z', preSeq: 2, postSeq: 2, status: 'verified'
      }
    ];

    const lateEval = joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T14:00:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T15:00:00.000Z', epoch: 1, stationEpoch, observations,
      segments: correctedSegments, confirmations: correctedConfirmations, builds: multiBuilds
    });
    expect(lateEval.mode).toBe('evaluation');
    expect(lateEval.status).toBe('decision-after-valid');
    expect(lateEval.buildId).toBeNull();
    expect(lateEval.confirmedAt).toBeNull();
    expect(lateEval.effectiveLeadMs).toBeNull();
    expect(lateEval.forecast).toBeNull();
    expect(lateEval.observation?.revision).toBe(2);
    expect(lateEval.gustComparable).toBe(false);
    expect(lateEval.gustExclusionReason).toBe('decision-after-valid');

    const lateRetro = joinAsIssuedStationForecast({
      mode: 'retrospective',
      decisionUtc: '2026-12-14T14:00:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T15:00:00.000Z', epoch: 1, stationEpoch, observations,
      segments: correctedSegments, confirmations: correctedConfirmations, builds: multiBuilds
    });
    expect(lateRetro.mode).toBe('retrospective');
    expect(lateRetro.status).toBe('matched');
    expect(lateRetro.buildId).toBe(BUILD_WRF_CORRECTED);
    expect(lateRetro.confirmedAt).toBe('2026-12-14T13:32:00.000Z');
    expect(lateRetro.effectiveLeadMs).toBe(-92 * 60_000);
    expect(lateRetro.forecast?.windGust10m).toBe(8.9);
    expect(lateRetro.observation?.revision).toBe(2);
    expect(lateRetro.gustComparable).toBe(true);

    // 2. Future decision rejects even when the resolved build was confirmed before validUtc
    const futureDecision = joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T12:00:00.001Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T14:00:00.000Z', epoch: 1, stationEpoch, observations,
      segments, confirmations, builds
    });
    expect(futureDecision.status).toBe('decision-after-valid');
    expect(futureDecision.forecast).toBeNull();
    expect(futureDecision.effectiveLeadMs).toBeNull();
    expect(futureDecision.observation?.revision).toBe(2);

    const exactDecisionBoundary = joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T12:00:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T14:00:00.000Z', epoch: 1, stationEpoch, observations,
      segments, confirmations, builds
    });
    expect(exactDecisionBoundary.status).toBe('matched');
    expect(exactDecisionBoundary.effectiveLeadMs).toBe(16_080_000);

    // 3. Rollback uses the rollback sequence's own confirmation timestamp for lead gating
    const rollbackSegments: LedgerSegment[] = [{
      version: 1, environment: 'production', model: 'wrf-va-1km', epoch: 1, firstSeq: 1, lastSeq: 3,
      entries: [
        { seq: 1, kind: 'publish', buildId: BUILD_WRF, cycle: '2026-12-14T06:00:00.000Z', intentAt: '2026-12-14T07:30:00.000Z' },
        { seq: 2, kind: 'publish', buildId: BUILD_WRF_B, cycle: '2026-12-14T08:00:00.000Z', intentAt: '2026-12-14T09:00:00.000Z', previousBuildId: BUILD_WRF },
        { seq: 3, kind: 'rollback', buildId: BUILD_WRF, cycle: '2026-12-14T06:00:00.000Z', intentAt: '2026-12-14T11:00:00.000Z', previousBuildId: BUILD_WRF_B }
      ]
    }];
    const rollbackConfirmations: ActivationConfirmation[] = [
      confirmations[0]!,
      {
        version: 1, environment: 'production', model: 'wrf-va-1km', epoch: 1, seq: 2, buildId: BUILD_WRF_B,
        cycle: '2026-12-14T08:00:00.000Z', kind: 'publish', intentAt: '2026-12-14T09:00:00.000Z',
        confirmedAt: '2026-12-14T09:02:00.000Z', preSeq: 2, postSeq: 2, status: 'verified'
      },
      {
        version: 1, environment: 'production', model: 'wrf-va-1km', epoch: 1, seq: 3, buildId: BUILD_WRF,
        cycle: '2026-12-14T06:00:00.000Z', kind: 'rollback', intentAt: '2026-12-14T11:00:00.000Z',
        confirmedAt: '2026-12-14T11:02:00.000Z', preSeq: 3, postSeq: 3, status: 'verified'
      }
    ];

    const rollbackBeforeConfirm = joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T11:01:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T14:00:00.000Z', epoch: 1, stationEpoch, observations,
      segments: rollbackSegments, confirmations: rollbackConfirmations, builds: multiBuilds
    });
    expect(rollbackBeforeConfirm.status).toBe('forecast-unconfirmed');
    expect(rollbackBeforeConfirm.buildId).toBe(BUILD_WRF);
    expect(rollbackBeforeConfirm.confirmedAt).toBeNull();
    expect(rollbackBeforeConfirm.effectiveLeadMs).toBeNull();
    expect(rollbackBeforeConfirm.forecast).toBeNull();
    expect(rollbackBeforeConfirm.observation?.revision).toBe(2);

    const rollbackInsufficientLead = joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T11:05:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T14:00:00.000Z', epoch: 1, stationEpoch, observations,
      segments: rollbackSegments, confirmations: rollbackConfirmations, builds: multiBuilds,
      minLeadMs: 60 * 60_000
    });
    expect(rollbackInsufficientLead.status).toBe('forecast-insufficient-lead');
    expect(rollbackInsufficientLead.buildId).toBe(BUILD_WRF);
    expect(rollbackInsufficientLead.confirmedAt).toBe('2026-12-14T11:02:00.000Z');
    expect(rollbackInsufficientLead.effectiveLeadMs).toBe(58 * 60_000);
    expect(rollbackInsufficientLead.forecast).toBeNull();
    expect(rollbackInsufficientLead.observation?.revision).toBe(2);

    const rollbackMatched = joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T11:05:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T14:00:00.000Z', epoch: 1, stationEpoch, observations,
      segments: rollbackSegments, confirmations: rollbackConfirmations, builds: multiBuilds,
      minLeadMs: 30 * 60_000
    });
    expect(rollbackMatched.status).toBe('matched');
    expect(rollbackMatched.buildId).toBe(BUILD_WRF);
    expect(rollbackMatched.confirmedAt).toBe('2026-12-14T11:02:00.000Z');
    expect(rollbackMatched.effectiveLeadMs).toBe(58 * 60_000);

    // 4. Min-lead exact boundary vs 1 ms below boundary
    const exactMinLead = joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T08:00:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T14:00:00.000Z', epoch: 1, stationEpoch, observations,
      segments, confirmations, builds, minLeadMs: 16_080_000
    });
    expect(exactMinLead.status).toBe('matched');
    expect(exactMinLead.effectiveLeadMs).toBe(16_080_000);

    const belowMinLead = joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T08:00:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T14:00:00.000Z', epoch: 1, stationEpoch, observations,
      segments, confirmations, builds, minLeadMs: 16_080_001
    });
    expect(belowMinLead.status).toBe('forecast-insufficient-lead');
    expect(belowMinLead.buildId).toBe(BUILD_WRF);
    expect(belowMinLead.cycle).toBe('2026-12-14T06:00:00.000Z');
    expect(belowMinLead.forcingCycle).toBe('2026-12-14T00:00:00.000Z');
    expect(belowMinLead.confirmedAt).toBe('2026-12-14T07:32:00.000Z');
    expect(belowMinLead.effectiveLeadMs).toBe(16_080_000);
    expect(belowMinLead.forecast).toBeNull();
    expect(belowMinLead.observation?.revision).toBe(2);
    expect(belowMinLead.gustComparable).toBe(false);
    expect(belowMinLead.gustExclusionReason).toBe('forecast-insufficient-lead');

    const retroIgnoresMinLead = joinAsIssuedStationForecast({
      mode: 'retrospective',
      decisionUtc: '2026-12-14T08:00:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T14:00:00.000Z', epoch: 1, stationEpoch, observations,
      segments, confirmations, builds, minLeadMs: 16_080_001
    });
    expect(retroIgnoresMinLead.status).toBe('matched');
    expect(retroIgnoresMinLead.effectiveLeadMs).toBe(16_080_000);

    // 5. Invalid minLeadMs / decisionUtc reject cleanly
    expect(() => joinAsIssuedStationForecast({
      decisionUtc: '2026-12-14T08:00:00.000Z', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T14:00:00.000Z', epoch: 1, stationEpoch, observations,
      segments, confirmations, builds, minLeadMs: -1
    })).toThrow('Invalid minLeadMs');
    expect(() => joinAsIssuedStationForecast({
      decisionUtc: 'not-a-timestamp', validUtc: '2026-12-14T12:00:00.000Z',
      truthCutoffUtc: '2026-12-14T14:00:00.000Z', epoch: 1, stationEpoch, observations,
      segments, confirmations, builds
    })).toThrow('Invalid decisionUtc');
  });
});
