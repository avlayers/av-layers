import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type CoverageMask, type ManifestV5, type ProductDefinition, MAX_FORECAST_SHARDS } from '@av/contracts';
import { HOUR_MS } from '@av/contracts/time';
import type { IsobaricFrame } from '@av/forecast/inputs';
import { testAuthority } from '~tests/batch-fixtures.js';
import { syntheticWholeDomain } from '../../../scripts/fixtures/whole-domain.js';
import { syntheticProvider } from '../../../scripts/fixtures/normalized-provider.js';
import { buildForecast } from './build.js';
import { BUILD_BUDGETS } from './capacity.js';
import { buildShard, createBuildPlan, finalizeBuild, type BuildPlan } from './parallel.js';
import { publish, readPointer } from './publication.js';
import { assertValidatedBuild, validateBuild } from './validate.js';
import { localPath } from './local-file.js';
import { CYCLE, copyFixture, fixtureProvider, mask, product, publicationStore, readManifest } from '../parallel-fixtures.js';
import { useTempDirs } from '~tests/temp-dirs.js';

const temp = useTempDirs();

// Run the small fixture inline.
vi.mock('./identity.js', () => import('../fixture-identity.js'));
vi.mock('./ts-worker.js', async importOriginal => ({
  ...await importOriginal<typeof import('./ts-worker.js')>(),
  deriveWorkerCount: () => 0
}));
vi.mock('./terrain/reader.js', () => ({ createTerrainReader: async () => ({
  close() {},
  async sample(lat: number, lon: number) { return { elevationM: 200 + lat + 50 * lon, source: 'dem' as const }; },
  stats: () => ({ requests: 1, bytesRead: 100, decodedPixels: 4, outputPixels: 100, cacheHits: 0 })
}) }));

describe('forecast hour-group builds', () => {
  let fixtureRoot: string, serialRoot: string, shardRoot: string;
  let plan: BuildPlan, serial: ManifestV5;
  let receipts: string[];
  let holdEarlier = false, releaseEarlier = () => {};
  let laterFinished = Promise.resolve();
  const completionOrder: number[] = [];
  const source = fixtureProvider({ beforeAcquire: async hour => { if (holdEarlier && hour === 2) await laterFinished; } });

  beforeAll(async () => {
    fixtureRoot = await mkdtemp(join(tmpdir(), 'av-parallel-complete-'));
    serialRoot = join(fixtureRoot, 'serial');
    shardRoot = join(fixtureRoot, 'shards');
    serial = await readManifest(await buildForecast({ out: serialRoot, cycle: CYCLE, product, mask, provider: source.provider, wholeDomain: await syntheticWholeDomain(serialRoot, product), numericWind: true }));
    plan = await createBuildPlan({ out: shardRoot, cycle: CYCLE, product, mask, provider: source.provider, shards: 2, wholeDomain: await syntheticWholeDomain(shardRoot, product), numericWind: true });
    receipts = [];
    // Both sessions overlap; deliberately finish later hours before releasing the earlier group.
    holdEarlier = true;
    laterFinished = new Promise(resolve => { releaseEarlier = resolve; });
    const workerRoots = plan.groups.map((_, shard) => join(fixtureRoot, `worker-${shard}`));
    const runs = await Promise.allSettled(workerRoots.map(async (out, shard) => {
      try {
        await cp(shardRoot, out, { recursive: true });
        const downloadedPlan = JSON.parse(await readFile(join(out, 'plan.json'), 'utf8')) as BuildPlan;
        const receipt = await buildShard({ plan: downloadedPlan, shard, out, product, mask, provider: source.provider });
        receipts[shard] = join(shardRoot, relative(out, receipt));
        completionOrder.push(shard);
      } finally { if (shard === 1) releaseEarlier(); }
    }));
    holdEarlier = false;
    for (const result of runs) if (result.status === 'rejected') throw result.reason;
    // Match the workflow's artifact handoff: only completed packs, receipts and archives merge.
    for (const out of workerRoots) for (const directory of ['builds', 'shards']) {
      await cp(join(out, directory), join(shardRoot, directory), { recursive: true });
    }
  }, 60_000);
  afterAll(async () => { if (fixtureRoot) await rm(fixtureRoot, { recursive: true, force: true }); });

  const copyCompleted = async () => copyFixture(shardRoot, await temp.dir());
  const copyPlan = async () => copyFixture(shardRoot, await temp.dir(), true);
  const manifestPath = (out: string) => join(out, 'builds', product.modelId, plan.buildId, 'manifest.json');
  const receiptPath = (out: string, shard: number) => join(out, relative(shardRoot, receipts[shard]));
  async function mutateReceipt(out: string, shard: number, change: (receipt: Record<string, unknown>) => void) {
    const path = receiptPath(out, shard), receipt = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
    change(receipt);
    await writeFile(path, JSON.stringify(receipt));
  }
  const finalize = (out: string, onValidated?: Parameters<typeof finalizeBuild>[0]['onValidated']) =>
    finalizeBuild({ plan, out, product, mask, provider: source.provider, onValidated });

  it('reproduces serial sample bytes after isolated workers transfer their shards', async () => {
    const out = await copyCompleted(), onValidated = vi.fn();
    const path = await finalize(out, onValidated), manifest = await readManifest(path);
    expect(plan.groups).toEqual([[2, 4], [6, 8]]);
    expect(manifest.model).toBe('parallel-fixture');
    expect(manifest.frames).toEqual(serial.frames);
    expect(manifest.layers).toEqual(serial.layers);
    expect(manifest.descriptors).toEqual(serial.descriptors);
    expect(manifest.method).toEqual(serial.method);
    expect(manifest.tool.liftRenderStyle).toBeUndefined();
    expect(serial.tool.liftRenderStyle).toBeUndefined();
    expect(manifest.artifacts).toEqual([]);
    expect(serial.artifacts).toEqual([]);
    expect(manifest.mapData).toBeDefined();
    for (const [index, surface] of manifest.surfaces.entries()) {
      expect(surface.samples.shards.map(shard => shard.sha256)).toEqual(serial.surfaces[index].samples.shards.map(shard => shard.sha256));
    }
    const provenance = JSON.parse(await readFile(localPath(out, manifest.source.provenanceKey), 'utf8'));
    expect(provenance.frames.map((frame: { hour: number }) => frame.hour)).toEqual(product.frameHours);
    const validated = await validateBuild(out, manifest, mask, product);
    expect(() => assertValidatedBuild(out, manifest, validated)).not.toThrow();
    expect(onValidated).toHaveBeenCalledExactlyOnceWith(expect.any(Object), path);
    expect(() => assertValidatedBuild(out, manifest, onValidated.mock.calls[0][0])).not.toThrow();
    expect(source.observed.cycles).toEqual([CYCLE, CYCLE, CYCLE]);
    expect(source.observed.closed).toBe(3);
    expect(source.observed.peakSessions).toBe(2);
    expect(source.observed.sessions).toBe(0);
    expect(completionOrder).toEqual([1, 0]);
  }, 60_000);

  it('records summed worker phase effort separately from elapsed time and peak memory', async () => {
    const out = await copyCompleted();
    for (const shard of [0, 1]) await mutateReceipt(out, shard, receipt => {
      const metrics = receipt.metrics as { peakRssBytes: number };
      metrics.peakRssBytes = (shard === 0 ? 1 : 1.5) * 1024 ** 3;
    });
    const workerMetrics = await Promise.all(receipts.map(path => readFile(path, 'utf8').then(bytes => JSON.parse(bytes).metrics as { elapsedMs: number; phasesMs: Record<string, number> })));
    const manifest = await readManifest(await finalize(out));
    expect(manifest.metrics.peakRssBytes).toBe(1.5 * 1024 ** 3);
    const elapsedMs = manifest.metrics.elapsedMs as number;
    expect(elapsedMs).toBeGreaterThan(0);
    expect(elapsedMs).toBeLessThanOrEqual(Date.now() - Date.parse(plan.createdAt));
    const phases = manifest.metrics.phasesMs as Record<string, number>;
    expect(phases.validateMs).toBeGreaterThanOrEqual(0);
    for (const phase of ['acquireMs', 'deriveMs', 'renderMs', 'uploadMs']) expect(phases[phase]).toBe(workerMetrics.reduce((sum, worker) => sum + worker.phasesMs[phase], 0));
    expect(phases.packMs).toBeGreaterThanOrEqual(workerMetrics.reduce((sum, worker) => sum + worker.phasesMs.packMs, 0));
  });

  it('keeps regional model-level lift builds identical while omitting dark-hour acquisition', async () => {
    const regional: ProductDefinition = {
      ...product,
      modelId: 'regional-fixture', id: 'regional-fixture-recipe',
      coverageId: 'regional-fixture-coverage', bounds: [-2, -2, 2, 2],
      grid: { kind: 'regular-latlon', width: 3, height: 3, earthRadiusM: 6371229, lon0: -2, lat0: 2, dx: 2, dy: -2, wrapLongitude: false },
      frameHours: [2, 8, 14, 22], layers: ['usable-lift-msl', 'usable-lift-agl', 'sfc-temp-c'],
      capabilities: { verticalCoordinate: 'model-levels', maxVerticalLevels: 3, daylightFrames: 'regional-daylight' }
    };
    const regionalMask: CoverageMask = {
      grid: regional.grid, bounds: regional.bounds, maxZoom: 0,
      output: Uint8Array.of(255, 1), halo: new Uint8Array(2), tiles: Uint8Array.of(1)
    };
    const acquire = vi.fn();
    const provider = syntheticProvider(regional.grid, { id: regional.source.configurationId, intervalHours: regional.intervalHours, modelLevels: true, edit(frame, hour) {
      acquire(hour);
      for (let index = 0; index < frame.activeIndices.length; index++) frame.temp2mK[index] += hour * 0.25 + frame.activeIndices[index] * 0.05;
      delete frame.precipitationMmPerHour;
      delete frame.missing.precipitation;
      delete frame.intervals.precipitationWindow;
      delete frame.intervals.precipitationSourceWindow;
    } });
    const root = await temp.dir('av-parallel-test-'), localOut = join(root, 'local'), parallelOut = join(root, 'parallel');
    const inputs = { cycle: CYCLE, product: regional, mask: regionalMask, provider };
    const local = await readManifest(await buildForecast({ ...inputs, out: localOut, wholeDomain: await syntheticWholeDomain(localOut, regional), numericWind: true }));
    expect(acquire.mock.calls.map(([hour]) => hour)).toEqual([8, 14]);
    acquire.mockClear();
    const regionalPlan = await createBuildPlan({ ...inputs, out: parallelOut, shards: 2, wholeDomain: await syntheticWholeDomain(parallelOut, regional), numericWind: true });
    expect(regionalPlan.groups).toEqual([[8], [14]]);
    expect(acquire).not.toHaveBeenCalled();
    await Promise.all(regionalPlan.groups.map((_, shard) => buildShard({ ...inputs, plan: regionalPlan, shard, out: parallelOut })));
    const parallel = await readManifest(await finalizeBuild({ ...inputs, plan: regionalPlan, out: parallelOut }));
    expect(acquire.mock.calls.map(([hour]) => hour).sort((a, b) => a - b)).toEqual([8, 14]);
    expect(local.frames.map(frame => frame.id)).toEqual(['f008', 'f014']);
    expect(parallel.frames).toEqual(local.frames);
    expect(parallel.layers).toEqual(regional.layers);
    expect(parallel.descriptors).toEqual(local.descriptors);
    expect(parallel.method).toEqual(local.method);
    expect(parallel.surfaces.find(s => s.kind === 'fine')!.samples.channelCount).toBe(4);
    expect(parallel.surfaces.find(s => s.kind === 'native')!.samples.channelCount).toBe(2);
    expect(parallel.surfaces[0].samples.shards.map(shard => shard.sha256)).toEqual(local.surfaces[0].samples.shards.map(shard => shard.sha256));
    expect(parallel.artifacts.map(({ layer, frame }) => ({ layer, frame }))).toEqual(local.artifacts.map(({ layer, frame }) => ({ layer, frame })));
  }, 60_000);

  it('refuses to finalize when an expected group receipt is missing', async () => {
    const out = await copyCompleted(), onValidated = vi.fn();
    await rm(receiptPath(out, 1));
    await expect(finalize(out, onValidated)).rejects.toThrow();
    expect(onValidated).not.toHaveBeenCalled();
    await expect(readFile(manifestPath(out))).rejects.toThrow();
  });

  it('rejects a completed receipt from another build', async () => {
    const out = await copyCompleted();
    await mutateReceipt(out, 0, receipt => { receipt.planHash = '0'.repeat(64); });
    await expect(finalize(out)).rejects.toThrow();
    await expect(readFile(manifestPath(out))).rejects.toThrow();
  });

  it('rejects a repeated receipt instead of accepting duplicate hours as completion', async () => {
    const out = await copyCompleted();
    await writeFile(receiptPath(out, 1), await readFile(receiptPath(out, 0)));
    await expect(finalize(out)).rejects.toThrow();
    await expect(readFile(manifestPath(out))).rejects.toThrow();
  });

  it('rejects an extra downloaded shard instead of silently mixing attempts', async () => {
    const out = await copyCompleted();
    await cp(dirname(receiptPath(out, 0)), join(out, 'shards', '2'), { recursive: true });
    await expect(finalize(out)).rejects.toThrow();
    await expect(readFile(manifestPath(out))).rejects.toThrow();
  });

  it('rejects altered map-data bytes before handing a build to publication', async () => {
    const out = await copyCompleted(), onValidated = vi.fn();
    const path = join(out, 'builds', product.modelId, plan.buildId, 'map-data', 'f002', 'wind-0.bin');
    const bytes = await readFile(path);
    bytes[bytes.length - 1] ^= 1;
    await writeFile(path, bytes);
    await expect(finalize(out, onValidated)).rejects.toThrow();
    expect(onValidated).not.toHaveBeenCalled();
    await expect(readFile(manifestPath(out))).rejects.toThrow();
  });

  it('rejects a truncated partial sample pack instead of filling missing channels with zero', async () => {
    const out = await copyCompleted();
    const receipt = JSON.parse(await readFile(receiptPath(out, 0), 'utf8')) as { surfaces: { shards: { key: string }[] }[] };
    const path = localPath(out, receipt.surfaces[0].shards[0].key), bytes = await readFile(path);
    await writeFile(path, bytes.subarray(0, bytes.length - 5));
    await expect(finalize(out)).rejects.toThrow();
    await expect(readFile(manifestPath(out))).rejects.toThrow();
  });

  it('binds the plan to the current recipe and coverage before opening a provider', async () => {
    const out = await copyPlan(), provider = fixtureProvider();
    const changed = { ...plan, recipe: { ...plan.recipe, hash: '0'.repeat(64) } };
    await expect(buildShard({ plan: changed, shard: 0, out, product, mask, provider: provider.provider })).rejects.toThrow();
    const changedMask = { ...mask, output: new Uint8Array(mask.output) };
    changedMask.output[0] ^= 1;
    await expect(buildShard({ plan, shard: 0, out, product, mask: changedMask, provider: provider.provider })).rejects.toThrow();
    expect(provider.open).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'output path', extra: { out: '/untrusted-plan-output' } },
    { name: 'science options', extra: { deriveOptions: { daylightOnly: false, sinkRateMps: 0 } } }
  ])('rejects a serialized plan that tries to override $name', async ({ extra }) => {
    const out = await temp.dir('av-parallel-test-'), provider = fixtureProvider();
    const changed = { ...plan, ...extra };
    await expect(buildShard({ plan: changed, shard: 0, out, product, mask, provider: provider.provider })).rejects.toThrow(/plan/);
    expect(provider.open).not.toHaveBeenCalled();
    expect(await readdir(out)).toEqual([]);
  });

  it('rejects an expired plan before opening a provider', async () => {
    const out = await temp.dir('av-parallel-test-'), provider = fixtureProvider(), elapsedMs = BUILD_BUDGETS.elapsedMs;
    const createdAt = new Date(Date.now() - elapsedMs - 1000).toISOString();
    const deadlineAt = new Date(Date.parse(createdAt) + elapsedMs).toISOString();
    const changed = { ...plan, createdAt, deadlineAt, buildId: `${createdAt.replace(/[-:]/g, '').slice(0, 15)}Z-${plan.buildId.split('Z-')[1]}` };
    await expect(buildShard({ plan: changed, shard: 0, out, product, mask, provider: provider.provider })).rejects.toThrow(/elapsed-time budget/);
    expect(provider.open).not.toHaveBeenCalled();
    expect(await readdir(out)).toEqual([]);
  });

  it.each([false, true])('does not complete a failed shard (cancelled=%s)', async cancelled => {
    const out = await copyPlan(), abort = cancelled ? new AbortController() : undefined;
    const provider = fixtureProvider({ failHour: 2, abort });
    await expect(buildShard({ plan, shard: 0, out, product, mask, provider: provider.provider, signal: abort?.signal })).rejects.toThrow();
    expect(provider.close).toHaveBeenCalledOnce();
    await expect(readFile(receiptPath(out, 0))).rejects.toThrow();
    await expect(finalize(out)).rejects.toThrow();
    await expect(readFile(manifestPath(out))).rejects.toThrow();
  });

  it('rejects provider cycle drift rather than mixing model runs', async () => {
    const out = await copyPlan(), provider = fixtureProvider({ returnedCycle: '2026-06-21T06:00:00.000Z' });
    await expect(buildShard({ plan, shard: 0, out, product, mask, provider: provider.provider })).rejects.toThrow();
    expect(provider.acquire).not.toHaveBeenCalled();
    expect(provider.close).toHaveBeenCalledOnce();
    await expect(readFile(receiptPath(out, 0))).rejects.toThrow();
  });

  it('does not overwrite a complete shard on an accidental retry', async () => {
    const out = await copyCompleted(), before = await readFile(receiptPath(out, 0));
    const provider = fixtureProvider();
    await expect(buildShard({ plan, shard: 0, out, product, mask, provider: provider.provider })).rejects.toThrow();
    expect(await readFile(receiptPath(out, 0))).toEqual(before);
    expect(provider.open).not.toHaveBeenCalled();
  });

  it('rejects groups outside the planned product before acquisition', async () => {
    const out = await temp.dir('av-parallel-test-'), provider = fixtureProvider();
    for (const groups of [[[2, 4], [4, 8]], [[2, 4], [6]], [[2, 4], [6, 10]]]) {
      await expect(buildShard({ plan: { ...plan, groups }, shard: 0, out, product, mask, provider: provider.provider })).rejects.toThrow();
    }
    expect(provider.open).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5, MAX_FORECAST_SHARDS + 1])('rejects an unbounded or invalid shard count %s before acquisition', async shards => {
    const out = await temp.dir('av-parallel-test-'), provider = fixtureProvider();
    await expect(createBuildPlan({ out, cycle: CYCLE, product, mask, provider: provider.provider, shards })).rejects.toThrow();
    expect(provider.open).not.toHaveBeenCalled();
  });

  it.each([undefined, '', 'invalid-cycle'])('requires an explicit resolved cycle (%s)', async cycle => {
    const out = await temp.dir('av-parallel-test-'), provider = fixtureProvider();
    await expect(createBuildPlan({ out, cycle: cycle as string, product, mask, provider: provider.provider })).rejects.toThrow(/resolved forecast cycle/);
    expect(provider.open).not.toHaveBeenCalled();
    expect(await readdir(out)).toEqual([]);
  });

});

describe('runs with empty layers', () => {
  // Every longitude at 45° N: each hour has dark and lit cells. Hour 56 meets the published model's horizon.
  const grid = { ...product.grid, lat0: 46 };
  const configured: ProductDefinition = { ...product, modelId: 'gfs', bounds: [-180, 44, 180, 46], grid, frameHours: [2, 56] };
  const partlyDark: CoverageMask = { ...mask, grid, bounds: configured.bounds };
  const hour = Math.floor(Date.now() / HOUR_MS) * HOUR_MS, store = publicationStore(), authority = testAuthority();
  const maskHeatFlux = (hours: readonly number[]) => (frame: IsobaricFrame, hour: number) => {
    if (!hours.includes(hour)) return;
    frame.missing.sensibleHeatFlux.fill(1);
    frame.missing.latentHeatFlux.fill(1);
  };

  async function publishRun(cycleOffsetHours: number, edit?: (frame: IsobaricFrame, hour: number) => void) {
    const out = await temp.dir('av-parallel-blank-'), cycle = new Date(hour + cycleOffsetHours * HOUR_MS).toISOString();
    const provider = syntheticProvider(grid, { id: configured.source.configurationId, intervalHours: configured.intervalHours, edit });
    const inputs = { cycle, product: configured, mask: partlyDark, provider };
    const runPlan = await createBuildPlan({ ...inputs, out, store, shards: 2, wholeDomain: await syntheticWholeDomain(out, configured), numericWind: true });
    await Promise.all(runPlan.groups.map((_, shard) => buildShard({ ...inputs, plan: runPlan, shard, out, store })));
    const receipts = await Promise.all(runPlan.groups.map(async (_, shard) => JSON.parse(await readFile(join(out, 'shards', String(shard), 'receipt.json'), 'utf8'))));
    const lift = receipts.flatMap(receipt => Object.values(receipt.metrics.frames as Record<string, Record<string, { valid: number; noLift: number; unavailable: number }>>).map(frame => frame['usable-lift-msl']));
    const finalized = finalizeBuild({ ...inputs, plan: runPlan, out, store, onValidated: result => publish(store, out, result.manifest, { authority, validated: result, publishNumericWind: true }) });
    return { lift, finalized, buildId: runPlan.buildId };
  }
  const live = async () => (await readPointer(store, 'gfs')).pointer?.latestBuildId;

  it('publishes a run without rain and counts its empty frames', async () => {
    const rain = await publishRun(-3, frame => frame.missing.precipitation!.fill(1));
    expect((await readManifest(await rain.finalized)).metrics.emptyLayers).toEqual({ 'precip-rate': { empty: 2, frames: 2 } });
    expect(await live()).toBe(rain.buildId);
  }, 120_000);

  it('keeps the live build when heat flux is missing in every hour, and publishes a run with one blank hour', async () => {
    const healthy = await publishRun(-2);
    expect((await readManifest(await healthy.finalized)).metrics.emptyLayers).toBeUndefined();
    expect(healthy.lift.every(summary => summary.valid > 0 && summary.noLift > 0)).toBe(true);
    expect(await live()).toBe(healthy.buildId);

    const blank = await publishRun(-1, maskHeatFlux(configured.frameHours));
    await expect(blank.finalized).rejects.toThrow('Forecast run has no valid usable-lift-msl, usable-lift-agl cell in any map hour');
    expect(blank.lift.every(summary => summary.valid === 0 && summary.noLift > 0 && summary.unavailable > 0)).toBe(true);
    expect(await live()).toBe(healthy.buildId);

    const oneBlankHour = await publishRun(0, maskHeatFlux([2]));
    expect((await readManifest(await oneBlankHour.finalized)).metrics.emptyLayers).toEqual({ 'usable-lift-msl': { empty: 1, frames: 2 }, 'usable-lift-agl': { empty: 1, frames: 2 } });
    expect(oneBlankHour.lift.map(summary => summary.valid > 0)).toEqual([false, true]);
    expect(await live()).toBe(oneBlankHour.buildId);
  }, 120_000);
});
