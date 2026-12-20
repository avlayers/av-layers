import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeBoundedJson, MAX_POINTER_BYTES, type StoredModelPointer } from '@av/contracts';
import { main } from './cli.js';
import type { RunArchiveCycleSummary } from './cycle.js';

async function writeLocalObject(rootDir: string, key: string, bytes: Uint8Array): Promise<void> {
  const fullPath = join(rootDir, key);
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, bytes);
}

describe('archive CLI run-cycle summary and permanently_lost gating', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('writes output/archive/summary.json with backlog counts, appends GITHUB_STEP_SUMMARY, and exits non-zero when a build enters permanently_lost', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'av-archive-cli-'));
    tempDirs.push(workDir);
    const liveDir = join(workDir, 'live');
    const archiveDir = join(workDir, 'archive');
    const summaryPath = join(workDir, 'output/archive/summary.json');
    const stepSummaryPath = join(workDir, 'step-summary.md');

    const nowMs = Date.now();
    const soonExpiresAt = new Date(nowMs + 2 * 3_600_000).toISOString();
    const laterExpiresAt = new Date(nowMs + 36 * 3_600_000).toISOString();
    const cycleA = new Date(nowMs - 6 * 3_600_000).toISOString();
    const cycleB = new Date(nowMs - 2 * 3_600_000).toISOString();
    const buildA = '20261214T060000Z-11111111-1111-4111-8111-111111111111';
    const buildB = '20261214T120000Z-22222222-2222-4222-8222-222222222222';

    // Seed two recoverable builds (buildA expiringSoon, buildB not expiring soon).
    await writeLocalObject(liveDir, `builds/gfs/${buildA}/manifest.json`, Buffer.from('{}'));
    await writeLocalObject(liveDir, `builds/gfs/${buildB}/manifest.json`, Buffer.from('{}'));
    const pointer1: StoredModelPointer = {
      version: 1,
      model: 'gfs',
      latestBuildId: buildB,
      retained: [
        { buildId: buildB, manifestKey: `builds/gfs/${buildB}/manifest.json`, cycle: cycleB, expiresAt: laterExpiresAt },
        { buildId: buildA, manifestKey: `builds/gfs/${buildA}/manifest.json`, cycle: cycleA, expiresAt: soonExpiresAt }
      ],
      epoch: 1,
      nextSeq: 3,
      activations: [
        { seq: 2, buildId: buildB, cycle: cycleB, kind: 'publish', intentAt: cycleB },
        { seq: 1, buildId: buildA, cycle: cycleA, kind: 'publish', intentAt: cycleA }
      ]
    };
    await writeLocalObject(liveDir, 'catalog/gfs/latest.json', encodeBoundedJson(pointer1, MAX_POINTER_BYTES));

    const prevExitCode = process.exitCode;
    const prevStepSummary = process.env.GITHUB_STEP_SUMMARY;
    vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      process.env.GITHUB_STEP_SUMMARY = stepSummaryPath;
      process.exitCode = undefined;

      // Run 1: extract-points=false leaves both builds recoverable (1 expiringSoon), exitCode stays unset (0).
      await main([
        'run-cycle',
        '--live', liveDir,
        '--archive', archiveDir,
        '--env', 'production',
        '--models', 'gfs',
        '--include-launches', 'false',
        '--extract-points', 'false',
        '--summary-path', summaryPath
      ]);
      expect(process.exitCode).toBeUndefined();

      const summary1 = JSON.parse(await readFile(summaryPath, 'utf8')) as RunArchiveCycleSummary;
      expect(summary1.recoverableBuilds).toBe(2);
      expect(summary1.deferredBuilds).toBe(0);
      expect(summary1.expiringSoonBuilds).toBe(1);
      expect(summary1.permanentlyLostBuilds).toBe(0);
      expect(summary1.newlyPermanentlyLostBuilds).toBe(0);
      expect(summary1.models['gfs']).toMatchObject({
        segmentsWritten: 2,
        recoverableBuilds: 2,
        expiringSoonBuilds: 1,
        deferredBuilds: 0,
        permanentlyLostBuilds: 0
      });

      const stepSummary1 = await readFile(stepSummaryPath, 'utf8');
      expect(stepSummary1).toContain('## Forecast archive (`production`)');
      expect(stepSummary1).toContain('Recoverable: 2 (expiring soon: 1)');
      expect(stepSummary1).toContain('Deferred: 0');
      expect(stepSummary1).toContain('Permanently lost: 0 (newly lost: 0)');
      expect(stepSummary1).toContain('| gfs | 2 | 0 | 0 | 0 | 0 | 0 | 2 | 1 | 0 | 0 |');

      // Run 2: buildA expires from live storage before being archived -> newly enters permanently_lost -> exits non-zero!
      await rm(join(liveDir, `builds/gfs/${buildA}/manifest.json`));
      process.exitCode = undefined;

      await main([
        'run-cycle',
        '--live', liveDir,
        '--archive', archiveDir,
        '--env', 'production',
        '--models', 'gfs',
        '--include-launches', 'false',
        '--extract-points', 'false',
        '--summary-path', summaryPath
      ]);
      expect(process.exitCode).toBe(1);

      const summary2 = JSON.parse(await readFile(summaryPath, 'utf8')) as RunArchiveCycleSummary;
      expect(summary2.recoverableBuilds).toBe(1);
      expect(summary2.expiringSoonBuilds).toBe(0);
      expect(summary2.permanentlyLostBuilds).toBe(1);
      expect(summary2.newlyPermanentlyLostBuilds).toBe(1);
      expect(summary2.failures).toEqual([`permanently_lost(gfs/${buildA})`]);

      const stepSummary2 = await readFile(stepSummaryPath, 'utf8');
      expect(stepSummary2).toContain('Permanently lost: 1 (newly lost: 1)');
      expect(stepSummary2).toContain(`permanently_lost(gfs/${buildA})`);

      // Run 3: no new losses -> permanentlyLostBuilds still 1, newlyPermanentlyLostBuilds 0, exitCode stays unset (0).
      process.exitCode = undefined;
      await main([
        'run-cycle',
        '--live', liveDir,
        '--archive', archiveDir,
        '--env', 'production',
        '--models', 'gfs',
        '--include-launches', 'false',
        '--extract-points', 'false',
        '--summary-path', summaryPath
      ]);
      expect(process.exitCode).toBeUndefined();

      const summary3 = JSON.parse(await readFile(summaryPath, 'utf8')) as RunArchiveCycleSummary;
      expect(summary3.permanentlyLostBuilds).toBe(1);
      expect(summary3.newlyPermanentlyLostBuilds).toBe(0);
      expect(summary3.failures).toEqual([]);
    } finally {
      process.exitCode = prevExitCode;
      if (prevStepSummary === undefined) {
        delete process.env.GITHUB_STEP_SUMMARY;
      } else {
        process.env.GITHUB_STEP_SUMMARY = prevStepSummary;
      }
    }
  });

  it('runs upload-station-roster, archive-station-obs, read-station-obs, and gust-study subcommands', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'av-archive-cli-obs-'));
    tempDirs.push(workDir);
    const archiveDir = join(workDir, 'archive');
    const rosterInputPath = join(workDir, 'stations.json');
    const obsInputPath = join(workDir, 'obs.json');
    const studyInputPath = join(workDir, 'matchups.json');
    const studyOutPath = join(workDir, 'report.json');

    await writeFile(rosterInputPath, JSON.stringify([
      {
        sourceNetwork: 'awc',
        stationId: 'KDEN',
        epochId: 'ep1',
        lat: 39.8561,
        lon: -104.6737,
        elevationM: 1655,
        sensorHeightM: 10,
        gustWindowSeconds: 600,
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        effectiveTo: null,
        isPrivate: false,
        license: { allowRetention: true, allowEvaluation: true, allowMlTraining: true, allowRedistribution: true }
      },
      {
        sourceNetwork: 'synoptic',
        stationId: 'SYN1',
        epochId: 'ep1',
        lat: 39.9,
        lon: -105.0,
        elevationM: 1700,
        sensorHeightM: 10,
        gustWindowSeconds: 600,
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        effectiveTo: null,
        isPrivate: false,
        license: { allowRetention: true, allowEvaluation: true, allowMlTraining: true, allowRedistribution: true }
      }
    ]));

    await writeFile(obsInputPath, JSON.stringify([
      {
        sourceNetwork: 'awc',
        icaoId: 'KDEN',
        obsTime: '2026-12-15T18:00:00.000Z',
        wspd: 10,
        wdir: 270,
        wgst: 18,
        temp: 10,
        dewp: -2
      }
    ]));

    await writeFile(studyInputPath, JSON.stringify([
      {
        stationId: 'KDEN',
        validUtc: '2026-12-01T18:00:00.000Z',
        observedGustMps: 9.0,
        forecastWind10mMps: 5.0,
        forecastGustMps: 5.0 + 7.71 * 0.8,
        uStarMps: 0.8,
        elevationM: 1655
      },
      {
        stationId: 'KDEN',
        validUtc: '2026-12-25T18:00:00.000Z',
        observedGustMps: 9.0,
        forecastWind10mMps: 5.0,
        forecastGustMps: 5.0 + 7.71 * 0.8,
        uStarMps: 0.8,
        elevationM: 1655
      }
    ]));

    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: unknown) => { logs.push(String(msg)); });

    await main(['upload-station-roster', '--archive', archiveDir, '--env', 'production', '--input', rosterInputPath]);
    const uploadSummary = JSON.parse(logs.at(-1)!) as { key: string; revision: number; acceptedCount: number; rejectedByNetwork: number };
    expect(uploadSummary.key).toMatch(/^rosters\/v1\/production\/stations\/[a-f0-9]{64}\.json$/);
    expect(uploadSummary.revision).toBe(1);
    expect(uploadSummary.acceptedCount).toBe(1);
    expect(uploadSummary.rejectedByNetwork).toBe(1);

    await main(['archive-station-obs', '--archive', archiveDir, '--env', 'production', '--input', obsInputPath, '--now', '2026-12-15T18:05:00.000Z']);
    const obsSummary = JSON.parse(logs.at(-1)!) as { archivedCount: number; partitions: { dateUtc: string }[] };
    expect(obsSummary.archivedCount).toBe(1);
    expect(obsSummary.partitions[0]!.dateUtc).toBe('2026-12-15');

    await main(['read-station-obs', '--archive', archiveDir, '--env', 'production', '--dates', '2026-12-15']);
    const readRecords = JSON.parse(logs.at(-1)!) as { stationId: string; epochId: string }[];
    expect(readRecords).toHaveLength(1);
    expect(readRecords[0]).toMatchObject({ stationId: 'KDEN', epochId: 'ep1' });

    await main(['read-station-obs', '--archive', archiveDir, '--env', 'production', '--dates', '2026-12-15',
      '--truth-cutoff', '2026-12-15T18:04:00Z']);
    expect(JSON.parse(logs.at(-1)!)).toEqual([]);

    await main(['gust-study', '--input', studyInputPath, '--candidates', '5.0,6.0,7.71', '--out', studyOutPath]);
    const report = JSON.parse(await readFile(studyOutPath, 'utf8')) as { recommendedCoeff: number; holdoutCount: number };
    expect(report.recommendedCoeff).toBe(5.0);
    expect(report.holdoutCount).toBe(1);
  });
});
