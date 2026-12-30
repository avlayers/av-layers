import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeBoundedJson, MAX_POINTER_BYTES, type StoredModelPointer } from '@av/contracts';
import type { RunArchiveCycleSummary } from './cycle.js';
import { sha256Hex } from './storage.js';

const spies = vi.hoisted(() => ({
  readFile: vi.fn(),
  open: vi.fn(),
  createR2ArchiveStore: vi.fn(),
  createR2ReadOnlyStore: vi.fn(),
  extractBuildProfiles: vi.fn(),
  restoreGridSample: vi.fn(),
  runArchiveCycle: vi.fn(),
  originals: {} as {
    readFile?: typeof import('node:fs/promises').readFile;
    open?: typeof import('node:fs/promises').open;
    createR2ArchiveStore?: typeof import('./r2-store.js').createR2ArchiveStore;
    createR2ReadOnlyStore?: typeof import('./r2-store.js').createR2ReadOnlyStore;
    extractBuildProfiles?: typeof import('./profiles.js').extractBuildProfiles;
    restoreGridSample?: typeof import('./grids.js').restoreGridSample;
    runArchiveCycle?: typeof import('./cycle.js').runArchiveCycle;
  }
}));

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  spies.originals.readFile = actual.readFile;
  spies.originals.open = actual.open;
  spies.readFile.mockImplementation(actual.readFile);
  spies.open.mockImplementation(actual.open);
  return { ...actual, readFile: spies.readFile, open: spies.open };
});

vi.mock('./r2-store.js', async importOriginal => {
  const actual = await importOriginal<typeof import('./r2-store.js')>();
  spies.originals.createR2ArchiveStore = actual.createR2ArchiveStore;
  spies.originals.createR2ReadOnlyStore = actual.createR2ReadOnlyStore;
  spies.createR2ArchiveStore.mockImplementation(actual.createR2ArchiveStore);
  spies.createR2ReadOnlyStore.mockImplementation(actual.createR2ReadOnlyStore);
  return {
    ...actual,
    createR2ArchiveStore: spies.createR2ArchiveStore,
    createR2ReadOnlyStore: spies.createR2ReadOnlyStore
  };
});

vi.mock('./profiles.js', async importOriginal => {
  const actual = await importOriginal<typeof import('./profiles.js')>();
  spies.originals.extractBuildProfiles = actual.extractBuildProfiles;
  spies.extractBuildProfiles.mockImplementation(actual.extractBuildProfiles);
  return { ...actual, extractBuildProfiles: spies.extractBuildProfiles };
});

vi.mock('./grids.js', async importOriginal => {
  const actual = await importOriginal<typeof import('./grids.js')>();
  spies.originals.restoreGridSample = actual.restoreGridSample;
  spies.restoreGridSample.mockImplementation(actual.restoreGridSample);
  return { ...actual, restoreGridSample: spies.restoreGridSample };
});

vi.mock('./cycle.js', async importOriginal => {
  const actual = await importOriginal<typeof import('./cycle.js')>();
  spies.originals.runArchiveCycle = actual.runArchiveCycle;
  spies.runArchiveCycle.mockImplementation(actual.runArchiveCycle);
  return { ...actual, runArchiveCycle: spies.runArchiveCycle };
});

import { createLocalDirStore, main } from './cli.js';

function resetSpies(): void {
  spies.readFile.mockReset().mockImplementation(spies.originals.readFile!);
  spies.open.mockReset().mockImplementation(spies.originals.open!);
  spies.createR2ArchiveStore.mockReset().mockImplementation(spies.originals.createR2ArchiveStore!);
  spies.createR2ReadOnlyStore.mockReset().mockImplementation(spies.originals.createR2ReadOnlyStore!);
  spies.extractBuildProfiles.mockReset().mockImplementation(spies.originals.extractBuildProfiles!);
  spies.restoreGridSample.mockReset().mockImplementation(spies.originals.restoreGridSample!);
  spies.runArchiveCycle.mockReset().mockImplementation(spies.originals.runArchiveCycle!);
}

function assertNoStoreOrFileIo(): void {
  expect(spies.createR2ArchiveStore).not.toHaveBeenCalled();
  expect(spies.createR2ReadOnlyStore).not.toHaveBeenCalled();
  expect(spies.readFile).not.toHaveBeenCalled();
  expect(spies.extractBuildProfiles).not.toHaveBeenCalled();
  expect(spies.restoreGridSample).not.toHaveBeenCalled();
  expect(spies.runArchiveCycle).not.toHaveBeenCalled();
}

async function writeLocalObject(rootDir: string, key: string, bytes: Uint8Array): Promise<void> {
  const fullPath = join(rootDir, key);
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, bytes);
}

describe('archive CLI run-cycle summary and permanently_lost gating', () => {
  const tempDirs: string[] = [];

  beforeEach(() => {
    resetSpies();
  });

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

describe('archive CLI strict option parsing before I/O', () => {
  const tempDirs: string[] = [];
  const BUILD_ID = '20261214T060000Z-aaaa1111-bbbb-4ccc-8ddd-eeee22223333';
  const R2_ARCHIVE = 'r2://windy-av-archive';
  const R2_LIVE = 'r2://windy-av-layer';
  const MISSING_FILE = '/nonexistent/archive-cli-test-file.json';

  const BASE_ARGS_BY_COMMAND: readonly (readonly [string, readonly string[]])[] = [
    ['drain', ['drain', '--archive', R2_ARCHIVE, '--live', R2_LIVE, '--env', 'production', '--model', 'gfs']],
    ['extract', ['extract', '--archive', R2_ARCHIVE, '--live', R2_LIVE, '--roster', MISSING_FILE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID]],
    ['resolve', ['resolve', '--archive', R2_ARCHIVE, '--env', 'production', '--model', 'gfs', '--epoch', '1', '--as-of', '2026-12-15T00:00:00Z']],
    ['compile-roster', ['compile-roster', '--input', MISSING_FILE]],
    ['upload-station-roster', ['upload-station-roster', '--archive', R2_ARCHIVE, '--env', 'production', '--input', MISSING_FILE]],
    ['archive-station-obs', ['archive-station-obs', '--archive', R2_ARCHIVE, '--env', 'production', '--input', MISSING_FILE]],
    ['read-station-obs', ['read-station-obs', '--archive', R2_ARCHIVE, '--env', 'production', '--dates', '2026-12-15']],
    ['gust-study', ['gust-study', '--input', MISSING_FILE]],
    ['load-launches', ['load-launches', '--input', MISSING_FILE]],
    ['matchup', ['matchup', '--archive', R2_ARCHIVE, '--input', MISSING_FILE]],
    ['archive-grid', ['archive-grid', '--archive', R2_ARCHIVE, '--live', R2_LIVE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID]],
    ['restore-grid', ['restore-grid', '--archive', R2_ARCHIVE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID, '--lat', '-45.2', '--lon', '-119']],
    ['extract-profiles', ['extract-profiles', '--archive', R2_ARCHIVE, '--live', R2_LIVE, '--roster', MISSING_FILE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID]],
    ['benchmark-profiles', ['benchmark-profiles', '--live', R2_LIVE, '--roster', MISSING_FILE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID]],
    ['compact', ['compact', '--archive', R2_ARCHIVE, '--input', MISSING_FILE, '--env', 'production', '--model', 'gfs']],
    ['run-cycle', ['run-cycle', '--live', R2_LIVE, '--archive', R2_ARCHIVE, '--env', 'production']],
    ['eligibility-matrix', ['eligibility-matrix']],
    ['generate-splits', ['generate-splits', '--input', MISSING_FILE]],
    ['inspect-profiles', ['inspect-profiles', '--archive', R2_ARCHIVE, '--manifest', 'profiles/v1/production/gfs/manifest.json']],
    ['inspect-compacted', ['inspect-compacted', '--archive', R2_ARCHIVE, '--part', 'compacted/part-0.json.zst']],
    ['inspect', ['inspect', '--archive', R2_ARCHIVE, '--points', 'runs/production/gfs/points.json.zst']]
  ];

  beforeEach(() => {
    resetSpies();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each(['unknown', 'constructor', 'toString', '__proto__'])(
    'rejects unknown or prototype command %s before I/O',
    async command => {
      await expect(main([command])).rejects.toThrow(`Unknown command: ${command}`);
      assertNoStoreOrFileIo();
    }
  );

  it('rejects double leading separator as unknown command before I/O', async () => {
    await expect(main(['--', '--', 'eligibility-matrix'])).rejects.toThrow('Unknown command: --');
    assertNoStoreOrFileIo();
  });

  it.each(BASE_ARGS_BY_COMMAND)(
    'rejects unknown flag on %s before any store or file I/O',
    async (_command, baseArgs) => {
      await expect(main([...baseArgs, '--unknown-flag', 'val'])).rejects.toThrow("Unknown option '--unknown-flag'");
      assertNoStoreOrFileIo();
    }
  );

  it.each<[string, readonly string[], RegExp]>([
    [
      'extract-profiles typo --read-mdoe',
      ['extract-profiles', '--archive', R2_ARCHIVE, '--live', R2_LIVE, '--roster', MISSING_FILE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID, '--read-mdoe', 'range'],
      /Unknown option '--read-mdoe'/
    ],
    [
      'duplicate --read-mode separated',
      ['extract-profiles', '--archive', R2_ARCHIVE, '--live', R2_LIVE, '--roster', MISSING_FILE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID, '--read-mode', 'whole', '--read-mode', 'range'],
      /Duplicate flag: --read-mode/
    ],
    [
      'duplicate --read-mode inline plus separated',
      ['extract-profiles', '--archive', R2_ARCHIVE, '--live', R2_LIVE, '--roster', MISSING_FILE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID, '--read-mode=whole', '--read-mode', 'range'],
      /Duplicate flag: --read-mode/
    ],
    [
      'duplicate signed --lon',
      ['restore-grid', '--archive', R2_ARCHIVE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID, '--lat', '-45.2', '--lon', '-119', '--lon', '-120'],
      /Duplicate flag: --lon/
    ],
    [
      'duplicate signed --lon inline',
      ['restore-grid', '--archive', R2_ARCHIVE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID, '--lat', '-45.2', '--lon', '-119', '--lon=-120'],
      /Duplicate flag: --lon/
    ],
    [
      'duplicate --models on run-cycle',
      ['run-cycle', '--live', R2_LIVE, '--archive', R2_ARCHIVE, '--env', 'production', '--models', 'gfs', '--models', 'icon-eu'],
      /Duplicate flag: --models/
    ],
    [
      'duplicate --models on eligibility-matrix',
      ['eligibility-matrix', '--models', 'gfs', '--models', 'icon-eu'],
      /Duplicate flag: --models/
    ],
    [
      'duplicate --model on drain',
      ['drain', '--archive', R2_ARCHIVE, '--live', R2_LIVE, '--env', 'production', '--model', 'gfs', '--model', 'icon-eu'],
      /Duplicate flag: --model/
    ],
    [
      'duplicate --input on compile-roster',
      ['compile-roster', '--input', MISSING_FILE, '--input', MISSING_FILE],
      /Duplicate flag: --input/
    ],
    [
      'duplicate --candidates on gust-study',
      ['gust-study', '--input', MISSING_FILE, '--candidates', '5,6', '--candidates', '7,8'],
      /Duplicate flag: --candidates/
    ],
    [
      'missing trailing option value on extract-profiles',
      ['extract-profiles', '--archive', R2_ARCHIVE, '--live', R2_LIVE, '--roster', MISSING_FILE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID, '--read-mode'],
      /argument missing/
    ],
    [
      'missing value followed by next flag',
      ['extract-profiles', '--archive', R2_ARCHIVE, '--live', '--roster', MISSING_FILE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID],
      /argument is ambiguous/
    ],
    [
      'missing value followed by -h',
      ['extract-profiles', '--archive', R2_ARCHIVE, '--live', '-h'],
      /argument is ambiguous/
    ],
    [
      'empty string value separated',
      ['extract-profiles', '--archive', R2_ARCHIVE, '--live', R2_LIVE, '--roster', MISSING_FILE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID, '--read-mode', ''],
      /Missing value for --read-mode/
    ],
    [
      'empty string value inline',
      ['extract-profiles', '--archive', R2_ARCHIVE, '--live', R2_LIVE, '--roster', MISSING_FILE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID, '--read-mode='],
      /Missing value for --read-mode/
    ],
    [
      'blank value for numeric flag',
      ['restore-grid', '--archive', R2_ARCHIVE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID, '--lat', '   ', '--lon', '-119'],
      /Missing value for --lat/
    ],
    [
      'missing required --build on benchmark-profiles before store/roster',
      ['benchmark-profiles', '--live', R2_LIVE, '--roster', MISSING_FILE, '--env', 'production', '--model', 'gfs'],
      /Missing --build/
    ],
    [
      'missing required --model on drain before store',
      ['drain', '--archive', R2_ARCHIVE, '--live', R2_LIVE, '--env', 'production'],
      /Missing --model/
    ],
    [
      'missing --input or --sources on archive-station-obs before store',
      ['archive-station-obs', '--archive', R2_ARCHIVE, '--env', 'production'],
      /archive-station-obs requires --input or --sources/
    ],
    [
      'missing --manifest and --profiles on inspect-profiles before store',
      ['inspect-profiles', '--archive', R2_ARCHIVE],
      /inspect-profiles requires exactly one of --manifest or --profiles/
    ],
    [
      'both --manifest and --profiles on inspect-profiles before store',
      ['inspect-profiles', '--archive', R2_ARCHIVE, '--manifest', 'm.json', '--profiles', 'p.zst'],
      /inspect-profiles requires exactly one of --manifest or --profiles/
    ],
    [
      'invalid --read-mode before store/roster',
      ['extract-profiles', '--archive', R2_ARCHIVE, '--live', R2_LIVE, '--roster', MISSING_FILE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID, '--read-mode', 'partial'],
      /Invalid --read-mode: partial/
    ],
    [
      'invalid boolean string on run-cycle before store',
      ['run-cycle', '--live', R2_LIVE, '--archive', R2_ARCHIVE, '--env', 'production', '--extract-profiles', 'yes'],
      /Invalid --extract-profiles: yes/
    ],
    [
      'negative --max-duration-seconds on run-cycle before store',
      ['run-cycle', '--live', R2_LIVE, '--archive', R2_ARCHIVE, '--env', 'production', '--max-duration-seconds', '-5'],
      /Invalid --max-duration-seconds: -5/
    ],
    [
      'empty comma list --models on run-cycle before store',
      ['run-cycle', '--live', R2_LIVE, '--archive', R2_ARCHIVE, '--env', 'production', '--models', ' , '],
      /run-cycle requires at least one model ID/
    ],
    [
      'invalid boolean string on compile-roster before file read',
      ['compile-roster', '--input', MISSING_FILE, '--public-domain-only', '1'],
      /Invalid --public-domain-only: 1/
    ],
    [
      'extra positional on eligibility-matrix',
      ['eligibility-matrix', 'extra'],
      /Unexpected argument/
    ],
    [
      'stray -- terminator after command',
      ['eligibility-matrix', '--'],
      /Unexpected argument: --/
    ],
    [
      'extra positional after signed options',
      ['restore-grid', '--archive', R2_ARCHIVE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID, '--lat', '-45.2', '--lon', '-119', 'extra'],
      /Unexpected argument/
    ],
    [
      'standalone negative token after valid options',
      ['restore-grid', '--archive', R2_ARCHIVE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID, '--lat', '45.2', '--lon', '119', '-119'],
      /Unknown option/
    ],
    [
      'extra arg after --help',
      ['--help', 'extra'],
      /Unexpected argument: extra/
    ],
    [
      'unknown command after help',
      ['help', 'nonexistent'],
      /Unknown command: nonexistent/
    ],
    [
      'extra arg after help command',
      ['help', 'drain', 'extra'],
      /Unexpected argument: extra/
    ],
    [
      'wrong-command --compact-date on extract-profiles',
      ['extract-profiles', '--archive', R2_ARCHIVE, '--live', R2_LIVE, '--roster', MISSING_FILE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID, '--compact-date', '2026-12-15'],
      /extract-profiles does not take --compact-date/
    ],
    [
      'wrong-command signed --lon on extract-profiles',
      ['extract-profiles', '--archive', R2_ARCHIVE, '--live', R2_LIVE, '--roster', MISSING_FILE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID, '--lon', '-119'],
      /extract-profiles does not take --lon/
    ],
    [
      'wrong-command --read-mode on extract',
      ['extract', '--archive', R2_ARCHIVE, '--live', R2_LIVE, '--roster', MISSING_FILE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID, '--read-mode', 'range'],
      /extract does not take --read-mode/
    ],
    [
      'wrong-command --build on drain',
      ['drain', '--archive', R2_ARCHIVE, '--live', R2_LIVE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID],
      /drain does not take --build/
    ],
    [
      'wrong-command --model on eligibility-matrix',
      ['eligibility-matrix', '--model', 'gfs'],
      /eligibility-matrix does not take --model/
    ],
    [
      'wrong-command --archive on benchmark-profiles',
      ['benchmark-profiles', '--archive', R2_ARCHIVE, '--live', R2_LIVE, '--roster', MISSING_FILE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID],
      /benchmark-profiles does not take --archive/
    ],
    [
      'wrong-command --part on inspect',
      ['inspect', '--archive', R2_ARCHIVE, '--points', 'p.zst', '--part', 'c.zst'],
      /inspect does not take --part/
    ],
    [
      'wrong-command --env on gust-study',
      ['gust-study', '--input', MISSING_FILE, '--env', 'production'],
      /gust-study does not take --env/
    ],
    ['duplicate help aliases', ['drain', '-h', '--help'], /Duplicate flag: --help/],
    [
      'unknown short flag',
      ['extract-profiles', '-x', 'range'],
      /Unknown option '-x'/
    ]
  ])('rejects %s before any store or file I/O', async (_label, args, pattern) => {
    await expect(main(args)).rejects.toThrow(pattern);
    assertNoStoreOrFileIo();
  });

  it('defaults extract-profiles --read-mode to whole and forwards explicit range', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'av-archive-cli-prof-'));
    tempDirs.push(workDir);
    const rosterPath = join(workDir, 'roster.json');
    await writeFile(rosterPath, JSON.stringify([{ coordId: 'c1', lat: 47.0, lon: 10.5 }]));
    const fakeManifest = { model: 'gfs', buildId: BUILD_ID, parts: [] };
    spies.extractBuildProfiles.mockResolvedValue(fakeManifest as never);
    vi.spyOn(console, 'log').mockImplementation(() => {});

    const base = [
      'extract-profiles',
      '--archive', join(workDir, 'archive'),
      '--live', join(workDir, 'live'),
      '--roster', rosterPath,
      '--env', 'production',
      '--model', 'gfs',
      '--build', BUILD_ID
    ];

    await main(base);
    expect(spies.extractBuildProfiles).toHaveBeenLastCalledWith(expect.objectContaining({
      environment: 'production',
      model: 'gfs',
      buildId: BUILD_ID,
      readMode: 'whole'
    }));

    await main([...base, '--read-mode', 'range']);
    expect(spies.extractBuildProfiles).toHaveBeenLastCalledWith(expect.objectContaining({ readMode: 'range' }));

    await main(['--', ...base, '--read-mode=range']);
    expect(spies.extractBuildProfiles).toHaveBeenLastCalledWith(expect.objectContaining({ readMode: 'range' }));
  });

  it('supports signed negative coordinates, inline = forms, and historical model IDs on restore-grid', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'av-archive-cli-grid-'));
    tempDirs.push(workDir);
    spies.restoreGridSample.mockResolvedValue({
      model: 'retired-wrf-2km',
      buildId: BUILD_ID,
      cycle: '2026-12-14T06:00:00.000Z',
      forcingCycle: null,
      lat: -45.2,
      lon: -119,
      frames: {}
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await main([
      'restore-grid',
      '--archive', join(workDir, 'archive'),
      '--env', 'production',
      '--model', 'retired-wrf-2km',
      '--build', BUILD_ID,
      '--lat', '-45.2',
      '--lon', '-119'
    ]);
    expect(spies.restoreGridSample).toHaveBeenLastCalledWith(expect.objectContaining({
      model: 'retired-wrf-2km',
      lat: -45.2,
      lon: -119
    }));

    await main([
      '--',
      'restore-grid',
      `--archive=${join(workDir, 'archive')}`,
      '--env=production',
      '--model=retired-wrf-2km',
      `--build=${BUILD_ID}`,
      '--lat=-45.2',
      '--lon=-119'
    ]);
    expect(spies.restoreGridSample).toHaveBeenLastCalledWith(expect.objectContaining({
      model: 'retired-wrf-2km',
      lat: -45.2,
      lon: -119
    }));
  });

  it('passes negative candidate lists to gust-study domain validation in both separated and inline forms', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'av-archive-cli-gust-'));
    tempDirs.push(workDir);
    const inputPath = join(workDir, 'samples.json');
    await writeFile(inputPath, JSON.stringify([
      {
        stationId: 'KDEN',
        validUtc: '2026-12-01T18:00:00.000Z',
        observedGustMps: 9.0,
        forecastWind10mMps: 5.0,
        forecastGustMps: 11.0,
        uStarMps: 0.8,
        elevationM: 1655
      }
    ]));

    await expect(main(['gust-study', '--input', inputPath, '--candidates', '-1,5.0'])).rejects.toThrow('Invalid IFS_GUST_COEFF candidate: -1');
    await expect(main(['gust-study', '--input', inputPath, '--candidates=-1,5.0'])).rejects.toThrow('Invalid IFS_GUST_COEFF candidate: -1');
  });

  it.each<[readonly string[]]>([
    [[]],
    [['--']],
    [['help']],
    [['--help']],
    [['-h']],
    [['--', 'help']],
    [['--', '--help']],
    [['--', '-h']]
  ])('prints top-level usage for %j without store or file I/O', async args => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await main(args);
    const output = String(log.mock.lastCall?.[0] ?? '');
    expect(output).toContain('Usage: pnpm --filter @av/archive run archive --');
    expect(output).toContain('extract-profiles');
    expect(output).toContain('--read-mode');
    assertNoStoreOrFileIo();
  });

  it.each<[readonly string[]]>([
    [['extract-profiles', '--help']],
    [['extract-profiles', '-h']],
    [['--', 'extract-profiles', '--help']],
    [['help', 'extract-profiles']],
    [['--', 'help', 'extract-profiles']]
  ])('prints per-command usage for %j without store or file I/O', async args => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await main(args);
    const output = String(log.mock.lastCall?.[0] ?? '');
    expect(output).toContain('Usage: pnpm --filter @av/archive run archive -- extract-profiles');
    expect(output).toContain('--read-mode');
    assertNoStoreOrFileIo();
  });

  it('supports leading -- separator and explicit boolean strings on compile-roster and eligibility-matrix', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'av-archive-cli-roster-'));
    tempDirs.push(workDir);
    const stationsPath = join(workDir, 'stations.json');
    await writeFile(stationsPath, JSON.stringify([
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
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: unknown) => { logs.push(String(msg)); });

    await main(['--', 'eligibility-matrix', '--models', 'gfs']);
    const matrix = JSON.parse(logs.at(-1)!) as { models: { modelId: string }[] };
    expect(matrix.models.map(m => m.modelId)).toEqual(['gfs']);

    await main(['--', 'compile-roster', '--input', stationsPath]);
    const rightsCleared = JSON.parse(logs.at(-1)!) as { coords: unknown[] };
    expect(rightsCleared.coords).toHaveLength(2);

    await main(['compile-roster', '--input', stationsPath, '--public-domain-only', 'true']);
    const publicOnly = JSON.parse(logs.at(-1)!) as { acceptedInputs: unknown[]; rejectedByNetwork: number };
    expect(publicOnly.acceptedInputs).toHaveLength(1);
    expect(publicOnly.rejectedByNetwork).toBe(1);

    await main(['compile-roster', '--archive', R2_ARCHIVE, '--input', stationsPath, '--public-domain-only=false']);
    expect(JSON.parse(logs.at(-1)!)).toEqual(rightsCleared);
    expect(spies.createR2ArchiveStore).not.toHaveBeenCalled();
    expect(spies.createR2ReadOnlyStore).not.toHaveBeenCalled();
  });

  it('runs the scheduled forecast-archive run-cycle invocation against local fixtures without contacting R2', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'av-archive-cli-sched-'));
    tempDirs.push(workDir);
    const liveDir = join(workDir, 'live');
    const archiveDir = join(workDir, 'archive');
    const summaryPath = join(workDir, 'output/archive/summary.json');
    const prevExitCode = process.exitCode;
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: unknown) => { logs.push(String(msg)); });

    try {
      process.exitCode = undefined;
      await main([
        '--',
        'run-cycle',
        '--live', liveDir,
        '--archive', archiveDir,
        '--env', 'production',
        '--extract-profiles', 'false',
        '--auto-compact-yesterday', 'true',
        '--max-duration-seconds', '2100',
        '--summary-path', summaryPath,
        '--models', 'gfs',
        '--include-launches', 'false',
        '--extract-points', 'false'
      ]);
      expect(process.exitCode).toBeUndefined();
      const stdoutSummary = JSON.parse(logs.at(-1)!) as RunArchiveCycleSummary;
      const diskSummary = JSON.parse(await readFile(summaryPath, 'utf8')) as RunArchiveCycleSummary;
      expect(diskSummary).toEqual(stdoutSummary);
      expect(stdoutSummary.environment).toBe('production');
      expect(stdoutSummary.failures).toEqual([]);
      expect(spies.createR2ArchiveStore).not.toHaveBeenCalled();
      expect(spies.createR2ReadOnlyStore).not.toHaveBeenCalled();
    } finally {
      process.exitCode = prevExitCode;
    }
  });

  it('exits 2 on CLI usage errors and 0 on --help when invoked as a script', () => {
    const cliPath = fileURLToPath(new URL('./cli.ts', import.meta.url));
    const bad = spawnSync(
      process.execPath,
      ['--import', 'tsx', cliPath, '--', 'extract-profiles', '--archive', R2_ARCHIVE, '--live', R2_LIVE, '--roster', MISSING_FILE, '--env', 'production', '--model', 'gfs', '--build', BUILD_ID, '--read-mdoe', 'range'],
      { encoding: 'utf8' }
    );
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("Unknown option '--read-mdoe'");

    const help = spawnSync(process.execPath, ['--import', 'tsx', cliPath, '--', '--help'], { encoding: 'utf8' });
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('Usage: pnpm --filter @av/archive run archive --');
  });
});

describe('createLocalDirStore', () => {
  const tempDirs: string[] = [];

  beforeEach(() => {
    resetSpies();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('supports range reads, full reads, clamping, empty ranges, maxBytes, and head/get ETag parity', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'av-local-store-'));
    tempDirs.push(dir);
    const store = createLocalDirStore(dir);

    // Multi-chunk payload (> 64 KiB) to exercise chunked stream hashing.
    const payload = new Uint8Array(180_000);
    for (let i = 0; i < payload.length; i++) payload[i] = (i * 31 + 7) & 0xff;
    const expectedDigest = sha256Hex(payload);
    await store.put('shards/blob.bin', payload, { ifNoneMatch: '*' });
    await mkdir(join(dir, 'subdir'), { recursive: true });

    const head = await store.head('shards/blob.bin');
    expect(head).toEqual({ size: payload.byteLength, etag: expectedDigest, metadata: { sha256: expectedDigest } });

    const full = await store.get('shards/blob.bin');
    expect(full).toEqual({ bytes: payload, etag: expectedDigest });

    const mid = await store.get('shards/blob.bin', { offset: 70_000, length: 128 }, 128);
    expect(mid).toEqual({ bytes: payload.slice(70_000, 70_128), etag: expectedDigest });

    // Clamped past EOF
    const tail = await store.get('shards/blob.bin', { offset: payload.byteLength - 10, length: 64 }, 10);
    expect(tail).toEqual({ bytes: payload.slice(payload.byteLength - 10), etag: expectedDigest });

    // Starting at/past EOF and zero-length range return empty bytes with matching full-file ETag
    expect(await store.get('shards/blob.bin', { offset: payload.byteLength, length: 16 })).toEqual({ bytes: new Uint8Array(0), etag: expectedDigest });
    expect(await store.get('shards/blob.bin', { offset: payload.byteLength + 100, length: 16 })).toEqual({ bytes: new Uint8Array(0), etag: expectedDigest });
    expect(await store.get('shards/blob.bin', { offset: 12, length: 0 })).toEqual({ bytes: new Uint8Array(0), etag: expectedDigest });

    // maxBytes errors and edge cases
    await expect(store.get('shards/blob.bin', undefined, 100)).rejects.toThrow('Object exceeds maxBytes');
    await expect(store.get('shards/blob.bin', { offset: 0, length: 200 }, 100)).rejects.toThrow('Object slice exceeds maxBytes');
    await expect(store.get('shards/blob.bin', { offset: -1, length: 10 })).rejects.toThrow(RangeError);
    await expect(store.get('shards/blob.bin', { offset: 0, length: -1 })).rejects.toThrow(RangeError);
    expect(await store.get('missing.bin')).toBeNull();
    expect(await store.head('missing.bin')).toBeNull();
    expect(await store.get('subdir')).toBeNull();
    expect(await store.head('subdir')).toBeNull();
    await expect(store.get('../escape.bin')).rejects.toThrow('Path escapes store root');
    expect(spies.readFile).not.toHaveBeenCalled();
  });

  it('reuses cached digests on unchanged stat, reads only the requested byte range, and always closes handles', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'av-local-store-cache-'));
    tempDirs.push(dir);
    const store = createLocalDirStore(dir);

    const payload = new Uint8Array(150_000);
    for (let i = 0; i < payload.length; i++) payload[i] = (i * 17) & 0xff;
    const expectedDigest = sha256Hex(payload);
    await writeLocalObject(dir, 'big.bin', payload);

    let totalBytesRead = 0;
    let openHandles = 0;
    spies.open.mockImplementation(async (...args: Parameters<typeof import('node:fs/promises').open>) => {
      const handle = await spies.originals.open!(...args);
      openHandles++;
      const origRead = handle.read.bind(handle);
      const origClose = handle.close.bind(handle);
      handle.read = (async (...readArgs: Parameters<typeof handle.read>) => {
        const res = await origRead(...readArgs);
        totalBytesRead += res.bytesRead;
        return res;
      }) as typeof handle.read;
      handle.close = (async () => {
        openHandles--;
        return origClose();
      }) as typeof handle.close;
      return handle;
    });

    // Cold head() opens and stream-hashes the file once.
    const head1 = await store.head('big.bin');
    expect(head1).toEqual({ size: payload.byteLength, etag: expectedDigest, metadata: { sha256: expectedDigest } });
    expect(spies.open).toHaveBeenCalledTimes(1);
    expect(totalBytesRead).toBe(payload.byteLength);
    expect(openHandles).toBe(0);

    // Warm head() hits digest cache without opening the file at all.
    const head2 = await store.head('big.bin');
    expect(head2).toEqual(head1);
    expect(spies.open).toHaveBeenCalledTimes(1);

    // Range get() after warm head() reads ONLY the requested 64 bytes and reuses cached ETag.
    totalBytesRead = 0;
    const rangeHit = await store.get('big.bin', { offset: 80_000, length: 64 }, 64);
    expect(rangeHit).toEqual({ bytes: payload.slice(80_000, 80_064), etag: expectedDigest });
    expect(totalBytesRead).toBe(64);
    expect(openHandles).toBe(0);

    // Even when maxBytes rejects, the handle is still closed in finally.
    await expect(store.get('big.bin', { offset: 0, length: 128 }, 64)).rejects.toThrow('Object slice exceeds maxBytes');
    expect(openHandles).toBe(0);
    expect(spies.readFile).not.toHaveBeenCalled();
  });

  it('invalidates cached digests when file content, size, mtime, or inode changes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'av-local-store-inval-'));
    tempDirs.push(dir);
    const store = createLocalDirStore(dir);
    const fullPath = join(dir, 'mutable.bin');

    const v1 = new TextEncoder().encode('version-one-bytes');
    await writeFile(fullPath, v1);
    const d1 = sha256Hex(v1);
    expect(await store.head('mutable.bin')).toEqual({ size: v1.byteLength, etag: d1, metadata: { sha256: d1 } });
    expect(await store.get('mutable.bin', { offset: 0, length: 7 })).toEqual({ bytes: v1.slice(0, 7), etag: d1 });

    // Size + content change invalidates cache.
    const v2 = new TextEncoder().encode('version-two-longer-bytes');
    await writeFile(fullPath, v2);
    const d2 = sha256Hex(v2);
    expect(await store.head('mutable.bin')).toEqual({ size: v2.byteLength, etag: d2, metadata: { sha256: d2 } });
    expect(await store.get('mutable.bin', { offset: 0, length: 7 })).toEqual({ bytes: v2.slice(0, 7), etag: d2 });

    // Same-size content change with explicit mtime bump invalidates cache.
    const v3 = new TextEncoder().encode('VERSION-TWO-LONGER-BYTES');
    expect(v3.byteLength).toBe(v2.byteLength);
    await writeFile(fullPath, v3);
    const future = new Date(Date.now() + 60_000);
    await utimes(fullPath, future, future);
    const d3 = sha256Hex(v3);
    expect(await store.head('mutable.bin')).toEqual({ size: v3.byteLength, etag: d3, metadata: { sha256: d3 } });
    expect(await store.get('mutable.bin', { offset: 0, length: 7 })).toEqual({ bytes: v3.slice(0, 7), etag: d3 });

    // Atomic rename replacement (new inode, same size & mtime) invalidates cache.
    const v4 = new TextEncoder().encode('atomic!-two-longer-bytes');
    expect(v4.byteLength).toBe(v3.byteLength);
    const tmpPath = join(dir, 'mutable.bin.tmp');
    await writeFile(tmpPath, v4);
    await utimes(tmpPath, future, future);
    await rename(tmpPath, fullPath);
    const d4 = sha256Hex(v4);
    expect(await store.head('mutable.bin')).toEqual({ size: v4.byteLength, etag: d4, metadata: { sha256: d4 } });
    expect(await store.get('mutable.bin', { offset: 0, length: 7 })).toEqual({ bytes: v4.slice(0, 7), etag: d4 });
  });

  it('reassembles short handle.read() chunks across readHandleBytes and digestHandle', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'av-local-store-short-'));
    tempDirs.push(dir);
    const store = createLocalDirStore(dir);

    const payload = new Uint8Array(257);
    for (let i = 0; i < payload.length; i++) payload[i] = (i * 29 + 3) & 0xff;
    const expectedDigest = sha256Hex(payload);
    await writeLocalObject(dir, 'chunked.bin', payload);

    let readCalls = 0;
    let openHandles = 0;
    spies.open.mockImplementation(async (...args: Parameters<typeof import('node:fs/promises').open>) => {
      const handle = await spies.originals.open!(...args);
      openHandles++;
      const origRead = handle.read.bind(handle);
      const origClose = handle.close.bind(handle);
      handle.read = (async (buffer: Uint8Array, offset: number, length: number, position: number | null) => {
        readCalls++;
        // Force short reads of at most 19 bytes so loops must advance offsets and positions accurately.
        return origRead(buffer, offset, Math.min(length, 19), position);
      }) as typeof handle.read;
      handle.close = (async () => {
        openHandles--;
        return origClose();
      }) as typeof handle.close;
      return handle;
    });

    // Cold range read exercises short reads in both readHandleBytes and digestHandle.
    const rangeRes = await store.get('chunked.bin', { offset: 37, length: 80 });
    expect(rangeRes).toEqual({ bytes: payload.slice(37, 117), etag: expectedDigest });
    expect(readCalls).toBeGreaterThan(10);
    expect(openHandles).toBe(0);

    // Cold head() on a fresh store exercises short reads in digestHandle.
    readCalls = 0;
    const freshStore = createLocalDirStore(dir);
    const headRes = await freshStore.head('chunked.bin');
    expect(headRes).toEqual({ size: payload.byteLength, etag: expectedDigest, metadata: { sha256: expectedDigest } });
    expect(readCalls).toBeGreaterThan(10);
    expect(openHandles).toBe(0);

    // Full get() exercises short reads in readHandleBytes.
    readCalls = 0;
    const fullRes = await freshStore.get('chunked.bin');
    expect(fullRes).toEqual({ bytes: payload, etag: expectedDigest });
    expect(readCalls).toBeGreaterThan(10);
    expect(openHandles).toBe(0);
  });

  it('aborts pre-aborted and mid-read get() and head() calls cleanly without leaking file handles', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'av-local-store-abort-'));
    tempDirs.push(dir);
    const payload = new Uint8Array(200_000);
    for (let i = 0; i < payload.length; i++) payload[i] = i & 0xff;
    await writeLocalObject(dir, 'abortable.bin', payload);

    let openHandles = 0;
    let activeAbort: AbortController | undefined;
    spies.open.mockImplementation(async (...args: Parameters<typeof import('node:fs/promises').open>) => {
      const handle = await spies.originals.open!(...args);
      openHandles++;
      const origRead = handle.read.bind(handle);
      const origClose = handle.close.bind(handle);
      let reads = 0;
      handle.read = (async (buffer: Uint8Array, offset: number, length: number, position: number | null) => {
        reads++;
        const res = await origRead(buffer, offset, Math.min(length, 32_768), position);
        if (reads === 1 && activeAbort) activeAbort.abort(new Error('mid-read-cancel'));
        return res;
      }) as typeof handle.read;
      handle.close = (async () => {
        openHandles--;
        return origClose();
      }) as typeof handle.close;
      return handle;
    });

    const preAborted = new AbortController();
    preAborted.abort(new Error('pre-aborted'));
    const store = createLocalDirStore(dir);
    await expect(store.head('abortable.bin', preAborted.signal)).rejects.toThrow('pre-aborted');
    await expect(store.get('abortable.bin', undefined, undefined, preAborted.signal)).rejects.toThrow('pre-aborted');
    await expect(store.get('abortable.bin', { offset: 0, length: 64 }, undefined, preAborted.signal)).rejects.toThrow('pre-aborted');
    expect(spies.open).not.toHaveBeenCalled();
    expect(openHandles).toBe(0);

    // Mid-read abort during cold head() digest hashing.
    activeAbort = new AbortController();
    await expect(createLocalDirStore(dir).head('abortable.bin', activeAbort.signal)).rejects.toThrow('mid-read-cancel');
    expect(openHandles).toBe(0);

    // Mid-read abort during full get().
    activeAbort = new AbortController();
    await expect(createLocalDirStore(dir).get('abortable.bin', undefined, undefined, activeAbort.signal)).rejects.toThrow('mid-read-cancel');
    expect(openHandles).toBe(0);

    // Mid-read abort during range get() (both readHandleBytes and digestHandle).
    activeAbort = new AbortController();
    await expect(createLocalDirStore(dir).get('abortable.bin', { offset: 0, length: 65_536 }, undefined, activeAbort.signal)).rejects.toThrow('mid-read-cancel');
    expect(openHandles).toBe(0);

    activeAbort = new AbortController();
    await expect(createLocalDirStore(dir).get('abortable.bin', { offset: 0, length: 64 }, undefined, activeAbort.signal)).rejects.toThrow('mid-read-cancel');
    expect(openHandles).toBe(0);
  });
});
