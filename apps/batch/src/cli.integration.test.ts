import { beforeEach, expect, it, vi, type Mock } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import type { BuildOptions } from './build.js';
import configuration from '../../../packages/contracts/config/models.json' with { type: 'json' };
import { defineProduct, getProduct, MODEL_IDS, type ModelDefinition } from '@av/contracts/models';
import { planWholeDomainGrid, RETENTION_DAYS, type RegularLatLonGrid } from '@av/contracts';
import { BUILD_BUDGETS } from './capacity.js';

const fake = vi.hoisted(() => ({ build: vi.fn(), read: vi.fn(), storage: vi.fn(), proof: vi.fn(), sweep: vi.fn(), product: undefined as ModelDefinition | undefined }));
vi.mock('./build.js', () => ({ buildProduct: fake.build }));
vi.mock('./input-proof.js', () => ({ proveForecastInputs: fake.proof }));
vi.mock('./wind-series.js', () => ({ sweepWindSeries: fake.sweep }));
// A test may stand a synthetic product in for its registered model ID.
vi.mock('@av/contracts/models', async importOriginal => {
  const actual = await importOriginal<typeof import('@av/contracts/models')>();
  return { ...actual, getProduct: (model: string) => fake.product?.modelId === model ? fake.product : actual.getProduct(model) };
});
vi.mock('./local-file.js', async importOriginal => ({ ...await importOriginal<typeof import('./local-file.js')>(), readLocalFile: fake.read }));
vi.mock('./storage.js', () => ({ r2Storage: fake.storage }));
import { runBatch } from './cli.js';
import { temporaryRoots } from '../../../tests/batch-fixtures.js';

const tempRoot = temporaryRoots();

const readRealFiles = async () => { fake.read.mockImplementation((await vi.importActual<typeof import('./local-file.js')>('./local-file.js')).readLocalFile); };
const catalogRef = { key: `terrain/catalogs/${'c'.repeat(64)}.json`, sha256: 'c'.repeat(64), bytes: 100 };
beforeEach(() => {
  vi.clearAllMocks();
  fake.product = undefined;
  fake.proof.mockResolvedValue([{ hour: 6 }]);
  fake.sweep.mockResolvedValue({ model: 'gfs', dryRun: true, deleted: 0 });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  fake.build.mockResolvedValue('output/manifest.json');
  fake.read.mockResolvedValue(Buffer.from(JSON.stringify(catalogRef)));
  fake.storage.mockReturnValue({});
});
/** Each mock asserted separately, so a failure names the one that ran. */
const untouched = (...mocks: Mock[]) => { for (const mock of mocks) expect(mock).not.toHaveBeenCalled(); };

it.each(['constructor', 'toString', 'unknown'])('rejects unknown command %s', async command => {
  await expect(runBatch([command])).rejects.toThrow(`Unknown command "${command}"; commands: build, capacity, input-proof, sweep-series, validate`);
  expect(fake.build).not.toHaveBeenCalled();
});

it('runs sweep-series with --dry-run, --grace-minutes, and retired model slugs', async () => {
  await runBatch(['sweep-series', '--model', 'retired-model', '--dry-run', '--grace-minutes', '30']);
  expect(fake.storage).toHaveBeenCalledOnce();
  expect(fake.sweep).toHaveBeenCalledWith({}, 'retired-model', { dryRun: true, graceMs: 1_800_000 });
  await expect(runBatch(['sweep-series'])).rejects.toThrow('--model must be a lowercase model slug');
  await expect(runBatch(['sweep-series', '--model', '../bad'])).rejects.toThrow('--model must be a lowercase model slug');
  await expect(runBatch(['sweep-series', '--model', 'gfs', '--grace-minutes=-5'])).rejects.toThrow('--grace-minutes must be a non-negative number');
  await expect(runBatch(['sweep-series', '--model', 'gfs', '--grace-minutes', ''])).rejects.toThrow('--grace-minutes must be a non-negative number');
});

it.each([['--help'], ['build', '--help'], ['capacity', '-h']])('prints usage for %j', async (...args) => {
  await runBatch(args);
  expect(vi.mocked(console.log).mock.lastCall![0]).toContain('  validate --manifest <string> --receipts-only');
  untouched(fake.build, fake.storage, fake.read);
});

it.each([
  [['capacity', '--model', 'nope'], `Unknown model "nope"; models: ${MODEL_IDS.join(', ')}`],
  [['capacity', '--retention-days', 'x'], '--retention-days must be a positive number'],
  [['capacity', '--cadence-hours', '0'], '--cadence-hours must be a positive number']
])('names the bad value in %j', async (args, message) => {
  await expect(runBatch(args)).rejects.toThrow(message);
});

it('prints a usage error as one line and exits 2', () => {
  const result = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./cli.ts', import.meta.url)), 'capacity', '--model', 'nope'], { encoding: 'utf8' });
  expect(result.status).toBe(2);
  expect(result.stderr.trim().split('\n')).toEqual([`Unknown model "nope"; models: ${MODEL_IDS.join(', ')} (--help for usage)`]);
});

it('passes a pinned global catalog to the build and opens one terrain store', async () => {
  await runBatch(['build', '--model', 'icon-eu', '--terrain-catalog-ref', 'catalog.json']);
  expect(fake.read).toHaveBeenCalledWith('catalog.json', 16 * 1024);
  expect(fake.storage).toHaveBeenCalledOnce();
  expect(fake.build).toHaveBeenCalledWith('icon-eu', expect.objectContaining({ wholeDomain: { catalogRef, storage: {} } }));
});

it('requires a catalog before loading a terrain store', async () => {
  await expect(runBatch(['build'])).rejects.toThrow('--terrain-catalog-ref is required');
  untouched(fake.build, fake.storage, fake.read);
});

it('uses the local terrain store without constructing R2 storage', async () => {
  const directory = await tempRoot('cli-terrain');
  const key = 'terrain/test.bin', bytes = Uint8Array.of(1, 2, 3);
  fake.storage.mockImplementation(() => { throw new Error('R2 must not be opened'); });
  fake.build.mockImplementationOnce(async (_model: string, { wholeDomain }: BuildOptions) => {
    if (!wholeDomain || !('catalogRef' in wholeDomain)) throw new Error('Expected a pinned catalog');
    expect(wholeDomain.catalogRef).toEqual(catalogRef);
    await wholeDomain.storage.put(key, bytes, { ifNoneMatch: '*' }, 'application/octet-stream');
    expect((await wholeDomain.storage.get(key, undefined, bytes.length))?.bytes).toEqual(Buffer.from(bytes));
    return 'output/manifest.json';
  });
  await runBatch(['build', '--terrain-catalog-ref', 'catalog.json', '--terrain-store-dir', directory]);
  expect(await readFile(join(directory, key))).toEqual(Buffer.from(bytes));
  expect(fake.storage).not.toHaveBeenCalled();
});

it('passes a local WRF source and local terrain to the normal build without opening R2', async () => {
  await runBatch(['build', '--model', 'av-wrf', '--cycle', '2026-11-13T00:00:00Z',
    '--source-store-dir', 'producer', '--terrain-store-dir', 'terrain', '--terrain-catalog-ref', 'catalog.json']);
  expect(fake.storage).not.toHaveBeenCalled();
  expect(fake.build).toHaveBeenCalledWith('av-wrf', expect.objectContaining({
    cycle: '2026-11-13T00:00:00Z', sourceStore: { get: expect.any(Function), head: expect.any(Function) },
    wholeDomain: { catalogRef, storage: expect.any(Object) }
  }));
});

it.each(['build', 'input-proof'])('rejects a local source for a non-Zarr %s', async command => {
  await expect(runBatch([command, '--model', 'gfs', '--source-store-dir', 'producer',
    ...(command === 'build' ? ['--terrain-catalog-ref', 'catalog.json'] : [])])).rejects.toThrow('--source-store-dir requires');
  untouched(fake.build, fake.storage);
});

it.each([
  ['--terrain-store-dir', 'terrain'],
  ['--terrain-store-dir', '', '--terrain-catalog-ref', 'catalog.json'],
  ['--terrain-store-dir', '  ', '--terrain-catalog-ref', 'catalog.json'],
  ['--terrain-catalog-ref', '']
])('rejects unusable terrain options %j before starting work', async (...options) => {
  await expect(runBatch(['build', ...options])).rejects.toThrow(/--terrain-/);
  untouched(fake.storage, fake.build, fake.read);
});

it('rejects the retired native-grid terrain option', async () => {
  await expect(runBatch(['build', '--terrain-ref', 'prepared.json'])).rejects.toThrow('Unknown option');
  untouched(fake.storage, fake.build);
});

it('rejects malformed catalog metadata before opening storage or starting a build', async () => {
  fake.read.mockResolvedValue(Buffer.from('{}'));
  await expect(runBatch(['build', '--terrain-catalog-ref', 'catalog.json'])).rejects.toThrow();
  untouched(fake.storage, fake.build);
});

it.each(['terrain-catalog-ref', 'terrain-store-dir'])('accepts %s only for the build command', async option => {
  await expect(runBatch(['capacity', `--${option}`, 'terrain'])).rejects.toThrow(`capacity does not take --${option}`);
  untouched(fake.read, fake.storage);
});

it.each(MODEL_IDS)('reports configured %s whole-domain capacity without a terrain store', async model => {
  await readRealFiles();
  await runBatch(['capacity', '--model', model]);
  const report = JSON.parse(vi.mocked(console.log).mock.lastCall![0] as string);
  const product = getProduct(model)!, plan = planWholeDomainGrid(product.grid as RegularLatLonGrid, product.terrainSubdivisionFactor!);
  expect(report).toMatchObject({ mode: 'whole-domain', model, k: product.terrainSubdivisionFactor });
  expect(report.fineGrid).toEqual(plan.fine);
  expect(report.capacity.workingSet.terrain).toBeGreaterThan(0);
  expect(report.capacity.workingSet.nativeFields).toBeGreaterThan(0);
  expect(report.capacity.workingSet.shardAssembly).toBeGreaterThan(0);
  expect(report.capacity.violations).toEqual([]);
  expect(report.violations).toEqual([]);
  expect(report.wind.encodedBytes).toBeGreaterThan(0);
  const retained = product.expectedRunsPerDay * RETENTION_DAYS;
  expect(report.retention).toEqual({ cadenceHours: 24 / product.expectedRunsPerDay, retentionDays: RETENTION_DAYS, retainedPerModel: retained,
    retentionBasis: 'expected-runs', retainedNumericBytes: retained * (report.capacity.numericBytes + report.wind.encodedBytes) });
  expect(report.capacity.tiles).toBe(0);
  expect(report.capacity.rasterWorkers).toBe(0);
  expect(report.capacity.estimatedPeakBytes).toBeLessThanOrEqual(BUILD_BUDGETS.workingSetBytes);
  for (const count of [report.capacity.rasterWorkers, report.capacity.deriveWorkers]) {
    expect(count).toBeGreaterThanOrEqual(0);
    expect(count).toBeLessThanOrEqual(product.execution.workers);
  }
  expect(fake.storage).not.toHaveBeenCalled();
});

it('accepts retention overrides and rejects geometry overrides for whole-domain capacity reports', async () => {
  await readRealFiles();
  await runBatch(['capacity', '--model', 'av-wrf', '--cadence-hours', '12', '--retention-days', '3']);
  const report = JSON.parse(vi.mocked(console.log).mock.lastCall![0] as string);
  expect(report.wind.encodedBytes).toBeGreaterThan(0);
  expect(report.retention).toEqual({ cadenceHours: 12, retentionDays: 3, retainedPerModel: 6,
    retentionBasis: 'cadence-override', retainedNumericBytes: 6 * (report.capacity.numericBytes + report.wind.encodedBytes) });
  await expect(runBatch(['capacity', '--model', 'gfs', '--frames', '2'])).rejects.toThrow('Unknown option');
  expect(fake.storage).not.toHaveBeenCalled();
});

it('omits numeric wind from capacity reports when AV_NUMERIC_WIND is false', async () => {
  await readRealFiles();
  vi.stubEnv('AV_NUMERIC_WIND', 'false');
  try {
    await runBatch(['capacity', '--model', 'gfs']);
  } finally {
    vi.unstubAllEnvs();
  }
  const report = JSON.parse(vi.mocked(console.log).mock.lastCall![0] as string);
  const product = getProduct('gfs')!, retained = product.expectedRunsPerDay * RETENTION_DAYS;
  expect(report).not.toHaveProperty('wind');
  expect(report.retention).toEqual({ cadenceHours: 24 / product.expectedRunsPerDay, retentionDays: RETENTION_DAYS, retainedPerModel: retained,
    retentionBasis: 'expected-runs', retainedNumericBytes: retained * report.capacity.numericBytes });
});

it('reports a product whose maps end before its frames with map and tail shard shapes', async () => {
  await readRealFiles();
  // Both windows are pinned, so the comparison holds whatever GFS's configured window is.
  const gfs = structuredClone(configuration.models.find(model => model.modelId === 'gfs')!);
  const report = async (window: Record<string, number>) => {
    fake.product = defineProduct({ ...gfs, forecast: { ...gfs.forecast, window } });
    await runBatch(['capacity', '--model', 'gfs']);
    return JSON.parse(vi.mocked(console.log).mock.lastCall![0] as string);
  };
  const single = await report({ hourlyThrough: 24, endHour: 72, tailStepHours: 3, minHorizonHours: 48, framesPerShard: 1 });
  const twoRate = await report({ hourlyThrough: 24, endHour: 168, tailStepHours: 3, mapEndHour: 72, minHorizonHours: 48, framesPerShard: 1, tailFramesPerShard: 4 });
  expect(single.capacity).toMatchObject({ frames: 40, mapFrames: 40, shardMapFrames: 1 });
  // 40 one-frame map groups and 8 four-frame tail groups: no map frame joins a tail group, an even 48-way split would give 2.
  expect(twoRate.capacity).toMatchObject({ frames: 72, mapFrames: 40, shardMapFrames: 1, tiles: single.capacity.tiles, fineSampleBytes: single.capacity.fineSampleBytes });
  expect(twoRate.capacity.nativeSampleBytes).toBe(single.capacity.nativeSampleBytes * 72 / 40);
  expect(twoRate.capacity.profileBytes).toBeGreaterThan(single.capacity.profileBytes * 1.7);
  // The working set is the worst shard the plan runs, a one-frame map shard, not four map frames with a prefetch frame.
  expect(twoRate.capacity).toMatchObject({ prefetchFrameCount: 0, workingSet: single.capacity.workingSet, estimatedPeakBytes: single.capacity.estimatedPeakBytes });
  expect(twoRate.violations).toEqual([]);
});

it('passes repeated --hour values to the input proof and prints every hour', async () => {
  fake.proof.mockResolvedValue([{ hour: 6 }, { hour: 24 }]);
  await runBatch(['input-proof', '--model', 'gfs', '--hour', '6', '--hour', '24']);
  expect(fake.proof).toHaveBeenCalledWith(getProduct('gfs'), expect.anything(), expect.objectContaining({ hours: [6, 24] }));
  expect(JSON.parse(vi.mocked(console.log).mock.lastCall![0] as string)).toEqual([{ hour: 6 }, { hour: 24 }]);
  await runBatch(['input-proof', '--model', 'gfs']);
  expect(fake.proof.mock.lastCall![2]).not.toHaveProperty('hours');
  expect(JSON.parse(vi.mocked(console.log).mock.lastCall![0] as string)).toEqual({ hour: 6 });
});

it.each(['70', '0', '6.0', 'x', ''])('rejects --hour %j off the configured axis before proving', async hour => {
  await expect(runBatch(['input-proof', '--model', 'gfs', '--hour', hour])).rejects.toThrow('--hour must be a configured frame hour of gfs');
  untouched(fake.proof);
});
