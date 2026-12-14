import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type CoverageMask, type ManifestV5, type ProductDefinition, MAX_FORECAST_SHARDS } from '@av/contracts';
import { syntheticWholeDomain } from '../../../scripts/fixtures/whole-domain.js';
import { syntheticProvider } from '../../../scripts/fixtures/normalized-provider.js';
import { buildForecast } from './build.js';
import { BUILD_BUDGETS } from './capacity.js';
import { buildShard, createBuildPlan, finalizeBuild, type BuildPlan } from './parallel.js';
import { assertValidatedBuild, validateBuild } from './validate.js';
import { localPath } from './local-file.js';
import { CYCLE, cleanupTemporaryRoots, fixtureProvider, mask, product, readManifest, temporaryRoot, tilePixels } from '../parallel-fixtures.js';

// Keep real rasterization, encoding and archive validation, without starting workers for one tile.
vi.mock('./raster-pool.js', async importOriginal => ({
  ...await importOriginal<typeof import('./raster-pool.js')>(),
  rasterWorkerCount: () => 0
}));
vi.mock('./terrain/reader.js', () => ({ createTerrainReader: async () => ({
  close() {},
  async sample(lat: number, lon: number) { return { elevationM: 200 + lat + 50 * lon, source: 'dem' as const }; },
  stats: () => ({ requests: 1, bytesRead: 100, decodedPixels: 4, outputPixels: 100, cacheHits: 0 })
}) }));

afterEach(async () => {
  vi.unstubAllEnvs();
  await cleanupTemporaryRoots();
});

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

  async function copyCompleted(): Promise<string> {
    const out = await temporaryRoot();
    await cp(shardRoot, out, { recursive: true });
    return out;
  }
  async function copyPlan(): Promise<string> {
    const out = await copyCompleted();
    await Promise.all(['shards', 'builds'].map(name => rm(join(out, name), { recursive: true, force: true })));
    return out;
  }
  const manifestPath = (out: string) => join(out, 'builds', product.modelId, plan.buildId, 'manifest.json');
  const receiptPath = (out: string, shard: number) => join(out, relative(shardRoot, receipts[shard]));
  async function mutateReceipt(out: string, shard: number, change: (receipt: Record<string, unknown>) => void) {
    const path = receiptPath(out, shard), receipt = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
    change(receipt);
    await writeFile(path, JSON.stringify(receipt));
  }
  const finalize = (out: string, onValidated?: Parameters<typeof finalizeBuild>[0]['onValidated']) =>
    finalizeBuild({ plan, out, product, mask, provider: source.provider, onValidated });

  it('reproduces serial sample bytes and tile pixels after isolated workers transfer their artifacts', async () => {
    vi.stubEnv('PMTILES_BIN', '/unused/finalizer-must-not-run-the-archive-builder');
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
    expect(manifest.artifacts.map(({ layer, frame }) => ({ layer, frame }))).toEqual(serial.artifacts.map(({ layer, frame }) => ({ layer, frame })));
    for (let index = 0; index < manifest.artifacts.length; index++) {
      expect(await tilePixels(out, manifest.artifacts[index])).toEqual(await tilePixels(serialRoot, serial.artifacts[index]));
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
    const root = await temporaryRoot(), localOut = join(root, 'local'), parallelOut = join(root, 'parallel');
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
    const out = await temporaryRoot(), provider = fixtureProvider();
    const changed = { ...plan, ...extra };
    await expect(buildShard({ plan: changed, shard: 0, out, product, mask, provider: provider.provider })).rejects.toThrow(/plan/);
    expect(provider.open).not.toHaveBeenCalled();
    expect(await readdir(out)).toEqual([]);
  });

  it('rejects an expired plan before opening a provider', async () => {
    const out = await temporaryRoot(), provider = fixtureProvider(), elapsedMs = BUILD_BUDGETS.elapsedMs;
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
    const out = await temporaryRoot(), provider = fixtureProvider();
    for (const groups of [[[2, 4], [4, 8]], [[2, 4], [6]], [[2, 4], [6, 10]]]) {
      await expect(buildShard({ plan: { ...plan, groups }, shard: 0, out, product, mask, provider: provider.provider })).rejects.toThrow();
    }
    expect(provider.open).not.toHaveBeenCalled();
  });

  it('assigns the extra hour to the early group and preserves forecast order', async () => {
    const hours = [1, 2, 3, 4, 5, 6, 7, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24];
    const configured = { ...product, frameHours: hours, intervalHours: 1 };
    const out = await temporaryRoot(), source = fixtureProvider();
    const planned = await createBuildPlan({ out, cycle: CYCLE, product: configured, mask, provider: source.provider, shards: 4, wholeDomain: await syntheticWholeDomain(out, configured), numericWind: true });
    expect(planned.groups).toEqual([[1, 2, 3, 4, 5], [6, 7, 15, 16], [17, 18, 19, 20], [21, 22, 23, 24]]);
    expect(planned.groups.flat()).toEqual(hours);
    expect(source.open).not.toHaveBeenCalled();
  });

  it.each([
    { hours: [1, 2, 3, 4, 5, 6], shards: 3 },
    { hours: [1, 9, 10, 11, 12, 17, 18], shards: 4 },
    { hours: [1, 2, 3, 4], shards: 8 }
  ])('partitions the configured timeline with shard target $shards', async ({ hours, shards }) => {
    const configured = { ...product, frameHours: hours, intervalHours: 1, execution: { ...product.execution, shards } };
    const out = await temporaryRoot(), source = fixtureProvider();
    const planned = await createBuildPlan({ out, cycle: CYCLE, product: configured, mask, provider: source.provider, wholeDomain: await syntheticWholeDomain(out, configured), numericWind: true });
    expect(planned.groups).toHaveLength(Math.min(shards, hours.length));
    expect(planned.groups.flat()).toEqual(hours);
    const sizes = planned.groups.map(group => group.length);
    expect(Math.min(...sizes)).toBeGreaterThan(0);
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
    expect(source.open).not.toHaveBeenCalled();
  });

  it.each([
    { hours: [1, 2, 3, 6, 9, 12, 15, 18], mapEndHour: 3, tail: 2, shards: 6, groups: [[1], [2], [3], [6, 9], [12, 15], [18]] },
    { hours: [1, 2, 3, 6, 9, 12, 15, 18], mapEndHour: 6, tail: 4, shards: 3, groups: [[1, 2], [3, 6], [9, 12, 15, 18]] },
    { hours: [1, 2, 3, 6, 9, 12, 15, 18], mapEndHour: 2, tail: 4, shards: 3, groups: [[1, 2], [3, 6, 9, 12], [15, 18]] },
    { hours: [1, 2, 3, 6], mapEndHour: 6, tail: 3, shards: 2, groups: [[1, 2], [3, 6]] }
  ])('partitions map frames by the target and the tail by its own size: $groups', async ({ hours, mapEndHour, tail, shards, groups }) => {
    const configured = { ...product, frameHours: hours, intervalHours: 1, mapEndHour, tailFramesPerShard: tail, execution: { ...product.execution, shards } };
    const out = await temporaryRoot(), source = fixtureProvider();
    const planned = await createBuildPlan({ out, cycle: CYCLE, product: configured, mask, provider: source.provider, wholeDomain: await syntheticWholeDomain(out, configured), numericWind: true });
    expect(planned.groups).toEqual(groups);
    expect(source.open).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5, MAX_FORECAST_SHARDS + 1])('rejects an unbounded or invalid shard count %s before acquisition', async shards => {
    const out = await temporaryRoot(), provider = fixtureProvider();
    await expect(createBuildPlan({ out, cycle: CYCLE, product, mask, provider: provider.provider, shards })).rejects.toThrow();
    expect(provider.open).not.toHaveBeenCalled();
  });

  it.each([undefined, '', 'invalid-cycle'])('requires an explicit resolved cycle (%s)', async cycle => {
    const out = await temporaryRoot(), provider = fixtureProvider();
    await expect(createBuildPlan({ out, cycle: cycle as string, product, mask, provider: provider.provider })).rejects.toThrow(/resolved forecast cycle/);
    expect(provider.open).not.toHaveBeenCalled();
    expect(await readdir(out)).toEqual([]);
  });

});
