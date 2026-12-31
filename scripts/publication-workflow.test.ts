import { ApiClient, ApiError } from '@av/client';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { getProduct, MODEL_IDS } from '@av/contracts/models';
import { canonicalGridJson, createSparseCoverage, decodeSparseCoverage, encodePagedSparseCoverage, readerDigest, encodeSparseCoverage, MANIFEST_FORMAT_CAPABILITY, expectedTiles, manifestV5Schema, type ManifestV5, type ModelPointer } from '@av/contracts';
import { fixtureManifestV5 } from '~tests/forecast-fixture.js';
import { deferred } from '~tests/client-fetch.js';
import { waitFor } from '~tests/wait-for.js';
import type { BuildPlan } from '../apps/batch/src/parallel.js';
import { BUILD_BUDGETS } from '../apps/batch/src/capacity.js';
import { localPath } from '../apps/batch/src/local-file.js';
import { verifyObjectReceipts } from '../apps/batch/src/immutable-upload.js';
import { privateUpstreamPrefix, sourceCycleParts, sourceModelId } from '../apps/batch/src/source.js';
const fake = vi.hoisted(() => ({ pinnedRun: undefined as undefined | (() => Promise<unknown>), discover: vi.fn(), pointer: vi.fn(), rollback: vi.fn(), probe: vi.fn(), publish: vi.fn(), cleanup: vi.fn(), mkdir: vi.fn(), gh: vi.fn(), write: vi.fn(), directories: vi.fn(), readLocal: vi.fn(), identity: vi.fn(), plan: vi.fn(), readPlan: vi.fn(), shard: vi.fn(), finalize: vi.fn(), storage: vi.fn(), verifyServing: vi.fn(), fineCoverage: vi.fn(), loadCoverage: vi.fn(), acquisitionSupport: vi.fn(), terrain: vi.fn(), terrainReference: vi.fn(), verifyReceipts: vi.fn(), verifyDependencies: vi.fn(), stageControl: vi.fn(), health: vi.fn() }));
const warm = vi.hoisted(() => vi.fn());
vi.mock('../apps/batch/src/split-grib/acquire.js', () => ({ createSplitGribAcquisitionSession: warm }));
vi.mock('./forecast-control.js', async importOriginal => ({
  ...await importOriginal<typeof import('./forecast-control.js')>(),
  downloadForecastControlReceipts: fake.stageControl,
  completeForecastControlShard: async (_store: unknown, _plan: unknown, _shard: unknown, _path: unknown, build: () => Promise<string>) => { await build(); }
}));
vi.mock('./smoke-api.js', async importOriginal => ({ ...await importOriginal<typeof import('./smoke-api.js')>(), verifyPublishedForecast: fake.verifyServing, probeApi: fake.probe, apiHealth: fake.health }));
vi.mock('../apps/batch/src/parallel.js', async importOriginal => ({ shardStorage: (await importOriginal<typeof import('../apps/batch/src/parallel.js')>()).shardStorage, createForecastPlan: fake.plan, readBuildPlan: fake.readPlan, buildForecastShard: fake.shard, finalizeForecastBuild: fake.finalize, verifyBuildReceipts: fake.verifyReceipts }));
vi.mock('../apps/batch/src/providers.js', async () => {
  const { sourceCycle } = await import('../apps/batch/src/source.js');
  return { getForecastProvider: () => ({ async resolveCycle({ cycle, ...options }: { cycle?: string }) {
    return sourceCycle(cycle || (await fake.discover(options)).cycle, Array.from({ length: 24 }, (_, hour) => hour)).replace('.000Z', 'Z');
  }, ...(fake.pinnedRun ? { resolveRun: fake.pinnedRun } : {}) }) };
});
vi.mock('../apps/batch/src/publication.js', async importOriginal => ({ ...await importOriginal<typeof import('../apps/batch/src/publication.js')>(), publish: fake.publish, rollback: fake.rollback, cleanup: fake.cleanup, readPointer: fake.pointer, verifyV5Dependencies: fake.verifyDependencies }));
vi.mock('../apps/batch/src/local-file.js', async importOriginal => ({ ...await importOriginal<typeof import('../apps/batch/src/local-file.js')>(), readLocalFile: fake.readLocal }));
vi.mock('../apps/batch/src/identity.js', async importOriginal => ({ ...await importOriginal<typeof import('../apps/batch/src/identity.js')>(), buildIdentity: fake.identity }));
vi.mock('../apps/batch/src/storage.js', async importOriginal => ({ ...await importOriginal<typeof import('../apps/batch/src/storage.js')>(), r2Storage: fake.storage }));
vi.mock('../apps/batch/src/coverage.js', async importOriginal => ({ ...await importOriginal<typeof import('../apps/batch/src/coverage.js')>(), loadCoverage: fake.loadCoverage }));
vi.mock('../apps/batch/src/whole-domain/coverage.js', async importOriginal => ({ ...await importOriginal<typeof import('../apps/batch/src/whole-domain/coverage.js')>(), loadBundledFineCoverage: fake.fineCoverage, acquisitionSupport: fake.acquisitionSupport }));
vi.mock('../apps/batch/src/whole-domain/terrain.js', () => ({ ensureWholeDomainTerrain: fake.terrain, ensureWholeDomainTerrainReference: fake.terrainReference, TERRAIN_PREPARATION_MS: 90 * 60_000 }));
vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util');
  return { execFile: Object.assign(vi.fn(), { [promisify.custom]: fake.gh }) };
});
vi.mock('node:fs/promises', () => ({ writeFile: fake.write, mkdir: fake.mkdir, readdir: fake.directories,
  stat: async (path: string) => { await fake.readLocal(path); return { isFile: () => true }; } }));
import { resumePublication, assertV5ResumeIdentity, forecastArtifactRevision, downloadForecastArtifact, planForecast, prepareForecastTerrain, runForecastShard, finalizeAndPublish, publicationWorkflow, servesRevision } from './publication-workflow.js';
import { ServingSlow } from './smoke-api.js';
import { runOperation } from './operations.js';
const revision = 'a'.repeat(40);
const healthy = (gfs?: string) => ({ ok: true, capabilities: [MANIFEST_FORMAT_CAPABILITY], readers: gfs ? { gfs } : {} });
let defaultReaders: Record<string, string> | undefined;
const healthyAll = async () => ({
  ok: true,
  capabilities: [MANIFEST_FORMAT_CAPABILITY],
  readers: defaultReaders ??= Object.fromEntries(await Promise.all(MODEL_IDS.map(async model => [model, await readerDigest(getProduct(model)!)] as const)))
});
const catalogRef = { key: `terrain/catalogs/${'c'.repeat(64)}.json`, sha256: 'c'.repeat(64), bytes: 100 };
const F = 'output/failure.json', B = 'output/builds/gfs/build/';
let manifest: ManifestV5, cached: ManifestV5 | undefined;
beforeEach(() => {
  fake.health.mockReset().mockImplementation(healthyAll);
  vi.clearAllMocks();
  for (const [key, value] of Object.entries({ GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_WORKFLOW_REF: 'owner/repo/.github/workflows/forecast.yml@refs/heads/main', GITHUB_RUN_ID: '123', TARGET_ENV: 'staging', GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: 'owner/repo', GITHUB_SHA: revision, MODEL: 'gfs', API_BASE_URL: 'https://api.example', CYCLE: '', RESUME_RUN_ID: '100', ALLOW_SAME_CYCLE: 'false', AV_NUMERIC_WIND: 'true', TERRAIN_INPUTS: '', TERRAIN_CATALOG_REF: JSON.stringify(catalogRef) })) vi.stubEnv(key, value);
  manifest = structuredClone(cached ??= v5ResumeFixture().manifest);
  fake.storage.mockReturnValue({});
  fake.write.mockResolvedValue(undefined);
  fake.fineCoverage.mockResolvedValue({ mask: { coverage: { fixture: true } }, descriptor: { gridHash: 'g'.repeat(64) }, bytes: Uint8Array.of(1) });
  fake.loadCoverage.mockResolvedValue({ fixture: true });
  fake.acquisitionSupport.mockReturnValue({ required: new Uint8Array(1), active: Uint32Array.of(0) });
  fake.terrain.mockResolvedValue({ key: 'terrain/prepared/fixture/manifest.json' });
  fake.terrainReference.mockResolvedValue({ key: 'terrain/prepared/reference/fixture/manifest.json' });
  fake.plan.mockResolvedValue({ model: 'gfs', cycle: manifest.cycle, groups: [[1, 2], [3, 4], [5, 6], [7, 8]] });
  fake.readPlan.mockResolvedValue({ model: 'gfs', buildId: manifest.buildId, createdAt: new Date().toISOString(), deadlineAt: new Date(Date.now() + BUILD_BUDGETS.elapsedMs).toISOString() });
  fake.verifyServing.mockResolvedValue(undefined);
  fake.shard.mockResolvedValue('output/shards/0/receipt.json');
  fake.finalize.mockImplementation(async (_plan, { onValidated }) => {
    await onValidated({ root: 'output', manifest, hash: 'a'.repeat(64) }, `${B}manifest.json`);
    return 'manifest.json';
  });
  fake.discover.mockResolvedValue({ cycle: manifest.cycle });
  fake.pointer.mockResolvedValue({ pointer: null });
  fake.gh.mockResolvedValue({ stdout: revision + '\n' });
  fake.publish.mockResolvedValue(undefined);
  fake.cleanup.mockResolvedValue(3);
  fake.directories.mockResolvedValue([{ name: manifest.buildId, isDirectory: () => true }]);
  fake.readLocal.mockImplementation(async () => Buffer.from(JSON.stringify(manifest)));
  fake.identity.mockImplementation(async () => ({ recipe: { hash: manifest.recipe.hash } }));
});

const quiet = (level: 'log' | 'error' | 'warn') => vi.spyOn(console, level).mockImplementation(() => {});
const none = (...calls: Mock[]) => { for (const call of calls) expect(call).not.toHaveBeenCalled(); };
const wrote = (path: string, text: string) => expect(fake.write).toHaveBeenCalledWith(path, expect.stringContaining(text));
function manualClock(initialMs: number) {
  let currentMs = initialMs;
  const timers: { at: number; controller: AbortController }[] = [];
  const expire = () => {
    for (let i = timers.length - 1; i >= 0; i--) {
      if (timers[i]!.at <= currentMs) {
        const [{ controller }] = timers.splice(i, 1);
        controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
      }
    }
  };
  return {
    now: () => currentMs,
    timeout: (ms: number) => {
      const controller = new AbortController();
      timers.push({ at: currentMs + ms, controller });
      expire();
      return controller.signal;
    },
    advance(ms: number) {
      currentMs += ms;
      expire();
    }
  };
}
const sigterm = () => { process.emit('SIGTERM'); };
const sha = (stdout: string) => ({ stdout });
const validated = (built: ManifestV5) => fake.finalize.mockImplementationOnce(async (_plan, { onValidated }) => {
  await onValidated({ root: 'output', manifest: built, hash: 'a'.repeat(64) }, `${B}manifest.json`);
  return 'manifest.json';
});
const serve = (files: Map<string, Buffer>) => fake.readLocal.mockImplementation(async (path: string) => files.get(path) ?? files.get(resolve(path))
  ?? Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' })));
const retainedPointer = (cycles: string[], model = 'gfs'): ModelPointer => ({
  version: 1, model, latestBuildId: 'build-0',
  retained: cycles.map((cycle, i) => ({ buildId: `build-${i}`, manifestKey: `builds/${model}/build-${i}/manifest.json`, cycle, expiresAt: '2020-01-01T00:00:00Z' }))
});
const published = (m: ManifestV5, cycle = m.cycle) => ({ version: 1, model: m.model, latestBuildId: m.buildId,
  retained: [{ buildId: m.buildId, cycle, expiresAt: m.expiresAt, manifestKey: `builds/${m.model}/${m.buildId}/manifest.json` }] });

/** One refusal: arrange the fakes, expect the run to reject, then check what was written, never called, or called once. */
type Refusal = { name: string; arrange: () => unknown; error?: string | RegExp | Error; writes?: [string, string][];
  idle?: Mock[]; once?: Mock[]; silent?: boolean; then?: () => void };
async function refuses(run: () => Promise<unknown>, { arrange, error, writes = [], idle = [], once = [], silent, then }: Refusal) {
  const before = process.listenerCount('SIGTERM'), log = quiet('log');
  arrange();
  if (error instanceof Error) await expect(run()).rejects.toBe(error);
  else await expect(run()).rejects.toThrow(error);
  for (const [path, text] of writes) wrote(path, text);
  none(...idle, ...(silent ? [log as unknown as Mock] : []));
  for (const call of once) expect(call).toHaveBeenCalledOnce();
  then?.();
  expect(process.listenerCount('SIGTERM')).toBe(before);
}

it.each([
  ['repository_dispatch', false], ['workflow_dispatch', false], ['workflow_dispatch', true]
] as const)('skips a published cycle before any writes (%s, explicit %s)', async (event, explicit) => {
  vi.stubEnv('GITHUB_EVENT_NAME', event);
  if (explicit) vi.stubEnv('CYCLE', manifest.cycle);
  fake.pointer.mockResolvedValue({ pointer: retainedPointer([manifest.cycle]) });
  const log = quiet('log');
  await expect(planForecast()).resolves.toBeNull();
  expect(fake.pointer).toHaveBeenCalledWith({}, 'gfs', expect.any(AbortSignal));
  expect(log).toHaveBeenCalledWith(expect.stringContaining('No new build was produced'));
  none(fake.plan, fake.publish, fake.cleanup, fake.verifyServing, fake.write, fake.health);
  if (explicit) none(fake.discover);
});
const planFresh = () => planForecast(undefined, Date.parse(manifest.cycle) + 3_600_000);
it.each(['repository_dispatch', 'workflow_dispatch'])('permits an intentional same-cycle replacement for %s', async event => {
  vi.stubEnv('GITHUB_EVENT_NAME', event); vi.stubEnv('ALLOW_SAME_CYCLE', 'true'); vi.stubEnv('CYCLE', manifest.cycle);
  fake.pointer.mockResolvedValue({ pointer: retainedPointer([manifest.cycle]) });
  await planFresh();
  expect(fake.discover).not.toHaveBeenCalled();
  expect(fake.plan).toHaveBeenCalledWith('gfs', expect.objectContaining({ cycle: manifest.cycle.replace('.000Z', 'Z') }));
  await finalizeAndPublish();
  expect(fake.publish).toHaveBeenCalledWith({}, 'output', manifest, expect.objectContaining({ allowSameCycle: true }));
});
it.each([null, retainedPointer(['2026-10-29T18:00:00Z'])])('plans a discovered new cycle once using the inventory cache', async pointer => {
  fake.pointer.mockResolvedValue({ pointer });
  await expect(planFresh()).resolves.toEqual({ model: 'gfs', cycle: manifest.cycle, groups: [[1, 2], [3, 4], [5, 6], [7, 8]] });
  expect(fake.discover).toHaveBeenCalledExactlyOnceWith({ cacheDir: '.cache/gfs', signal: expect.any(AbortSignal) });
  expect(fake.pointer).toHaveBeenCalledWith({}, 'gfs', expect.any(AbortSignal));
  expect(fake.plan).toHaveBeenCalledWith('gfs', { out: 'output', cycle: manifest.cycle.replace('.000Z', 'Z'), signal: expect.any(AbortSignal), store: {}, numericWind: true, wholeDomain: { catalogRef, storage: {}, cacheOnly: true } });
});
it.each([undefined, '2026-10-29T18:00:00Z'])('plans a pinned regional run with its forcing cycle %s and forcing model', async forcingCycle => {
  const sourcePin = { key: 'upstream/gfs/ready.json', bytes: 1, sha256: 'a'.repeat(64) };
  const forcingModel = forcingCycle ? 'icon-eu' : undefined;
  fake.pinnedRun = async () => ({ cycle: manifest.cycle, sourcePin, ...(forcingCycle ? { forcingCycle } : {}), ...(forcingModel ? { forcingModel } : {}) });
  try {
    fake.pointer.mockResolvedValue({ pointer: null });
    await planFresh();
    const options = fake.plan.mock.calls[0]![1];
    expect(options).toMatchObject({ cycle: manifest.cycle, sourcePin });
    if (forcingCycle) expect(options.forcingCycle).toBe(forcingCycle);
    else expect(options).not.toHaveProperty('forcingCycle');
    if (forcingModel) expect(options.forcingModel).toBe(forcingModel);
    else expect(options).not.toHaveProperty('forcingModel');
  } finally { fake.pinnedRun = undefined; }
});
it('uses all retained cycles after rollback, including expired entries', async () => {
  fake.pointer.mockResolvedValue({ pointer: retainedPointer(['2026-10-29T18:00:00Z', manifest.cycle]) });
  vi.stubEnv('GITHUB_EVENT_NAME', 'repository_dispatch');
  quiet('log');
  await planFresh();
  expect(fake.plan).not.toHaveBeenCalled();
  vi.stubEnv('CYCLE', '2026-10-29T18:00:00Z'); vi.stubEnv('ALLOW_SAME_CYCLE', 'true');
  await expect(planFresh()).rejects.toThrow('Older cycle cannot be published');
  none(fake.plan, fake.publish);
});
it('requires numeric map-data and reuses a single health check', async () => {
  vi.stubEnv('AV_NUMERIC_WIND', 'true');
  fake.health.mockReset().mockResolvedValue({ ok: true, capabilities: [MANIFEST_FORMAT_CAPABILITY, 'artifact-max-zoom'], readers: { gfs: await readerDigest(getProduct('gfs')!) } });
  await planFresh();
  const options = fake.plan.mock.calls.at(-1)![1];
  expect(options.numericWind).toBe(true);
  expect(fake.health).toHaveBeenCalledOnce();
  expect(fake.health).toHaveBeenCalledWith(new URL('https://api.example'), { signal: expect.any(AbortSignal), retries: 0 });

  fake.plan.mockClear();
  fake.health.mockClear();
  vi.stubEnv('AV_NUMERIC_WIND', 'false');
  await expect(planFresh()).rejects.toThrow('Forecast publication requires numeric map-data');
  expect(fake.plan).not.toHaveBeenCalled();
  expect(fake.health).not.toHaveBeenCalled();
});

describe('planForecast checks deployed API reader compatibility before fan-out', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    return () => { vi.useRealTimers(); };
  });

  it('waits for the new Worker before creating one plan', async () => {
    fake.health.mockResolvedValueOnce(healthy('f'.repeat(64)));
    const plan = planFresh();
    await waitFor(() => expect(fake.health).toHaveBeenCalledOnce());
    none(fake.plan, fake.publish);
    await vi.advanceTimersByTimeAsync(5000);
    await expect(plan).resolves.toBeTruthy();
    expect(fake.health).toHaveBeenCalledTimes(2);
    expect(fake.plan).toHaveBeenCalledOnce();
  });

  it('cancels the retry when planning stops', async () => {
    fake.health.mockResolvedValueOnce(healthy('f'.repeat(64)));
    const failure = expect(planFresh()).rejects.toThrow('Publication interrupted');
    await waitFor(() => expect(fake.health).toHaveBeenCalledOnce());
    sigterm();
    await failure;
    expect(fake.health).toHaveBeenCalledOnce();
    none(fake.plan, fake.publish);
  });

  it.each([
    {
      caseName: 'omits MANIFEST_FORMAT_CAPABILITY',
      response: async () => ({ ok: true, capabilities: ['artifact-max-zoom'], readers: { gfs: await readerDigest(getProduct('gfs')!) } }),
      message: `does not read ${MANIFEST_FORMAT_CAPABILITY} builds`
    },
    {
      caseName: 'omits readers[model]',
      response: async () => ({ ok: true, capabilities: [MANIFEST_FORMAT_CAPABILITY], readers: {} }),
      message: 'reports no reader for gfs'
    },
    {
      caseName: 'reports a mismatched readerDigest(product)',
      response: async () => ({ ok: true, capabilities: [MANIFEST_FORMAT_CAPABILITY], readers: { gfs: 'f'.repeat(64) } }),
      message: 'reads gfs builds differently from this publisher'
    }
  ])('rejects before createForecastPlan when /healthz $caseName', async ({ response, message }) => {
    fake.health.mockReset().mockResolvedValue(await response());
    quiet('error');
    const failure = expect(planFresh()).rejects.toThrow(`${message} — deploy it, then re-dispatch this forecast`);
    await waitFor(() => expect(fake.health).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(60_000);
    await failure;
    expect(fake.health).toHaveBeenCalledTimes(12);
    expect(fake.health).toHaveBeenCalledWith(new URL('https://api.example'), { signal: expect.any(AbortSignal), retries: 0 });
    none(fake.plan, fake.publish);
    const failureWrite = fake.write.mock.calls.find(([path]) => path === F);
    expect(failureWrite).toBeDefined();
    expect(JSON.parse(failureWrite![1])).toMatchObject({ phase: 'plan', publication: 'not-attempted' });
  });
});

describe('planForecast rejects unpublishable cycle before shard scheduling', () => {
  const hourMs = 3_600_000, minuteMs = 60_000, secondMs = 1_000;
  it.each([
    { model: 'wrf-va-1km', cycle: '2026-10-30T12:00:00Z', maxAgeHours: 12 },
    { model: 'wrf-nz-alps-1p5km', cycle: '2026-10-30T12:00:00Z', maxAgeHours: 18 },
    { model: 'av-wrf', cycle: '2026-10-30T00:00:00Z', maxAgeHours: 36 }
  ])('$model admits at +$maxAgeHours h minus 60 s and rejects at +59 s reserve crossing or +1 m past limit', async ({ model, cycle, maxAgeHours }) => {
    vi.stubEnv('MODEL', model);
    vi.stubEnv('CYCLE', cycle);
    const origin = Date.parse(cycle);
    const boundary = origin + maxAgeHours * hourMs;
    await expect(planForecast(undefined, boundary - minuteMs)).resolves.toBeTruthy();
    expect(fake.plan).toHaveBeenCalledOnce();
    expect(fake.health).toHaveBeenCalledOnce();
    fake.plan.mockClear();
    fake.health.mockClear();

    for (const nowMs of [boundary - minuteMs + secondMs, boundary + minuteMs]) {
      await expect(planForecast(undefined, nowMs)).rejects.toThrow('Build lacks the required useful forecast horizon');
      none(fake.plan, fake.publish, fake.health);
      wrote(F, 'Build lacks the required useful forecast horizon');
    }
  });

  it('admits early-valid pre-12Z wrf-va-1km prepared at 10:30Z forced by 06Z', async () => {
    const cycle = '2026-10-30T12:00:00Z';
    const sourcePin = { key: 'upstream/wrf-va-1km/ready.json', bytes: 1, sha256: 'a'.repeat(64) };
    vi.stubEnv('MODEL', 'wrf-va-1km');
    fake.pinnedRun = async () => ({ cycle, sourcePin, forcingCycle: '2026-10-30T06:00:00Z' });
    try {
      await expect(planForecast(undefined, Date.parse('2026-10-30T10:30:00Z'))).resolves.toBeTruthy();
      expect(fake.plan).toHaveBeenCalledWith('wrf-va-1km', expect.objectContaining({ cycle, sourcePin, forcingCycle: '2026-10-30T06:00:00Z' }));
    } finally { fake.pinnedRun = undefined; }
  });

  it('permits same-cycle ALLOW_SAME_CYCLE=true while fresh and rejects it when expired', async () => {
    const cycle = '2026-10-30T12:00:00Z';
    vi.stubEnv('MODEL', 'wrf-va-1km');
    vi.stubEnv('CYCLE', cycle);
    vi.stubEnv('ALLOW_SAME_CYCLE', 'true');
    fake.pointer.mockResolvedValue({ pointer: retainedPointer([cycle], 'wrf-va-1km') });

    await expect(planForecast(undefined, Date.parse(cycle) + 2 * hourMs)).resolves.toBeTruthy();
    expect(fake.plan).toHaveBeenCalledOnce();
    fake.plan.mockClear();

    await expect(planForecast(undefined, Date.parse(cycle) + 12 * hourMs + minuteMs)).rejects.toThrow('Build lacks the required useful forecast horizon');
    expect(fake.plan).not.toHaveBeenCalled();
  });

  it('keeps committed-only smoke recheck working for an already-committed expired build', async () => {
    const { manifest: committedManifest, plan } = resume();
    const expiredNow = Date.parse(committedManifest.cycle) + 48 * hourMs;
    mockResumePlan(plan, expiredNow);
    fake.pointer.mockResolvedValueOnce({ etag: 'committed', pointer: published(committedManifest) });
    await resumePublication(revision);
    expect(fake.publish).toHaveBeenCalledWith({}, 'output', expect.anything(), expect.objectContaining({ committedOnly: true }));
    expect(fake.verifyServing).toHaveBeenCalledWith({ baseUrl: 'https://api.example', manifest: expect.objectContaining({ buildId: committedManifest.buildId }), signal: expect.any(AbortSignal) });
  });
});
it('gates the pointer on the selected model’s deployed reader', async () => {
  const model = 'hrdps';
  vi.stubEnv('MODEL', model);
  manifest.model = model;
  fake.readPlan.mockResolvedValue({ model, buildId: manifest.buildId, createdAt: new Date().toISOString(), deadlineAt: new Date(Date.now() + BUILD_BUDGETS.elapsedMs).toISOString() });
  const expectedDigest = await readerDigest(getProduct(model)!);
  quiet('error');

  for (const [response, message] of [
    [{ ok: true, capabilities: ['artifact-max-zoom'], readers: { [model]: expectedDigest } }, `does not read ${MANIFEST_FORMAT_CAPABILITY} builds`],
    [{ ok: true, capabilities: [MANIFEST_FORMAT_CAPABILITY], readers: {} }, `reports no reader for ${model}`],
    [{ ok: true, capabilities: [MANIFEST_FORMAT_CAPABILITY], readers: { [model]: 'f'.repeat(64) } }, `reads ${model} builds differently from this publisher`]
  ] as const) {
    fake.health.mockReset().mockResolvedValue(response);
    fake.publish.mockClear();
    validated(manifest);
    await expect(finalizeAndPublish()).rejects.toThrow(`${message} — deploy it, then resume this build`);
    expect(fake.health).toHaveBeenCalledOnce();
    expect(fake.health).toHaveBeenCalledWith(new URL('https://api.example'), { signal: expect.any(AbortSignal), retries: 11, delayMs: 5000 });
    expect(fake.publish).not.toHaveBeenCalled();
  }

  fake.health.mockReset().mockResolvedValue({ ok: true, capabilities: [MANIFEST_FORMAT_CAPABILITY], readers: { [model]: expectedDigest } });
  validated(manifest);
  await finalizeAndPublish();
  expect(fake.publish).toHaveBeenCalledWith({}, 'output', manifest, expect.anything());
});

it.each(['gfs', 'hrdps', 'icon', 'icon-eu', 'icon-ch2'])('passes the global catalog pin for %s and stages split GRIB constants only', async model => {
  vi.stubEnv('MODEL', model);
  const cacheTerrain = vi.fn().mockResolvedValue({ compressedBytes: 42, sha256: 'd'.repeat(64) }), close = vi.fn();
  const cacheStatics = vi.fn().mockResolvedValue([{ compressedBytes: 7 }]);
  warm.mockResolvedValue({ cacheTerrain, cacheStatics, close, stats: { downloadedBytes: 7 } });
  await planFresh();
  expect(fake.pointer).toHaveBeenCalledWith({}, model, expect.any(AbortSignal));
  if (model === 'gfs') expect(warm).not.toHaveBeenCalled();
  else {
    expect(warm).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ cacheDir: 'output/source', cycle: fake.plan.mock.calls[0]![1].cycle }));
    expect(model === 'hrdps' ? cacheTerrain : cacheStatics).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  }
  expect(fake.plan).toHaveBeenCalledWith(model, expect.objectContaining({ wholeDomain: { catalogRef, storage: {}, cacheOnly: true } }));
});
it('prepares reusable terrain before cycle selection', async () => {
  const product = getProduct('hrdps')!;
  vi.stubEnv('MODEL', product.modelId);
  const log = quiet('log');
  await prepareForecastTerrain();
  expect(fake.fineCoverage).toHaveBeenCalledWith(product, expect.objectContaining({ k: product.terrainSubdivisionFactor }));
  expect(fake.terrain).toHaveBeenCalledWith({ catalogRef, storage: {}, sourceCacheDir: '.cache/terrain-source/hrdps', grid: expect.any(Object), coverage: { fixture: true }, coverageDescriptor: Uint8Array.of(1), signal: expect.any(AbortSignal), reuseFrom: expect.any(Function) });
  expect(fake.terrainReference).toHaveBeenCalledWith(expect.objectContaining({ storage: {}, fineGridHash: 'g'.repeat(64), terrain: { key: 'terrain/prepared/fixture/manifest.json' } }));
  expect(log).toHaveBeenCalledWith(expect.stringContaining('terrain-ready'));
  none(fake.discover, fake.pointer, fake.plan, fake.publish);
});
/** Publishes `m` as latest, sets the clock `offsetMs` from its expiry, and serves its manifest through `get`. */
function publishedTerrain(m: ManifestV5, offsetMs: number, get: () => Promise<unknown>, cycle = m.cycle) {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(m.expiresAt) + offsetMs);
  const storage = { get: vi.fn(get) };
  fake.storage.mockReturnValue(storage);
  fake.pointer.mockResolvedValue({ pointer: published(m, cycle) });
  return storage;
}
it('reads the published fine terrain reference only when a missing cache requests reuse', async () => {
  const terrain = manifest.surfaces.find(surface => surface.id === 'fine')!.terrain!;
  const storage = publishedTerrain(manifest, -1, async () => ({ bytes: Buffer.from(JSON.stringify(manifest)), etag: 'published' }));
  fake.terrain.mockImplementationOnce(async ({ reuseFrom, signal }) => {
    none(fake.pointer, storage.get);
    expect(await reuseFrom(signal)).toEqual({ key: terrain.key, sha256: terrain.sha256 });
    return { key: terrain.key };
  });
  await prepareForecastTerrain();
  expect(fake.pointer).toHaveBeenCalledWith(storage, 'gfs', expect.any(AbortSignal));
  expect(storage.get).toHaveBeenCalledWith(`builds/${manifest.model}/${manifest.buildId}/manifest.json`, undefined, 512 * 1024, expect.any(AbortSignal));
  expect(fake.discover).not.toHaveBeenCalled();
});
it.each([0, 86400000])('cold prepares terrain without reading expired v5 latest (%i ms after expiry)', async age => {
  const { get } = publishedTerrain(manifest, age, async () => ({ bytes: Buffer.from(JSON.stringify(manifest)), etag: 'expired' }));
  fake.terrain.mockImplementationOnce(async ({ reuseFrom, signal }) => {
    expect(await reuseFrom(signal)).toBeUndefined();
    return { key: 'terrain/prepared/cold/manifest.json' };
  });
  const log = quiet('log');
  await expect(prepareForecastTerrain()).resolves.toBeUndefined();
  expect(get).not.toHaveBeenCalled();
  expect(fake.terrain).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledWith(expect.stringContaining('terrain/prepared/cold/manifest.json'));
  none(fake.plan, fake.publish, fake.write);
});
it.each([
  { defect: 'missing', error: 'Published terrain manifest is missing' },
  { defect: 'different cycle', error: 'Published terrain manifest identity mismatch' },
  { defect: 'invalid schema', error: 'Invalid input' }
])('fails terrain reuse discovery for a $defect published manifest (expired=false)', async ({ defect, error }) => {
  const cycle = manifest.cycle;
  if (defect === 'different cycle') manifest.cycle = '2020-01-01T00:00:00Z';
  publishedTerrain(manifest, -1, async () => defect === 'missing' ? null
    : { bytes: Buffer.from(JSON.stringify(defect === 'invalid schema' ? { ...manifest, version: 0 } : manifest)), etag: 'published' }, cycle);
  fake.terrain.mockImplementationOnce(async ({ reuseFrom, signal }) => reuseFrom(signal));
  await expect(prepareForecastTerrain()).rejects.toThrow(error);
  expect(fake.terrain).toHaveBeenCalledOnce();
});
it('preserves terrain preparation failures for workflow diagnostics', async () => {
  fake.terrain.mockRejectedValueOnce(new Error('terrain unavailable'));
  await expect(prepareForecastTerrain()).rejects.toThrow('terrain unavailable');
  wrote(F, 'terrain unavailable');
  none(fake.discover, fake.plan, fake.publish);
});
it.each([
  { reason: 'operation deadline', error: new Error('Terrain preparation deadline exceeded') },
  { reason: 'timeout', error: Object.assign(new Error('R2 request timed out'), { name: 'TimeoutError' }) },
  { reason: 'native operation timeout', error: new DOMException('The operation was aborted due to timeout', 'TimeoutError') },
  { reason: 'wrapped network reset', error: new Error('R2 GET terrain/assets/source.tif failed', { cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }) }) },
  { reason: 'wrapped premature body close', error: new Error('R2 GET source failed', { cause: Object.assign(new Error('closed'), { code: 'ERR_STREAM_PREMATURE_CLOSE' }) }) },
  { reason: 'internal abort caused by timeout', error: Object.assign(new Error('aborted', { cause: Object.assign(new Error('timed out'), { name: 'TimeoutError' }) }), { name: 'AbortError' }) },
  { reason: 'R2 server failure', error: Object.assign(new Error('service unavailable'), { $metadata: { httpStatusCode: 503 } }) }
])('resumes checkpointed terrain after a $reason with a fresh operation lifetime', async ({ error }) => {
  fake.terrain.mockRejectedValueOnce(error);
  const log = quiet('error');
  await prepareForecastTerrain();
  expect(fake.terrain).toHaveBeenCalledTimes(2);
  expect(fake.terrain.mock.calls[1][0]).toEqual(fake.terrain.mock.calls[0][0]);
  expect(fake.terrain.mock.calls[1][0].signal.aborted).toBe(false);
  expect(fake.fineCoverage).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledWith(expect.stringContaining('terrain-retry'));
  expect(fake.write).not.toHaveBeenCalled();
});
it('bounds terrain preparation at three attempts and preserves the final failure', async () => {
  const first = Object.assign(new Error('source timed out'), { name: 'TimeoutError' }), last = new Error('Terrain preparation deadline exceeded');
  fake.terrain.mockRejectedValueOnce(first).mockRejectedValueOnce(first).mockRejectedValueOnce(last);
  const log = quiet('error');
  await expect(prepareForecastTerrain()).rejects.toBe(last);
  expect(fake.terrain).toHaveBeenCalledTimes(3);
  const events = log.mock.calls.map(([entry]) => JSON.parse(entry));
  expect(events.filter(event => event.phase === 'terrain-retry')).toHaveLength(2);
  expect(events.at(-1)).toMatchObject({ event: 'forecast-failure', phase: 'terrain', model: 'gfs', runId: '123', publication: 'not-attempted', cancelled: false });
  wrote(F, last.message);
});
it('starts another terrain attempt only while a full one fits the prepare job', async () => {
  const deadline = () => new Error('Terrain preparation deadline exceeded');
  let now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  try {
    fake.terrain.mockImplementation(async () => { now += 90 * 60_000; throw deadline(); });
    const log = quiet('error');
    await expect(prepareForecastTerrain()).rejects.toThrow('deadline exceeded');
    expect(fake.terrain).toHaveBeenCalledTimes(2);
    expect(log.mock.calls.map(([entry]) => JSON.parse(entry)).filter(event => event.phase === 'terrain-retry')).toEqual([
      expect.not.objectContaining({ skipped: expect.anything() }), expect.objectContaining({ attempt: 2, skipped: 'no time for another attempt' })]);
  } finally { clock.mockRestore(); fake.terrain.mockReset(); fake.terrain.mockResolvedValue({ key: 'terrain/prepared/fixture/manifest.json' }); }
});
it.each(['timeout', 'deadline'] as const)('honors outer cancellation before retrying a terrain %s', async kind => {
  fake.terrain.mockImplementationOnce(async () => {
    sigterm();
    throw kind === 'deadline' ? new Error('Terrain preparation deadline exceeded') : Object.assign(new Error('timed out'), { name: 'TimeoutError' });
  });
  await expect(prepareForecastTerrain()).rejects.toThrow('Publication interrupted');
  expect(fake.terrain).toHaveBeenCalledOnce();
  wrote(F, '"cancelled": true');
});
it.each([
  new Error('Terrain checkpoint payload hash mismatch'),
  new Error('Terrain source asset integrity mismatch'),
  new Error('Invalid terrain preparation deadline'),
  Object.assign(new Error('access denied'), { $metadata: { httpStatusCode: 403 } })
])('preserves deterministic terrain failures without retrying: %s', async error => {
  fake.terrain.mockRejectedValueOnce(error);
  await expect(prepareForecastTerrain()).rejects.toBe(error);
  expect(fake.terrain).toHaveBeenCalledOnce();
});

it('requires a pinned catalog for dispatched and manual builds', async () => {
  for (const event of ['repository_dispatch', 'workflow_dispatch']) {
    vi.stubEnv('GITHUB_EVENT_NAME', event);
    vi.stubEnv('TERRAIN_CATALOG_REF', '');
    await expect(planFresh()).rejects.toThrow('TERRAIN_CATALOG_REF: missing');
    expect(fake.plan).not.toHaveBeenCalled();
  }
});
const notAttempted: [string, string] = [F, '"publication": "not-attempted"'];
for (const row of [
  { name: 'rejects a malformed catalog pin before preparing a whole-domain build', arrange: () => vi.stubEnv('TERRAIN_CATALOG_REF', 'not JSON'),
    idle: [fake.plan] },
  { name: 'rejects an unpinned catalog before preparing a whole-domain build', arrange: () => vi.stubEnv('TERRAIN_CATALOG_REF', '{}'), idle: [fake.plan] },
  ...(['discover', 'pointer'] as const).map(stage => ({ name: `does not plan or publish when ${stage} fails`,
    arrange: () => fake[stage].mockRejectedValueOnce(new Error(`${stage} unavailable`)),
    error: `${stage} unavailable`, idle: [fake.plan, fake.publish], writes: [notAttempted] })),
  { name: 'records planning failure without claiming publication', arrange: () => fake.plan.mockRejectedValueOnce(new Error('Plan does not fit budget')),
    error: 'Plan does not fit budget', writes: [notAttempted], idle: [fake.publish] },
  { name: 'rejects malformed explicit cycles before comparison instead of silently skipping them',
    arrange: () => { vi.stubEnv('CYCLE', '2026-10-30'); vi.stubEnv('GITHUB_EVENT_NAME', 'repository_dispatch'); },
    error: 'Cycle must', idle: [fake.discover, fake.pointer, fake.plan] },
  { name: 'does not report a successful skip after cancellation during the pointer read', error: 'interrupted', idle: [fake.plan], silent: true,
    arrange: () => {
      vi.stubEnv('GITHUB_EVENT_NAME', 'repository_dispatch');
      fake.pointer.mockImplementationOnce(async () => { sigterm(); return { pointer: retainedPointer([manifest.cycle]) }; });
    } }
] satisfies Refusal[]) it(row.name, () => refuses(planFresh, row));

const cleanupSummary = { version: 1, prefix: 'builds/gfs/', observedAt: '2026-11-01T00:00:00Z', status: 'failed',
  listed: { objects: 30, knownBytes: 1000, unknownSizeObjects: 1 }, protected: null, unreferenced: null, eligible: null, deleted: null };
for (const row of [
  { name: 'refuses local or non-main invocation before building or publishing', arrange: () => vi.stubEnv('GITHUB_ACTIONS', 'false'), error: 'workflow on main',
    idle: [fake.finalize, fake.publish] },
  { name: 'refuses a build that exceeds resource budgets before publication', arrange: () => { manifest.metrics.peakRssBytes = 10 * 1024 ** 3; },
    error: 'Performance budget failed', idle: [fake.publish] },
  { name: 'refuses an expired plan before publication',
    arrange: () => fake.readPlan.mockResolvedValueOnce({ model: 'gfs', buildId: manifest.buildId, deadlineAt: '2000-01-01T00:00:00.000Z' }),
    error: 'deadline exceeded', idle: [fake.publish] },
  { name: 'never publishes or cleans up an incomplete shard set', arrange: () => fake.stageControl.mockRejectedValueOnce(new Error('Missing forecast shard')),
    error: 'Missing forecast shard',
    idle: [fake.publish, fake.cleanup], writes: [notAttempted] },
  { name: 'records cancellation before commit without publishing or leaking signal handlers', error: 'interrupted', idle: [fake.publish],
    writes: [[F, '"cancelled": true']],
    arrange: () => fake.finalize.mockImplementationOnce(async (_model, { signal }) => { sigterm(); signal.throwIfAborted(); }) },
  { name: 'never starts cleanup after publication fails', arrange: () => fake.publish.mockRejectedValueOnce(new Error('CAS failed')), error: 'CAS failed',
    idle: [fake.cleanup] },
  { name: 'keeps an ambiguous publication rejection unconfirmed until authoritative reconciliation succeeds',
    arrange: () => fake.publish.mockRejectedValueOnce(new Error('CAS outcome cannot be read')),
    error: 'cannot be read', writes: [[F, '"publication": "unconfirmed"']] },
  { name: 'records an ambiguous commit reconciled by publish before deferring cleanup after cancellation',
    arrange: () => fake.publish.mockImplementationOnce(async () => sigterm()), error: 'interrupted',
    writes: [[`${B}publication.json`, '"status": "committed"'], [`${B}maintenance.json`, 'cancelled-after-commit'], [F, '"publication": "committed"']], idle: [fake.cleanup] },
  { name: 'reports cancellation during cleanup after retaining the completed maintenance receipt',
    arrange: () => fake.cleanup.mockImplementationOnce(async () => { sigterm(); return 3; }), error: 'interrupted',
    writes: [[`${B}maintenance.json`, '"status": "complete"'], [F, '"publication": "committed"']] },
  { name: 'reports committed publication separately when serialized cleanup fails', arrange: () => fake.cleanup.mockRejectedValueOnce(new Error('cleanup unavailable')),
    error: 'Publication committed; maintenance failed', writes: [[`${B}maintenance.json`, '"publication": "committed"'], [F, 'cleanup unavailable']] },
  { name: 'persists cleanup cost observations and preserves unknown deletion progress on maintenance failure', error: 'maintenance failed',
    arrange: () => fake.cleanup.mockImplementationOnce(async (_store, _model, _authority, _now, report) => {
      report(cleanupSummary);
      throw new Error('delete status unknown');
    }),
    then: () => expect(JSON.parse(fake.write.mock.calls.filter(([path]) => path.endsWith('/maintenance.json')).at(-1)![1]))
      .toMatchObject({ status: 'failed', publication: 'committed', summary: cleanupSummary }) },
  { name: 'records a serving check cut short by cancellation as not attempted and defers cleanup', error: 'interrupted', idle: [fake.cleanup],
    arrange: () => fake.verifyServing.mockImplementationOnce(async ({ signal }) => { sigterm(); signal.throwIfAborted(); }),
    writes: [[`${B}serving.json`, '"status": "not-attempted"'], [`${B}maintenance.json`, '"status": "deferred"'], [F, '"phase": "serving"']] },
  { name: 'preserves committed publication when the API cannot serve the new build',
    arrange: () => fake.verifyServing.mockRejectedValueOnce(new Error('API still shows previous build')),
    error: 'Publication committed; serving verification failed', writes: [[`${B}serving.json`, '"publication": "committed"'], [F, '"publication": "committed"']] }
] satisfies Refusal[]) it(row.name, () => refuses(finalizeAndPublish, row));
it('records a committed CAS when its deadline expires before cleanup', async () => {
  const before = process.listenerCount('SIGTERM');
  quiet('log');
  const clock = manualClock(Date.parse('2026-10-30T12:00:00.000Z'));
  const started = deferred(), finish = deferred();
  fake.readPlan.mockResolvedValueOnce({ model: 'gfs', buildId: manifest.buildId, deadlineAt: new Date(clock.now() + 20).toISOString() });
  fake.publish.mockImplementationOnce(async () => { started.resolve(); await finish.promise; });
  const run = finalizeAndPublish(undefined, clock);
  await started.promise;
  clock.advance(20);
  finish.resolve();
  await expect(run).rejects.toThrow(/aborted due to timeout/);
  wrote(`${B}publication.json`, '"status": "committed"');
  wrote(`${B}serving.json`, '"status": "not-attempted"');
  wrote(`${B}maintenance.json`, 'cancelled-after-commit');
  wrote(F, '"publication": "committed"');
  none(fake.verifyServing, fake.cleanup);
  expect(process.listenerCount('SIGTERM')).toBe(before);
});
it('records an unconfirmed publication when the deadline expires before commit completes', async () => {
  const before = process.listenerCount('SIGTERM');
  quiet('log');
  const clock = manualClock(Date.parse('2026-10-30T12:00:00.000Z'));
  const started = deferred();
  fake.readPlan.mockResolvedValueOnce({ model: 'gfs', buildId: manifest.buildId, deadlineAt: new Date(clock.now() + 20).toISOString() });
  fake.publish.mockImplementationOnce(async (_store, _root, _manifest, { signal }) => {
    started.resolve();
    await new Promise<never>((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); });
  });
  const run = finalizeAndPublish(undefined, clock);
  await started.promise;
  clock.advance(20);
  await expect(run).rejects.toThrow(/aborted due to timeout/);
  wrote(`${B}publication.json`, '"status": "publishing"');
  expect(fake.write).not.toHaveBeenCalledWith(`${B}publication.json`, expect.stringContaining('"status": "committed"'));
  wrote(F, '"publication": "unconfirmed"');
  none(fake.verifyServing, fake.cleanup);
  expect(process.listenerCount('SIGTERM')).toBe(before);
});
it('aborts before publication when the deadline expires during API health check', async () => {
  const before = process.listenerCount('SIGTERM');
  quiet('log');
  const clock = manualClock(Date.parse('2026-10-30T12:00:00.000Z'));
  const started = deferred();
  fake.readPlan.mockResolvedValueOnce({ model: 'gfs', buildId: manifest.buildId, deadlineAt: new Date(clock.now() + 20).toISOString() });
  fake.health.mockImplementationOnce(async (_url, { signal }) => {
    started.resolve();
    await new Promise<never>((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); });
  });
  const run = finalizeAndPublish(undefined, clock);
  await started.promise;
  clock.advance(20);
  await expect(run).rejects.toThrow(/aborted due to timeout/);
  wrote(F, '"publication": "not-attempted"');
  none(fake.publish, fake.verifyServing, fake.cleanup);
  expect(process.listenerCount('SIGTERM')).toBe(before);
});
it('still verifies serving when cleanup fails, and records both outcomes when both fail', async () => {
  const log = quiet('log');
  fake.cleanup.mockRejectedValueOnce(Object.assign(new Error('list timed out'), { name: 'TimeoutError' }));
  await expect(finalizeAndPublish()).rejects.toThrow('Publication committed; maintenance failed');
  expect(log).toHaveBeenCalledWith(expect.stringContaining('Retry Forecast maintenance (staging, gfs, cleanup)'));
  log.mockClear();
  expect(fake.verifyServing).toHaveBeenCalledOnce();
  expect(fake.write).toHaveBeenCalledWith('output/builds/gfs/build/serving.json', expect.stringContaining('"status": "verified"'));
  fake.verifyServing.mockRejectedValueOnce(new Error('API still shows previous build'));
  fake.cleanup.mockRejectedValueOnce(Object.assign(new Error('list timed out'), { name: 'TimeoutError' }));
  await expect(finalizeAndPublish()).rejects.toThrow(/serving verification failed.*; maintenance failed/);
  expect(log).not.toHaveBeenCalledWith(expect.stringContaining('Retry Forecast maintenance'));
  expect(fake.write).toHaveBeenCalledWith('output/builds/gfs/build/maintenance.json', expect.stringContaining('"status": "failed"'));
});

it('withholds cleanup-only guidance when the current manifest needs recovery', async () => {
  const log = quiet('log');
  fake.cleanup.mockRejectedValueOnce(new Error('Latest manifest missing'));
  await expect(finalizeAndPublish()).rejects.toThrow('Latest manifest missing');
  expect(log).not.toHaveBeenCalledWith(expect.stringContaining('Retry Forecast maintenance'));
});

it('withholds cleanup-only guidance when verification timed out', async () => {
  const log = quiet('log');
  fake.verifyServing.mockRejectedValueOnce(new ServingSlow('timeout'));
  fake.cleanup.mockRejectedValueOnce(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
  await expect(finalizeAndPublish()).rejects.toThrow('maintenance failed');
  expect(log).not.toHaveBeenCalledWith(expect.stringContaining('Retry Forecast maintenance'));
});

it('ends green with a warning when the serving check only ran out of time', async () => {
  const log = vi.spyOn(console, 'log');
  fake.verifyServing.mockRejectedValueOnce(new ServingSlow('Published forecast verification timed out; last try: Error: 503 /v1/catalog'));
  await finalizeAndPublish();
  expect(fake.write).toHaveBeenCalledWith(`${B}serving.json`, expect.stringContaining('"status": "slow"'));
  expect(log).toHaveBeenCalledWith(expect.stringMatching(/^::warning::Published \S+; Published forecast verification timed out/));
  expect(fake.cleanup).toHaveBeenCalledOnce();
  log.mockRestore();
});

it('rejects missing or invalid serving destinations before publishing', async () => {
  for (const url of ['', 'http://api.example', 'https://api.example/path']) {
    vi.stubEnv('API_BASE_URL', url);
    await expect(finalizeAndPublish()).rejects.toThrow('API_BASE_URL');
  }
  expect(fake.publish).not.toHaveBeenCalled();
});

it('checks the deployed API between the completed build and publication', async () => {
  await finalizeAndPublish();
  expect(fake.finalize).toHaveBeenCalledWith('output/plan.json', expect.objectContaining({ out: 'output', signal: expect.any(AbortSignal), onValidated: expect.any(Function) }));
  expect(fake.discover).not.toHaveBeenCalled();
  expect(fake.finalize.mock.invocationCallOrder[0]).toBeLessThan(fake.health.mock.invocationCallOrder[0]);
  expect(fake.health.mock.invocationCallOrder[0]).toBeLessThan(fake.publish.mock.invocationCallOrder[0]);
  expect(fake.publish).toHaveBeenCalledWith({}, 'output', manifest, expect.objectContaining({ authority: expect.objectContaining({ group: 'forecast-staging-gfs' }), signal: expect.any(AbortSignal) }));
  expect(fake.cleanup.mock.invocationCallOrder[0]).toBeGreaterThan(fake.publish.mock.invocationCallOrder[0]);
  wrote(`${B}publication.json`, '"validationReused": true');
});
it('verifies the committed build and hour listing through the live API before cleanup', async () => {
  await finalizeAndPublish();
  expect(fake.verifyServing).toHaveBeenCalledWith({ baseUrl: 'https://api.example', manifest, signal: expect.any(AbortSignal) });
  expect(fake.verifyServing.mock.invocationCallOrder[0]).toBeLessThan(fake.cleanup.mock.invocationCallOrder[0]);
  const record = JSON.parse(fake.write.mock.calls.find(([path]) => String(path).endsWith('/serving.json'))![1]);
  expect(record).toMatchObject({ status: 'verified', model: manifest.model, buildId: manifest.buildId, frames: manifest.frames, layers: manifest.layers });
});
it('persists an unconfirmed intent before publishing and records committed stage timings', async () => {
  const receipts = () => fake.write.mock.calls.filter(([path]) => String(path).endsWith('/publication.json'));
  fake.publish.mockImplementationOnce(async (_store, _root, _manifest, options) => {
    expect(JSON.parse(receipts()[0][1])).toMatchObject({ status: 'publishing', publication: 'unconfirmed', buildId: manifest.buildId });
    Object.assign(options.timings, { r2UploadWallMs: 12, casCommitWallMs: 3 });
  });
  await finalizeAndPublish();
  expect(receipts()).toHaveLength(2);
  expect(JSON.parse(receipts()[1][1])).toMatchObject({ status: 'committed', publication: 'committed', r2UploadWallMs: 12, casCommitWallMs: 3 });
});
it('publishes a frozen build without asking where main is', async () => {
  for (const [key, value] of Object.entries({ RESUME_RUN_ID: undefined, GITHUB_RUN_ATTEMPT: '1', CLOUDFLARE_ACCOUNT_ID: '0'.repeat(32), R2_ACCESS_KEY_ID: 'publisher', R2_SECRET_ACCESS_KEY: 'publisher-secret' })) vi.stubEnv(key, value);
  fake.gh.mockResolvedValue(sha('b'.repeat(40)));
  quiet('log');
  await runOperation('forecast');
  expect(fake.publish).toHaveBeenCalledWith({}, 'output', manifest, expect.anything());
  expect(fake.gh.mock.calls.map(([command]) => command)).not.toContain('gh');
  wrote('output/workflow.json', `"revision":"${revision}","source":"${'b'.repeat(40)}"`);
});
it('refuses to move the pointer while the deployed API does not read this manifest format', async () => {
  fake.health.mockReset().mockResolvedValue({ ok: true, capabilities: ['artifact-max-zoom'], readers: { gfs: await readerDigest(getProduct('gfs')!) } });
  await expect(finalizeAndPublish()).rejects.toThrow(`does not read ${MANIFEST_FORMAT_CAPABILITY} builds`);
  none(fake.publish, fake.cleanup);
});
describe('finalizeAndPublish rerun recovery for committed builds', () => {
  const manifestKey = () => `builds/${manifest.model}/${manifest.buildId}/manifest.json`;
  const provenanceKey = () => `builds/${manifest.model}/${manifest.buildId}/provenance.json`;
  const committedPlan = (deadlineAt: string, numericWind = false) => ({
    model: manifest.model, buildId: manifest.buildId, cycle: manifest.cycle,
    createdAt: manifest.createdAt, deadlineAt, recipe: manifest.recipe, numericWind
  });
  const storedObjects = (rawManifest: Uint8Array, rawProvenance: Uint8Array) => ({
    get: vi.fn(async (key: string) => {
      if (key === manifestKey()) return { bytes: rawManifest, etag: 'manifest-etag' };
      if (key === provenanceKey()) return { bytes: rawProvenance, etag: 'prov-etag' };
      return null;
    })
  });

  it.each(['before-deadline', 'past-deadline'] as const)(
    'reuses the committed R2 manifest without re-assembling serving groups (%s)', async timing => {
      const provenanceBytes = Buffer.from(JSON.stringify({ version: 2, model: manifest.model, buildId: manifest.buildId, cycle: manifest.cycle, frames: [] }));
      manifest.source.provenanceSha256 = createHash('sha256').update(provenanceBytes).digest('hex');
      const mapData = { bytes: 128, sha256: 'd'.repeat(64) };
      manifest = manifestV5Schema.parse({ ...manifest, mapData });
      const manifestBytes = Buffer.from(JSON.stringify(manifest));
      const store = storedObjects(manifestBytes, provenanceBytes);
      fake.storage.mockReturnValue(store);
      const clock = manualClock(Date.parse(manifest.createdAt) + (timing === 'past-deadline' ? BUILD_BUDGETS.elapsedMs + 60_000 : 1_000));
      fake.readPlan.mockResolvedValue(committedPlan(new Date(Date.parse(manifest.createdAt) + BUILD_BUDGETS.elapsedMs).toISOString(), true));
      const ptr = published(manifest);
      fake.pointer.mockResolvedValue({ pointer: { ...ptr, retained: [{ ...ptr.retained[0]!, mapData }] } });
      await finalizeAndPublish(undefined, clock);
      expect(fake.finalize).not.toHaveBeenCalled();
      expect(fake.stageControl).toHaveBeenCalledOnce();
      expect(fake.publish).toHaveBeenCalledWith(store, 'output', manifest, expect.objectContaining({
        receiptsOnly: true, committedOnly: true, publishNumericWind: true, validated: undefined
      }));
      expect(fake.verifyServing).toHaveBeenCalledOnce();
      expect(fake.cleanup).toHaveBeenCalledOnce();
      expect(fake.write).toHaveBeenCalledWith(localPath('output', provenanceKey()), provenanceBytes, expect.objectContaining({ flag: 'wx' }));
      expect(fake.write).toHaveBeenCalledWith(localPath('output', manifestKey()), expect.any(Uint8Array), expect.objectContaining({ flag: 'wx' }));
    }
  );

  it('fails fast without finalizing when a retained build is no longer latest', async () => {
    fake.readPlan.mockResolvedValue(committedPlan(new Date(Date.now() + BUILD_BUDGETS.elapsedMs).toISOString()));
    fake.pointer.mockResolvedValue({ pointer: { ...published(manifest), latestBuildId: 'newer-build' } });
    await expect(finalizeAndPublish()).rejects.toThrow('Retained build is no longer latest');
    none(fake.finalize, fake.stageControl, fake.publish, fake.cleanup);
  });

  it.each([
    'missing-manifest', 'missing-provenance', 'corrupt-provenance', 'non-canonical-manifest',
    'recipe-mismatch', 'map-data-mismatch', 'forcing-mismatch', 'expires-mismatch', 'retained-key-mismatch', 'numeric-plan-mismatch'
  ] as const)(
    'rejects a committed build with %s before touching publish', async fault => {
      const provenanceBytes = Buffer.from('{"version":2}');
      manifest.source.provenanceSha256 = createHash('sha256').update(provenanceBytes).digest('hex');
      const storedManifest = structuredClone(manifest);
      const ptr = published(manifest);
      const plan = committedPlan(new Date(Date.now() + BUILD_BUDGETS.elapsedMs).toISOString(), fault === 'numeric-plan-mismatch');
      if (fault === 'recipe-mismatch') storedManifest.recipe.hash = 'f'.repeat(64);
      if (fault === 'map-data-mismatch') storedManifest.mapData = { bytes: 99, sha256: 'e'.repeat(64) };
      if (fault === 'forcing-mismatch') storedManifest.source.forcingCycle = '2026-10-29T18:00:00Z';
      if (fault === 'expires-mismatch') ptr.retained[0] = { ...ptr.retained[0]!, expiresAt: '2099-01-01T00:00:00Z' };
      if (fault === 'retained-key-mismatch') ptr.retained[0] = { ...ptr.retained[0]!, manifestKey: 'builds/gfs/other/manifest.json' };
      const manifestBytes = fault === 'non-canonical-manifest'
        ? Buffer.from(JSON.stringify(storedManifest, null, 2))
        : Buffer.from(JSON.stringify(storedManifest));
      const provResponse = fault === 'corrupt-provenance' ? Buffer.from('{"version":2,"tampered":true}') : provenanceBytes;
      fake.storage.mockReturnValue({
        get: vi.fn(async (key: string) => {
          if (key === manifestKey()) return fault === 'missing-manifest' ? null : { bytes: manifestBytes, etag: 'm' };
          if (key === provenanceKey()) return fault === 'missing-provenance' ? null : { bytes: provResponse, etag: 'p' };
          return null;
        })
      });
      fake.readPlan.mockResolvedValue(plan);
      fake.pointer.mockResolvedValue({ pointer: ptr });
      await expect(finalizeAndPublish()).rejects.toThrow(/Committed (build does not match|build manifest|build provenance|manifest encoding|manifest differs)/);
      none(fake.finalize, fake.stageControl, fake.publish, fake.cleanup);
    }
  );
});
it.each(['mkdir', 'write'] as const)('preserves the original failure when journal %s fails', async operation => {
  const primary = new Error('source acquisition failed');
  fake[operation].mockRejectedValueOnce(new Error('journal unavailable'));
  await expect(publicationWorkflow('plan', async () => { throw primary; })).rejects.toBe(primary);
});

function mockResumePlan(plan: BuildPlan, now = Date.parse(plan.createdAt) + 1000) {
  vi.spyOn(Date, 'now').mockReturnValue(now);
  fake.readPlan.mockResolvedValue(plan);
}
/** A v5 resume fixture whose local files back `readLocalFile`. */
function resume(...args: Parameters<typeof v5ResumeFixture>) {
  const fixture = v5ResumeFixture(...args);
  serve(fixture.files);
  return fixture;
}
it('validates matching v5 frozen plan, coverage, terrain and shard bytes', async () => {
  const { manifest, plan } = resume();
  await expect(assertV5ResumeIdentity(manifest, plan, 'output')).resolves.toBeUndefined();
  expect(fake.identity).toHaveBeenCalledWith(expect.objectContaining({ modelId: 'gfs' }), plan.wholeDomain!.nativeCoverageHash,
    { wholeDomain: expect.objectContaining({ k: 10, fineCoverageHash: plan.wholeDomain!.fineCoverage.hash }) });
  expect(fake.identity.mock.calls[0][0]).toMatchObject({ ...getProduct('gfs'), maxNativeZoom: 7 });
});
it.each([8, 9])('resumes receipt-only z%i output using the frozen execution and a z10 master', async zoom => {
  const { manifest, plan } = resume(undefined, { zoom, workers: 1, masterZoom: 10 });
  await expect(assertV5ResumeIdentity(manifest, plan, 'output', undefined, true)).resolves.toBeUndefined();
  expect(fake.identity).toHaveBeenCalledWith(expect.objectContaining({ maxNativeZoom: zoom, execution: expect.objectContaining({ workers: 1 }) }),
    plan.wholeDomain!.nativeCoverageHash, { wholeDomain: expect.anything() });
  expect(fake.readLocal.mock.calls.some(([path]) => path.includes('/samples/'))).toBe(false);
});
it.each(['zoom', 'tile bytes'])('rejects nonnumeric resume coverage %s despite a matching descriptor digest', async defect => {
  const { manifest, plan, files } = resume(undefined, { zoom: 9, workers: 1, masterZoom: 10 });
  const descriptor = JSON.parse(files.get(localPath('output', manifest.surfaces[0].coverage.maskKey))!.toString());
  if (defect === 'zoom') descriptor.maxZoom = '10';
  else descriptor.files.tiles.bytes = String(descriptor.files.tiles.bytes);
  const bytes = Buffer.from(JSON.stringify(descriptor)), hash = digest(bytes), key = `coverage/${hash}/manifest.json`;
  for (const surface of manifest.surfaces) {
    surface.coverage.hash = hash; surface.coverage.maskKey = key; surface.samples.coverageHash = hash;
    if (surface.terrain) surface.terrain.coverageHash = hash;
  }
  plan.wholeDomain!.nativeCoverageHash = hash;
  Object.assign(plan.wholeDomain!.fineCoverage, { hash, maskKey: key });
  files.set(localPath('output', key), bytes);
  await expect(assertV5ResumeIdentity(manifest, plan, 'output')).rejects.toThrow();
  expect(fake.identity).toHaveBeenCalledOnce();
});
type Fixture = ReturnType<typeof v5ResumeFixture>;
const other = 'e'.repeat(64), corrupt = (f: Fixture, key: (surface: ManifestV5['surfaces'][number]) => string,
  bytes: Buffer) => { f.files.set(localPath('output', key(f.manifest.surfaces[1]!)), bytes); };
it.each<[string, RegExp, (f: Fixture) => unknown]>([
  ['rejects altered v5 frozen factor identity before publication', /differs|identity/, f => { f.plan.wholeDomain!.k = 5; }],
  ['rejects altered v5 frozen native-coverage identity before publication', /differs|identity/, f => { f.plan.wholeDomain!.nativeCoverageHash = other; }],
  ['rejects altered v5 frozen fine-coverage identity before publication', /differs|identity/, f => { f.plan.wholeDomain!.fineCoverage.hash = other; }],
  ['rejects altered v5 frozen fine-grid identity before publication', /differs|identity/, f => { f.plan.wholeDomain!.fineCoverage.gridHash = other; }],
  ['rejects altered v5 frozen fine-mask identity before publication', /differs|identity/, f => { f.plan.wholeDomain!.fineCoverage.maskKey = `coverage/${other}/manifest.json`; }],
  ['rejects altered v5 frozen terrain-ref identity before publication', /differs|identity/, f => { f.plan.wholeDomain!.terrain.sha256 = other; }],
  ['rejects altered v5 frozen recipe identity before publication', /differs|identity/, () => fake.identity.mockResolvedValueOnce({ recipe: { hash: other } })],
  ['rejects corrupted v5 local coverage-descriptor bytes before publication', /hash|binding/, f => corrupt(f, s => s.coverage.maskKey, Buffer.from('corrupt'))],
  ['rejects corrupted v5 local sparse bytes before publication', /hash|binding/, f => corrupt(f, s => `coverage/${s.coverage.hash}/sparse.bin`, Buffer.from([9]))],
  ['rejects corrupted v5 local tiles bytes before publication', /hash|binding/, f => corrupt(f, s => `coverage/${s.coverage.hash}/tiles.bin`, Buffer.from([9]))],
  ['rejects corrupted v5 local shard bytes before publication', /hash|binding/, f => corrupt(f, s => s.samples.shards[0]!.key, Buffer.alloc(f.manifest.surfaces[1]!.samples.shards[0]!.bytes, 2))],
  ['rejects corrupted v5 local terrain-file bytes before publication', /hash|binding/, f => corrupt(f, s => s.terrain!.key, Buffer.from('{"dataId":"other"}'))]
])('%s', async (_name, error, change) => {
  const fixture = resume();
  change(fixture);
  await expect(assertV5ResumeIdentity(fixture.manifest, fixture.plan, 'output')).rejects.toThrow(error);
  expect(fake.publish).not.toHaveBeenCalled();
});
it('resumes matching v5 artifacts with measured metrics within budget', async () => {
  const { manifest, plan } = resume();
  mockResumePlan(plan);
  await resumePublication(revision);
  expect(fake.publish).toHaveBeenCalledOnce();
  wrote(`output/builds/gfs/${manifest.buildId}/publication.json`, '"resumedFromRun": "100"');
});
it.each([true, false])(
  'allows expired recovery only for a committed build (committed=%s)', async committed => {
    const { manifest, plan } = resume(), deadline = Date.parse(plan.deadlineAt);
    fake.readPlan.mockResolvedValue(plan);
    const clock = manualClock(deadline + 1000);
    if (committed) {
      fake.pointer.mockResolvedValueOnce({ etag: 'committed', pointer: published(manifest) });
      await resumePublication(revision, undefined, clock);
      expect(fake.publish).toHaveBeenCalledWith({}, 'output', expect.anything(), expect.objectContaining({ committedOnly: true }));
    } else {
      await expect(resumePublication(revision, undefined, clock)).rejects.toThrow('deadline exceeded');
      expect(fake.publish).not.toHaveBeenCalled();
    }
  }
);
it.each(['committed-before-cleanup', 'before-commit'] as const)(
  'enforces the resume publication deadline deterministically (%s)', async branch => {
    const { manifest: resumed, plan } = resume();
    const clock = manualClock(Date.parse(plan.deadlineAt) - 20);
    fake.readPlan.mockResolvedValue(plan);
    const started = deferred(), finish = deferred();
    fake.publish.mockImplementationOnce(async (_store, _root, _manifest, { signal }) => {
      started.resolve();
      if (branch === 'committed-before-cleanup') await finish.promise;
      else await new Promise<never>((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); });
    });
    const run = resumePublication(revision, undefined, clock);
    await started.promise;
    clock.advance(20);
    if (branch === 'committed-before-cleanup') finish.resolve();
    await expect(run).rejects.toThrow(/aborted due to timeout/);
    const buildDir = `output/builds/gfs/${resumed.buildId}/`;
    if (branch === 'committed-before-cleanup') {
      wrote(`${buildDir}publication.json`, '"status": "committed"');
      wrote(`${buildDir}maintenance.json`, 'cancelled-after-commit');
      wrote(F, '"publication": "committed"');
    } else {
      wrote(`${buildDir}publication.json`, '"status": "publishing"');
      expect(fake.write).not.toHaveBeenCalledWith(`${buildDir}publication.json`, expect.stringContaining('"status": "committed"'));
      wrote(F, '"publication": "unconfirmed"');
    }
    none(fake.verifyServing, fake.cleanup);
  }
);
it('delegates frame-group receipt validation to publication without an earlier duplicate pass', async () => {
  const { manifest, plan, files } = resume();
  for (const surface of manifest.surfaces) files.delete(localPath('output', surface.samples.shards[0]!.key));
  mockResumePlan(plan);
  await resumePublication(revision);
  none(fake.verifyReceipts, fake.verifyDependencies);
  expect(fake.publish).toHaveBeenCalledWith({}, 'output', expect.anything(), expect.objectContaining({ receiptsOnly: true }));
  fake.publish.mockClear();
  fake.publish.mockRejectedValueOnce(new Error('receipt mismatch'));
  await expect(resumePublication(revision)).rejects.toThrow('receipt mismatch');
  expect(fake.verifyReceipts).not.toHaveBeenCalled();
  expect(fake.publish).toHaveBeenCalledOnce();
});
it('rejects a prebranch grouped artifact at the recipe guard before receipt or numeric reads', async () => {
  const { plan } = resume();
  fake.identity.mockResolvedValueOnce({ recipe: { hash: 'b'.repeat(64) } });
  mockResumePlan(plan);
  await expect(resumePublication(revision)).rejects.toThrow('Resume recipe differs from current code/configuration');
  none(fake.verifyReceipts, fake.publish);
  expect(fake.readLocal.mock.calls.some(args => args.length > 1 && args[0].includes('/samples/'))).toBe(false);
});
it('resumes frame-group local payloads without remote shard receipts', async () => {
  const { manifest, plan, files } = resume();
  plan.groups = [plan.groups[0].slice(0, 3), plan.groups[0].slice(3)];
  for (const surface of manifest.surfaces) {
    const old = surface.samples.shards[0]!, original = files.get(localPath('output', old.key))!;
    files.delete(localPath('output', old.key));
    const counts = [3, manifest.frames.length - 3], shards: typeof surface.samples.shards = [];
    let firstFrame = 0;
    for (const [group, frameCount] of counts.entries()) {
      const channels = frameCount * surface.layers.length, bytes = Buffer.alloc(old.storedCells * channels * 5);
      for (let cell = 0; cell < old.storedCells; cell++) original.copy(bytes, cell * channels * 5,
        (cell * surface.samples.channelCount + firstFrame * surface.layers.length) * 5,
        (cell * surface.samples.channelCount + firstFrame * surface.layers.length + channels) * 5);
      const key = `builds/${manifest.model}/${manifest.buildId}/surfaces/${surface.id}/samples/g${group}-b0.bin`;
      files.set(localPath('output', key), bytes);
      shards.push({ ...old, group, firstFrame, frameCount, blockShard: 0, key, bytes: bytes.length, sha256: digest(bytes) });
      firstFrame += frameCount;
    }
    surface.samples = { ...surface.samples, format: 'frame-group-block-shards-v1', shards };
  }
  files.set(localPath('output', `builds/${manifest.model}/${manifest.buildId}/manifest.json`), Buffer.from(JSON.stringify(manifest)));
  mockResumePlan(plan);
  fake.verifyReceipts.mockRejectedValueOnce(new Error('missing shard receipts'));
  await resumePublication(revision);
  expect(fake.verifyReceipts).not.toHaveBeenCalled();
  expect(fake.publish).toHaveBeenCalledWith({}, 'output', expect.objectContaining({ version: 5 }), expect.objectContaining({ receiptsOnly: false }));
});
it.each([
  { defect: 'elapsed', metrics: { elapsedMs: BUILD_BUDGETS.elapsedMs + 1, peakRssBytes: 100_000_000, tiles: [1, 1, 1, 1, 1, 1, 1, 1] }, message: 'elapsedMs' },
  { defect: 'rss', metrics: { elapsedMs: 1000, peakRssBytes: BUILD_BUDGETS.peakRssBytes + 1, tiles: [1, 1, 1, 1, 1, 1, 1, 1] }, message: 'peakRssBytes' },
  { defect: 'invalid', metrics: { elapsedMs: -1, peakRssBytes: 0 }, message: 'missing or invalid' }
] as const)('rejects v5 publication with $defect budget metrics', async ({ metrics, message }) => {
  mockResumePlan(resume(metrics).plan);
  await expect(resumePublication(revision)).rejects.toThrow(message);
  expect(fake.publish).not.toHaveBeenCalled();
  wrote(F, message);
});
const manifestReadDenied = Object.assign(new Error('manifest read denied'), { code: 'EACCES' });
for (const row of [
  { name: 'reports incomplete retained shard output without rebuilding or publishing it', error: 'Resume artifact is incomplete: missing manifest.json',
    arrange: () => fake.readLocal.mockRejectedValueOnce(Object.assign(new Error('missing manifest'), { code: 'ENOENT' })),
    idle: [fake.identity, fake.plan, fake.shard, fake.finalize, fake.publish, fake.cleanup], writes: [[F, 'start a fresh forecast without resume-run-id']] },
  { name: 'preserves unrelated retained manifest read failures', arrange: () => fake.readLocal.mockRejectedValueOnce(manifestReadDenied),
    error: manifestReadDenied, idle: [fake.publish] },
  { name: 'refuses ambiguous downloaded build sets before any publication', error: 'exactly one', idle: [fake.publish],
    arrange: () => fake.directories.mockResolvedValueOnce([{ name: manifest.buildId, isDirectory: () => true }, { name: 'another', isDirectory: () => true }]) }
] satisfies Refusal[]) it(row.name, () => refuses(() => resumePublication(revision), row));

const repository = 'owner/repo';
const run = { id: 123, run_attempt: 2, path: '.github/workflows/forecast.yml', head_branch: 'main', head_sha: revision, event: 'repository_dispatch', status: 'completed', repository: { full_name: repository }, head_repository: { full_name: repository } };
it('accepts completed main publisher runs and returns their immutable source revision', () => {
  for (const event of ['workflow_dispatch', 'repository_dispatch']) expect(forecastArtifactRevision({ ...run, event }, repository, '123')).toBe(revision);
});
it('rejects lookalike artifacts from forks, other workflows, refs or uncompleted runs', () => {
  for (const patch of [{ event: 'pull_request' }, { head_branch: 'feature' }, { head_repository: { full_name: 'fork/repo' } }, { path: '.github/workflows/ci.yml' }, { status: 'in_progress' }, { id: 124 }]) {
    expect(() => forecastArtifactRevision({ ...run, ...patch }, repository, '123')).toThrow();
  }
});
it('verifies the completed source workflow before downloading a retained forecast', async () => {
  fake.gh.mockResolvedValueOnce(sha(JSON.stringify(run)));
  fake.readLocal.mockResolvedValueOnce(Buffer.from(JSON.stringify({ runId: '123', attempt: 2, model: 'gfs', environment: 'staging', revision })));
  await expect(downloadForecastArtifact('123')).resolves.toBe(revision);
  expect(fake.gh).toHaveBeenNthCalledWith(1, 'gh', ['api', 'repos/owner/repo/actions/runs/123'], { timeout: 15_000, maxBuffer: 1024 * 1024 });
  expect(fake.gh).toHaveBeenNthCalledWith(2, 'gh', ['run', 'download', '123', '--repo', 'owner/repo', '--name', 'forecast-gfs-123', '--dir', 'output'], { timeout: 300_000, maxBuffer: 1024 * 1024 });
  fake.gh.mockClear();
  fake.gh.mockResolvedValueOnce(sha(JSON.stringify({ ...run, head_branch: 'feature' })));
  await expect(downloadForecastArtifact('123')).rejects.toThrow('authorized main forecast');
  expect(fake.gh).toHaveBeenCalledTimes(1);
});
it('resumes a build made at the served commit, which differs from the run commit', async () => {
  const runCommit = 'c'.repeat(40), identity = { runId: '123', attempt: 2, model: 'gfs', environment: 'staging', revision: runCommit };
  const { plan } = resume();
  const download = (source?: string) => {
    fake.gh.mockResolvedValueOnce(sha(JSON.stringify({ ...run, head_sha: runCommit })));
    fake.readLocal.mockResolvedValueOnce(Buffer.from(JSON.stringify({ ...identity, source })));
    return downloadForecastArtifact('123');
  };
  await expect(download('main')).rejects.toThrow('not a commit SHA');
  await expect(download()).resolves.toBe(runCommit);
  await expect(resumePublication(runCommit)).rejects.toThrow('Resume source does not match');
  mockResumePlan(plan);
  await resumePublication(await download(revision));
  expect(fake.publish).toHaveBeenCalledOnce();
});
it('rejects a stale artifact from a previous run attempt', async () => {
  fake.gh.mockResolvedValueOnce(sha(JSON.stringify(run)));
  fake.readLocal.mockResolvedValueOnce(Buffer.from(JSON.stringify({ runId: '123', attempt: 1, model: 'gfs', environment: 'staging', revision })));
  await expect(downloadForecastArtifact('123')).rejects.toThrow('run attempt');
});

it('orders the served commit against the run commit on main, and refuses any other order', async () => {
  const served = 'b'.repeat(40);
  for (const [status, serves] of [['identical', true], ['ahead', true], ['behind', false]] as const) {
    fake.gh.mockClear().mockResolvedValueOnce(sha(`${status}\n`));
    await expect(servesRevision(served)).resolves.toBe(serves);
    expect(fake.gh).toHaveBeenCalledWith('gh', ['api', `repos/owner/repo/compare/${revision}...${served}`, '--jq', '.status'], expect.objectContaining({ timeout: 15_000 }));
  }
  fake.gh.mockResolvedValueOnce(sha('diverged\n'));
  await expect(servesRevision(served)).rejects.toThrow('Cannot order');
  await expect(servesRevision('main')).rejects.toThrow('not a commit SHA');
});

const shardStorage = () => ({ get: vi.fn(), head: vi.fn(), put: vi.fn(), list: vi.fn(), delete: vi.fn() });
it('verifies HRDPS paged coverage receipts through shard storage and rejects unplanned reads', async () => {
  const { plan, files, manifest: fixture } = v5ResumeFixture();
  plan.model = 'hrdps';
  plan.createdAt = new Date().toISOString();
  plan.deadlineAt = new Date(Date.now() + BUILD_BUDGETS.elapsedMs).toISOString();
  const prefix = `coverage/${plan.coverageHash}`;
  const sparse = files.get(localPath('output', `${prefix}/sparse.bin`))!;
  const paged = await encodePagedSparseCoverage(decodeSparseCoverage(sparse), fixture.surfaces[0]!.grid, plan.coverageHash, digest(sparse));
  const objects = new Map([
    ...['manifest.json', 'sparse.bin', 'tiles.bin'].map(name => [`${prefix}/${name}`, files.get(localPath('output', `${prefix}/${name}`))!] as const),
    [`${prefix}/paged-v1/root.json`, Buffer.from(paged.rootBytes)],
    ...paged.pages.map((bytes, index) => [`${prefix}/paged-v1/p${index}.bin`, Buffer.from(bytes)] as const),
    [plan.wholeDomain.terrain.key, files.get(localPath('output', plan.wholeDomain.terrain.key))!],
    [`terrain/prepared/reference/${'b'.repeat(64)}/manifest.json`, Buffer.from('{}')],
    [`terrain/prepared/reference/${'b'.repeat(64)}/ridge-0.f32`, Buffer.alloc(4)]
  ]);
  plan.dependencies = [...objects].map(([key, bytes]) => ({ key, bytes: bytes.length, sha256: digest(bytes), etag: `etag-${key}` }));
  const receipts = [...plan.dependencies];
  const forbidden = ['catalog/hrdps/latest.json', `${prefix}/../manifest.json`, `${prefix}/paged-v1/../root.json`];
  plan.dependencies.push(...forbidden.map(key => ({ ...receipts[0]!, key })));
  vi.stubEnv('MODEL', plan.model);
  fake.readLocal.mockResolvedValue(Buffer.from(JSON.stringify(plan)));
  fake.readPlan.mockResolvedValue(plan);
  const storage = shardStorage();
  storage.head.mockImplementation(async (key: string) => {
    const receipt = receipts.find(item => item.key === key)!;
    return { size: receipt.bytes, etag: receipt.etag, metadata: { sha256: receipt.sha256 } };
  });
  fake.shard.mockImplementationOnce(async (_plan, _shard, { store, signal }) => {
    await verifyObjectReceipts(store, receipts, signal);
    for (const { key } of receipts) await store.get(key);
    for (const key of [...forbidden, `${prefix}/paged-v1/p999.bin`, `coverage/${'a'.repeat(64)}/manifest.json`, `terrain/prepared/${'a'.repeat(64)}/manifest.json`, `terrain/prepared/reference/${'a'.repeat(64)}/manifest.json`, `terrain/prepared/reference/${'b'.repeat(64)}/../manifest.json`]) {
      expect(() => store.get(key)).toThrow('cannot read');
      expect(() => store.head(key)).toThrow('cannot read');
    }
  });
  await runForecastShard(0, storage);
  expect(storage.head.mock.calls.map(([key]) => key)).toEqual(receipts.map(item => item.key));
  expect(storage.get.mock.calls.map(([key]) => key)).toEqual(receipts.map(item => item.key));
});
it('restricts shard writes to conditional immutable build objects', async () => {
  const storage = shardStorage();
  fake.shard.mockImplementationOnce(async (_plan, _shard, { store }) => {
    await expect(store.put('catalog/gfs/latest.json', new Uint8Array(1), { ifNoneMatch: '*' })).rejects.toThrow('immutable build key');
    await expect(store.put(`builds/gfs/${manifest.buildId}/a`, new Uint8Array(1), {})).rejects.toThrow('immutable build key');
    expect(() => store.get('catalog/gfs/latest.json')).toThrow('cannot read');
    await expect(store.delete(['x'])).rejects.toThrow('cannot delete');
    await store.put(`builds/gfs/${manifest.buildId}/a`, new Uint8Array(1), { ifNoneMatch: '*' });
  });
  await runForecastShard(0, storage);
  expect(storage.put).toHaveBeenCalledTimes(1);
});
it('permits only the configured source cycle when a public model has a separate producer identity', async () => {
  const product = getProduct('av-wrf')!, cycle = '2026-11-13T00:00:00.000Z';
  const sourcePrefix = privateUpstreamPrefix(sourceModelId(product), sourceCycleParts(cycle));
  const plan = { model: product.modelId, buildId: manifest.buildId, cycle, createdAt: new Date().toISOString(), deadlineAt: new Date(Date.now() + BUILD_BUDGETS.elapsedMs).toISOString(),
    sourcePin: { key: `${sourcePrefix}_ready.json`, bytes: 55, sha256: 'a'.repeat(64) } };
  vi.stubEnv('MODEL', product.modelId);
  fake.readLocal.mockResolvedValue(Buffer.from(JSON.stringify(plan)));
  fake.readPlan.mockResolvedValue(plan);
  const storage = shardStorage();
  fake.shard.mockImplementationOnce(async (_plan, _shard, { store }) => {
    await store.get(plan.sourcePin.key);
    for (const key of [`upstream/${product.modelId}/20261113/00/_ready.json`, 'upstream/other-source/20261113/00/_ready.json', `${sourcePrefix}../_ready.json`]) {
      expect(() => store.get(key)).toThrow('cannot read');
    }
  });
  await runForecastShard(0, storage);
  expect(storage.get).toHaveBeenCalledExactlyOnceWith(plan.sourcePin.key);
});
it('runs a worker without constructing publication storage or resolving another cycle', async () => {
  vi.stubEnv('TERRAIN_CATALOG_REF', 'not JSON');
  await runForecastShard(2);
  expect(fake.shard).toHaveBeenCalledWith('output/plan.json', 2, { out: 'output', cacheDir: '.cache/gfs', signal: expect.any(AbortSignal), store: undefined });
  none(fake.storage, fake.discover, fake.publish);
});
it('logs shard phase timings from the completed receipt', async () => {
  const log = quiet('log'), phasesMs = { acquireMs: 10, deriveMs: 20, packMs: 3, renderMs: 40 };
  fake.readLocal.mockImplementation(async (path: string) => Buffer.from(JSON.stringify(path === 'output/shards/2/receipt.json'
    ? { metrics: { phasesMs, acquisition: { downloads: 4, downloadMs: 12.6, source: 'hpfx', transport: { bytes: 7, hosts: ['a'] } } } } : manifest)));
  await runForecastShard(2);
  const entry = JSON.parse(log.mock.calls.map(([line]) => String(line)).find(line => line.includes('"forecast-stage"'))!);
  expect(entry).toMatchObject({ phase: 'shard', shard: 2, outcome: 'complete', phasesMs, acquisition: { downloads: 4, downloadMs: 13, 'transport.bytes': 7 } });
  expect(entry.acquisition).not.toHaveProperty('source');
});
it('cancels the shard and removes its signal handlers', async () => {
  const before = process.listenerCount('SIGTERM');
  fake.shard.mockImplementationOnce(async (_plan, _shard, { signal }) => { sigterm(); signal.throwIfAborted(); });
  await expect(runForecastShard(0)).rejects.toThrow('Forecast shard interrupted');
  expect(process.listenerCount('SIGTERM')).toBe(before);
  expect(fake.storage).not.toHaveBeenCalled();
});
it('rejects a plan for another workflow model before worker computation or finalization', async () => {
  fake.readLocal.mockResolvedValue(Buffer.from(JSON.stringify({ model: 'other-model' })));
  await expect(runForecastShard(0)).rejects.toThrow('workflow model');
  await expect(finalizeAndPublish()).rejects.toThrow('workflow model');
  none(fake.shard, fake.finalize, fake.publish);
});

function digest(data: Uint8Array | string): string { return createHash('sha256').update(data).digest('hex'); }

function v5ResumeFixture(metrics?: Record<string, unknown>, execution?: { zoom: number; workers: number; masterZoom: number }): { manifest: ManifestV5; plan: BuildPlan; files: Map<string, Buffer> } {
  const base = fixtureManifestV5();
  const grid = { kind: 'regular-latlon' as const, width: 34, height: 17, earthRadiusM: 6371229, lon0: -10, lat0: 10, dx: 0.1, dy: -0.1, wrapLongitude: false };
  const gridHash = digest(canonicalGridJson(grid)), blockCount = 3;
  const output = new Uint8Array(blockCount * 32);
  for (let block = 0; block < blockCount; block++) output[block * 32] = 1;
  const coverage = createSparseCoverage({ width: grid.width, height: grid.height, wrapLongitude: grid.wrapLongitude, gridHash,
    blockIds: Uint32Array.of(0, 2, 3), offsets: Uint32Array.of(0, 1, 2, 3), output, halo: new Uint8Array(output.length) });
  const maxZoom = execution?.masterZoom ?? 7, renderZoom = execution?.zoom ?? maxZoom;
  const sparse = encodeSparseCoverage(coverage), tiles = new Uint8Array(Math.ceil(((4 ** (maxZoom + 1) - 1) / 3) / 8));
  tiles.set([1, 2, 3]);
  const descriptor = Buffer.from(JSON.stringify({ version: 2, id: 'fine', grid, gridHash, bounds: base.descriptors.bounds,
    policy: 'fixture', maxZoom, supportHaloCells: 1, sampleLayout: { format: 'cell-major-block-shards-v1', blockSize: 16 },
    files: { sparse: { bytes: sparse.length, sha256: digest(sparse) }, tiles: { bytes: tiles.length, sha256: digest(tiles) } } }));
  const coverageHash = digest(descriptor), maskKey = `coverage/${coverageHash}/manifest.json`, prefix = `coverage/${coverageHash}`;
  const terrainDataId = 'd'.repeat(64);
  const terrainBytes = Buffer.from(JSON.stringify({ version: 2, dataId: terrainDataId, grid, gridHash, coverageHash, layoutVersion: 1, cells: 3 }));
  const terrainSha = digest(terrainBytes), terrainKey = `terrain/prepared/${terrainSha}/manifest.json`;
  const surface = (id: 'native' | 'fine', layers: ManifestV5['layers']) => {
    const channelCount = base.frames.length * layers.length, storedCells = 3;
    const bytes = Buffer.alloc(storedCells * channelCount * 5, 1);
    const shard = { group: 0, firstFrame: 0, frameCount: base.frames.length, blockShard: 0, firstBlock: 0, blockCount, storedCells, bytes: bytes.byteLength, sha256: digest(bytes), key: `builds/${base.model}/${base.buildId}/surfaces/${id}/samples/g0-b0.bin` };
    return { id, kind: id, grid, gridHash, coverage: { id: 'fine', hash: coverageHash, maskKey, maxZoom: renderZoom, gridHash }, layers,
      samples: { format: 'frame-group-block-shards-v1' as const, blockSize: 16 as const, channelOrder: 'frame-then-layer' as const, channelCount,
        coverageHash, blockCount, storedCells, shards: [shard] },
      ...(id === 'fine' ? { terrain: { dataId: terrainDataId, key: terrainKey, sha256: terrainSha, verticalDatum: 'EGM2008', surface: 'DSM', gridHash, coverageHash, layoutVersion: 1 as const } } : {}),
      file: bytes };
  };
  const native = surface('native', ['precip-rate']), fine = surface('fine', ['usable-lift-msl', 'usable-lift-agl']);
  const { file: nativeFile, ...nativeSurface } = native, { file: fineFile, ...fineSurface } = fine;
  const counts = Array.from({ length: renderZoom + 1 }, (_, z) => expectedTiles({ tiles, maxZoom }, z).length);
  const coveredTiles = counts.reduce((sum, count) => sum + count, 0);
  metrics = { renderer: { native: { tiles: coveredTiles * base.frames.length * native.layers.length },
    fine: { tiles: coveredTiles * base.frames.length * fine.layers.length } },
  ...(metrics ?? { elapsedMs: 1000, peakRssBytes: 100_000_000, tiles: counts }) };
  const archiveBytes = Buffer.from('fixture archive'), archiveHash = digest(archiveBytes);
  const artifacts = base.artifacts.map(artifact => ({ ...artifact, tilesSha256: archiveHash }));
  const manifest = manifestV5Schema.parse({ version: 5, descriptors: base.descriptors, recipe: { ...base.recipe, sourceRevision: revision, sourceDirty: false }, model: base.model,
    buildId: base.buildId, cycle: base.cycle, createdAt: base.createdAt, expiresAt: base.expiresAt, method: base.method,
    frames: base.frames, layers: base.layers, artifacts, source: base.source, tool: base.tool,
    palettes: base.palettes, metrics, surfaces: [nativeSurface, fineSurface] });
  const plan: BuildPlan = { version: 2, model: manifest.model, buildId: manifest.buildId, cycle: manifest.cycle, preparation: { elapsedMs: 0, peakRssBytes: 0 },
    createdAt: manifest.createdAt, deadlineAt: new Date(Date.parse(manifest.createdAt) + BUILD_BUDGETS.elapsedMs).toISOString(), coverageHash, providerId: 'fixture-provider', recipe: structuredClone(manifest.recipe),
    groups: [manifest.frames.map(frame => Number(frame.id.slice(1)))],
    execution: { zoom: renderZoom, workers: execution?.workers ?? getProduct('gfs')!.execution.workers },
    wholeDomain: { k: 10, nativeCoverageHash: coverageHash, fineCoverage: { id: 'fine', hash: coverageHash, maskKey, maxZoom, gridHash },
      terrain: { key: terrainKey, sha256: terrainSha, bytes: terrainBytes.length, arrayBytes: 15 } } };
  const files = new Map<string, Buffer>([
    [localPath('output', maskKey), descriptor], [localPath('output', `${prefix}/sparse.bin`), Buffer.from(sparse)],
    [localPath('output', `${prefix}/tiles.bin`), Buffer.from(tiles)], [localPath('output', nativeSurface.samples.shards[0]!.key), nativeFile],
    [localPath('output', fineSurface.samples.shards[0]!.key), fineFile], [localPath('output', terrainKey), terrainBytes],
    ...artifacts.map(artifact => [localPath('output', artifact.tilesKey), archiveBytes] as const),
    [localPath('output', `builds/${manifest.model}/${manifest.buildId}/manifest.json`), Buffer.from(JSON.stringify(manifest))],
    [resolve('output/plan.json'), Buffer.from(JSON.stringify(plan))]
  ]);
  return { manifest, plan, files };
}

describe('publication probes', () => {
  function prepare() {
    const store = { put: vi.fn(), delete: vi.fn() };
    fake.storage.mockReturnValue(store);
    const entry = { buildId: manifest.buildId, cycle: manifest.cycle, expiresAt: manifest.expiresAt, manifestKey: 'manifest' };
    const active = { seq: 2, kind: 'publish', buildId: manifest.buildId, previousBuildId: 'previous', cycle: manifest.cycle, intentAt: manifest.createdAt };
    const restored = { ...active, kind: 'rollback', seq: 3, buildId: 'previous' };
    fake.publish.mockImplementationOnce(async (_store, _root, _manifest, { preflight, onActivation }) => {
      await preflight(manifest, entry, 'a'.repeat(64));
      onActivation({ epoch: 1, activation: active });
    });
    const current = (activation: typeof active) => ({ pointer: { epoch: 1, activations: [activation], latestBuildId: activation.buildId }, etag: 'now' });
    fake.pointer.mockResolvedValue(current(active));
    fake.rollback.mockImplementation(async (_store, _model, _target, _auth, _now, { preflight, onActivation }) => {
      await preflight({ ...manifest, buildId: 'previous' }, { ...entry, buildId: 'previous' }, 'b'.repeat(64));
      fake.pointer.mockResolvedValue(current(restored));
      onActivation({ epoch: 1, activation: restored });
    });
    fake.probe.mockReset().mockResolvedValue(manifest);
    return store;
  }

  it('revokes admission and skips verification and cleanup after a failed preflight', async () => {
    const store = prepare();
    fake.probe.mockRejectedValueOnce(new Error('candidate invalid'));
    await expect(finalizeAndPublish()).rejects.toThrow('candidate invalid');
    expect(store.delete).toHaveBeenCalledWith([store.put.mock.calls[0][0]], expect.any(AbortSignal));
    none(fake.verifyServing, fake.cleanup, fake.rollback);
  });

  it('keeps a slow serving check out of recovery even with a recorded activation', async () => {
    prepare();
    fake.verifyServing.mockRejectedValueOnce(new ServingSlow('timeout'));
    await finalizeAndPublish();
    expect(fake.probe).toHaveBeenCalledOnce();
    none(fake.rollback);
  });

  it.each(['repeat', 'mixed', 'transient', 'changed', 'corrupt manifest', 'latest unavailable', 'recovery failure', 'no predecessor'])(
    'requires two matching pinned faults and one recovery attempt for %s', async reason => {
      const store = prepare();
      const latest = vi.spyOn(ApiClient.prototype, 'latest').mockResolvedValue({
        manifest: { ...manifest, buildId: reason === 'changed' ? 'another' : manifest.buildId }, expiresAtMs: 0, templates: {}
      });
      if (reason === 'corrupt manifest') latest.mockRejectedValueOnce(new ApiError(503, 'publication-invalid', 'Invalid manifest'));
      if (reason === 'latest unavailable') latest.mockRejectedValueOnce(new ApiError(503, 'publication-unavailable', 'Unavailable'));
      const headers = { 'cache-control': 'private, no-store', 'x-av-probe': '1' };
      const fetch = vi.fn(async () => Response.json({ title: reason === 'transient' ? 'server-error' : 'publication-invalid', detail: 'corruption' }, { status: 503, headers }));
      vi.stubGlobal('fetch', fetch);
      fake.verifyServing.mockRejectedValueOnce(new Error('invalid content'));
      if (reason === 'recovery failure') fake.verifyServing.mockRejectedValueOnce(new Error('unreachable'));
      if (reason === 'no predecessor') fake.rollback.mockRejectedValueOnce(new Error('Rollback target is not retained'));
      fake.probe.mockResolvedValueOnce(manifest);
      const resource = reason === 'corrupt manifest' ? '' : '/sample';
      for (const path of [resource, reason === 'mixed' ? '/profile' : resource]) {
        fake.probe.mockImplementationOnce(async ({ fetchImpl }) => fetchImpl(`https://api.example/v1/models/gfs/runs/${manifest.buildId}${path}`));
      }
      try {
        await expect(finalizeAndPublish()).rejects.toThrow('serving verification failed');
        expect(store.delete).toHaveBeenCalledTimes(fake.probe.mock.calls.length);
        if (['repeat', 'corrupt manifest', 'recovery failure', 'no predecessor'].includes(reason)) {
          expect(fake.rollback).toHaveBeenCalledOnce();
          expect(fake.rollback.mock.calls[0][5].guard).toMatchObject({ epoch: 1, activation: { seq: 2 }, etag: 'now' });
          wrote(`${B}serving.json`, '"recovery"');
          if (reason === 'no predecessor') wrote(`${B}serving.json`, 'not retained');
          else {
            expect(fake.verifyServing).toHaveBeenCalledTimes(2);
            wrote(`${B}serving.json`, '"restored"');
            wrote(`${B}serving.json`, reason === 'recovery failure' ? '"seq": 3' : '"status": "verified"');
          }
        } else none(fake.rollback);
      } finally { latest.mockRestore(); vi.unstubAllGlobals(); }
    }
  );

  it.each(['/sample', '/data/frame-0'])(
    'retries a busy 503 with Retry-After once and publishes for %s', async route => {
      vi.useFakeTimers();
      const store = prepare();
      const headers = { 'cache-control': 'private, no-store', 'x-av-probe': '1' };
      const firstFetch = deferred<void>();
      const fetch = vi.fn()
        .mockImplementationOnce(async () => {
          firstFetch.resolve();
          return Response.json({ title: 'resource-limit', detail: 'Serving resource budget exceeded' }, { status: 503, headers: { ...headers, 'retry-after': '1' } });
        })
        .mockResolvedValueOnce(Response.json({ ok: true }, { status: 200, headers }));
      vi.stubGlobal('fetch', fetch);
      fake.probe.mockImplementationOnce(async ({ fetchImpl }) => {
        const response = await fetchImpl(`https://api.example/v1/models/gfs/runs/${manifest.buildId}${route}`);
        expect(response.status).toBe(200);
        return manifest;
      });
      try {
        const run = finalizeAndPublish();
        await firstFetch.promise;
        await vi.advanceTimersByTimeAsync(999);
        expect(fetch).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        await run;
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(fake.verifyServing).toHaveBeenCalledOnce();
        expect(store.delete).toHaveBeenCalledOnce();
      } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
    }
  );

  it('fails before moving the pointer when a busy 503 persists', async () => {
    vi.useFakeTimers();
    const store = prepare();
    const headers = { 'cache-control': 'private, no-store', 'x-av-probe': '1', 'retry-after': '1' };
    const firstFetch = deferred<void>();
    const fetch = vi.fn(async () => {
      firstFetch.resolve();
      return Response.json({ title: 'resource-limit', detail: 'Serving resource budget exceeded' }, { status: 503, headers });
    });
    vi.stubGlobal('fetch', fetch);
    fake.probe.mockImplementationOnce(async ({ fetchImpl }) => fetchImpl(`https://api.example/v1/models/gfs/runs/${manifest.buildId}/sample`));
    try {
      const run = finalizeAndPublish();
      const rejection = expect(run).rejects.toThrow('Worker unavailable during publication probe');
      await firstFetch.promise;
      await vi.advanceTimersByTimeAsync(1000);
      await rejection;
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(store.delete).toHaveBeenCalledOnce();
      none(fake.verifyServing, fake.cleanup, fake.rollback);
    } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
  });

  it('retries a 5xx without probe headers once, but fails immediately on a 2xx or 4xx without headers', async () => {
    vi.useFakeTimers();
    prepare();
    const headers = { 'cache-control': 'private, no-store', 'x-av-probe': '1' };
    const firstFetch = deferred<void>();
    const fetch = vi.fn()
      .mockImplementationOnce(async () => {
        firstFetch.resolve();
        return new Response('bad gateway', { status: 502 });
      })
      .mockResolvedValueOnce(Response.json({ ok: true }, { status: 200, headers }))
      .mockResolvedValueOnce(new Response('not found', { status: 404 }));
    vi.stubGlobal('fetch', fetch);
    fake.probe.mockImplementationOnce(async ({ fetchImpl }) => {
      const ok = await fetchImpl(`https://api.example/v1/models/gfs/runs/${manifest.buildId}/sample`);
      expect(ok.status).toBe(200);
      return manifest;
    });
    try {
      const run = finalizeAndPublish();
      await firstFetch.promise;
      await vi.advanceTimersByTimeAsync(1000);
      await run;
      expect(fetch).toHaveBeenCalledTimes(2);

      prepare();
      fake.probe.mockImplementationOnce(async ({ fetchImpl }) => fetchImpl(`https://api.example/v1/models/gfs/runs/${manifest.buildId}/sample`));
      await expect(finalizeAndPublish()).rejects.toThrow('Worker lacks private publication probes');
      expect(fetch).toHaveBeenCalledTimes(3);
    } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
  });

  it('does not wait past the probe lifetime when Retry-After exceeds remaining time', async () => {
    vi.useFakeTimers();
    prepare();
    const headers = { 'cache-control': 'private, no-store', 'x-av-probe': '1', 'retry-after': '120' };
    const fetch = vi.fn(async () => Response.json({ title: 'resource-limit', detail: 'busy' }, { status: 503, headers }));
    vi.stubGlobal('fetch', fetch);
    fake.probe.mockImplementationOnce(async ({ fetchImpl }) => fetchImpl(`https://api.example/v1/models/gfs/runs/${manifest.buildId}/sample`));
    try {
      await expect(finalizeAndPublish()).rejects.toThrow('Worker unavailable during publication probe');
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
  });

  it('publishes with a warning without logging the nonce or secret when probe cleanup fails', async () => {
    const store = prepare();
    const warn = quiet('warn');
    store.delete.mockImplementationOnce(async ([key]: string[]) => {
      throw new Error(`Object deletion failed: ${key}`);
    });
    try {
      await finalizeAndPublish();
      expect(fake.verifyServing).toHaveBeenCalledOnce();
      expect(fake.cleanup).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledOnce();
      const [key, raw] = store.put.mock.calls[0] as [string, Uint8Array];
      const nonce = key.replace(/^publication-probes\/|\.json$/g, '');
      const { secret } = JSON.parse(new TextDecoder().decode(raw)) as { secret: string };
      const logged = String(warn.mock.calls[0]?.[0] ?? '');
      expect(logged).not.toContain(nonce);
      expect(logged).not.toContain(secret);
    } finally { warn.mockRestore(); }
  });

  it('reaches the second recovery probe and rollback when probe cleanup fails', async () => {
    const store = prepare();
    const warn = quiet('warn');
    const latest = vi.spyOn(ApiClient.prototype, 'latest').mockResolvedValue({ manifest, expiresAtMs: 0, templates: {} });
    const headers = { 'cache-control': 'private, no-store', 'x-av-probe': '1' };
    const fetch = vi.fn(async () => Response.json({ title: 'publication-invalid', detail: 'corruption' }, { status: 503, headers }));
    vi.stubGlobal('fetch', fetch);
    fake.verifyServing.mockRejectedValueOnce(new Error('invalid content'));
    fake.probe.mockResolvedValueOnce(manifest);
    for (let i = 0; i < 2; i++) {
      fake.probe.mockImplementationOnce(async ({ fetchImpl }) => fetchImpl(`https://api.example/v1/models/gfs/runs/${manifest.buildId}/sample`));
    }
    store.delete.mockResolvedValueOnce(undefined).mockRejectedValue(new Error('delete timed out'));
    try {
      await expect(finalizeAndPublish()).rejects.toThrow('serving verification failed');
      expect(fake.rollback).toHaveBeenCalledOnce();
      expect(fake.verifyServing).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledTimes(3);
    } finally { warn.mockRestore(); latest.mockRestore(); vi.unstubAllGlobals(); }
  });
});
