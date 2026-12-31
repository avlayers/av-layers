import { waitFor } from '~tests/wait-for.js';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { encodeBoundedJson, getProvenanceReference, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS, type CoverageMask, type ProductDefinition } from '@av/contracts';
import type { ForecastProvider } from './provider.js';
import { syntheticWholeDomain } from '../../../scripts/fixtures/whole-domain.js';
import { CYCLE, fixtureProvider, mask, product, publicationStore, readManifest } from '../parallel-fixtures.js';
import { useTempDirs } from '~tests/temp-dirs.js';
import { workflowAuthority } from './authority.js';
import { buildShard, createBuildPlan, finalizeBuild, verifyBuildReceipts } from './parallel.js';
import { writeImmutable } from './immutable-upload.js';
import { publish } from './publication.js';
import { assertValidatedBuild, validateBuild } from './validate.js';
import { BUILD_BUDGETS } from './capacity.js';
import { sha256 } from './local-file.js';
import * as identity from './identity.js';

const temp = useTempDirs();

/** While set, `gfs` resolves to the fixture build, so `publish` loads its inputs the way production does. */
const registered = vi.hoisted(() => ({ inputs: undefined as undefined | { product: ProductDefinition; provider: ForecastProvider; mask: CoverageMask; fine: Awaited<ReturnType<typeof syntheticWholeDomain>>['fine'] } }));
vi.mock('@av/contracts/models', async importOriginal => {
  const actual = await importOriginal<typeof import('@av/contracts/models')>();
  return { ...actual, getProduct: (id: string) => id === 'gfs' && registered.inputs ? registered.inputs.product : actual.getProduct(id) };
});
vi.mock('./providers.js', async importOriginal => {
  const actual = await importOriginal<typeof import('./providers.js')>();
  return { ...actual, getForecastProvider: (...args: Parameters<typeof actual.getForecastProvider>) => registered.inputs?.provider ?? actual.getForecastProvider(...args) };
});
vi.mock('./coverage.js', async importOriginal => {
  const actual = await importOriginal<typeof import('./coverage.js')>();
  return { ...actual, loadCoverage: async (...args: Parameters<typeof actual.loadCoverage>) => registered.inputs?.mask ?? actual.loadCoverage(...args) };
});
vi.mock('./whole-domain/coverage.js', async importOriginal => {
  const actual = await importOriginal<typeof import('./whole-domain/coverage.js')>();
  return { ...actual, loadBundledFineCoverage: async (...args: Parameters<typeof actual.loadBundledFineCoverage>) => registered.inputs?.fine ?? actual.loadBundledFineCoverage(...args) };
});

// Force multiple serving shards on the small grid to exercise the HEAD limit.
vi.mock('@av/records/sample-pack', async importOriginal => {
  const actual = await importOriginal<typeof import('@av/records/sample-pack')>();
  return { ...actual, prepareShardedSamplePackLayout: (...args: Parameters<typeof actual.prepareShardedSamplePackLayout>) =>
    actual.prepareShardedSamplePackLayout(args[0], args[1], args[2], 5000, args[4]) };
});

let sealedRoot: string;
async function buildReceiptFixture() {
  const configured: ProductDefinition = { ...product, modelId: 'gfs', frameHours: [12, 24], terrainSubdivisionFactor: 4,
    layers: [...product.layers, 'sfc-temp-c'], execution: { ...product.execution, workers: 0 } };
  sealedRoot = await mkdtemp(join(tmpdir(), 'av-wd-remote-receipts-'));
  const wholeDomain = await syntheticWholeDomain(sealedRoot, configured);
  const inputs = { out: sealedRoot, product: configured, mask, provider: fixtureProvider().provider, store: publicationStore() };
  const plan = await createBuildPlan({ ...inputs, cycle: CYCLE, wholeDomain, shards: 2, numericWind: true });
  for (let shard = 0; shard < plan.groups.length; shard++) await buildShard({ ...inputs, plan, shard });
  return { inputs, plan, fine: wholeDomain.fine, manifest: await readManifest(await finalizeBuild({ ...inputs, plan })) };
}
let receiptFixture: Awaited<ReturnType<typeof buildReceiptFixture>>;
beforeAll(async () => { receiptFixture = await buildReceiptFixture(); }, 60_000);
afterAll(async () => { if (sealedRoot) await rm(sealedRoot, { recursive: true, force: true }); });

it('uses persisted upload receipts and hashes when the record is missing', async () => {
  const { inputs, plan, manifest } = receiptFixture, out = await temp.dir('av-parallel-test-'), store = publicationStore();
  await cp(inputs.out, out, { recursive: true });
  store.objects = new Map(inputs.store.objects);
  const keys = new Set(manifest.surfaces.flatMap(surface => surface.samples.shards.map(shard => shard.key)));
  const get = vi.spyOn(store, 'get');
  await verifyBuildReceipts(out, manifest, store, undefined, inputs);
  expect(get.mock.calls.filter(([key]) => keys.has(key))).toHaveLength(0);
  await rm(join(out, `builds/${plan.model}/${plan.buildId}/serving-receipts.json`));
  get.mockClear();
  await verifyBuildReceipts(out, manifest, store, undefined, inputs);
  expect(get.mock.calls.filter(([key]) => keys.has(key))).toHaveLength(keys.size);
  const key = [...keys][0]!, original = store.objects.get(key)!;
  const bytes = Uint8Array.from(original.bytes); bytes[0] ^= 1;
  store.objects.set(key, { ...original, bytes, etag: 'tampered' });
  await expect(verifyBuildReceipts(out, manifest, store, undefined, inputs)).rejects.toThrow('Remote object hash mismatch');
  get.mockRestore();
}, 60_000);

it('HEADs non-map-data worker objects and lists map-data on a receipts-only resume', async () => {
  const { inputs, manifest } = receiptFixture, store = publicationStore();
  store.objects = new Map(inputs.store.objects);
  const head = vi.spyOn(store, 'head'), list = vi.spyOn(store, 'list');
  const objects = await verifyBuildReceipts(inputs.out, manifest, store, undefined, inputs);
  await validateBuild(inputs.out, manifest, inputs.mask, inputs.product, { store, objects });
  // Serving shards also take the HEAD that proves their ETag; map-data/ objects are checked by listing in validateBuild.
  const serving = new Set(manifest.surfaces.flatMap(surface => surface.samples.shards.map(shard => shard.key)));
  const mapDataPrefix = `builds/${manifest.model}/${manifest.buildId}/map-data/`;
  const heads = new Map<string, number>();
  for (const [key] of head.mock.calls) heads.set(key, (heads.get(key) ?? 0) + 1);
  for (const { key } of objects) {
    const expected = key.startsWith(mapDataPrefix)
      ? (key.endsWith('/map-data/layout.json') ? 1 : undefined)
      : (serving.has(key) || key.endsWith('/map-data.json') ? 2 : 1);
    expect([key, heads.get(key)]).toEqual([key, expected]);
  }
  expect(list).toHaveBeenCalledExactlyOnceWith(mapDataPrefix, undefined);
}, 60_000);

it('rejects changed serving object identity against a persisted receipt', async () => {
  const { inputs, manifest } = receiptFixture, store = publicationStore();
  store.objects = new Map(inputs.store.objects);
  const key = manifest.surfaces[0].samples.shards[0].key, original = store.objects.get(key)!;
  const bytes = Uint8Array.from(original.bytes); bytes[0] ^= 1;
  store.objects.set(key, { ...original, bytes, etag: 'tampered' });
  await expect(verifyBuildReceipts(inputs.out, manifest, store, undefined, inputs)).rejects.toThrow('Remote object receipt mismatch');
}, 60_000);

it.each(['complete', 'failure', 'abort'] as const)('bounds serving receipt HEADs and drains admitted work: %s', async mode => {
  const controller = new AbortController(), pending = new Map<string, { resolve(): void; reject(error: Error): void }>();
  let running: ReturnType<typeof verifyBuildReceipts> | undefined;
  try {
    const { inputs, manifest } = receiptFixture;
    const store = publicationStore();
    store.objects = new Map(inputs.store.objects);
    const keys = manifest.surfaces.flatMap(surface => surface.samples.shards.map(shard => shard.key)), serving = new Set(keys);
    expect(keys.length).toBeGreaterThan(4);
    const head = store.head.bind(store), started: string[] = [];
    let active = 0, peak = 0, settled = false;
    vi.spyOn(store, 'head').mockImplementation(async key => {
      if (!serving.has(key)) return head(key);
      started.push(key); active++; peak = Math.max(peak, active);
      try {
        await new Promise<void>((resolve, reject) => { pending.set(key, { resolve, reject }); });
        return await head(key);
      } finally { active--; }
    });
    running = verifyBuildReceipts(inputs.out, manifest, store, controller.signal, inputs);
    void running.then(() => { settled = true; }, () => { settled = true; });
    await waitFor(() => expect(pending.size).toBe(4));
    if (mode === 'complete') {
      let completed = 0;
      while (completed < keys.length) {
        const batch = [...pending.values()]; pending.clear(); completed += batch.length;
        for (const gate of batch.reverse()) gate.resolve();
        if (completed < keys.length) await waitFor(() => expect(pending.size).toBe(Math.min(4, keys.length - completed)));
      }
      const objects = await running;
      expect(objects.slice(0, keys.length).map(object => object.key)).toEqual(keys);
    } else {
      const error = new Error(`receipt HEAD ${mode}`);
      if (mode === 'failure') { pending.get(keys[0])!.reject(error); pending.delete(keys[0]); }
      else controller.abort(error);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(settled).toBe(false);
      expect(started).toHaveLength(4);
      for (const gate of pending.values()) gate.resolve(); pending.clear();
      await expect(running).rejects.toThrow(error.message);
      expect(started).toHaveLength(4);
    }
    expect(peak).toBe(4); expect(active).toBe(0);
  } finally {
    controller.abort(new Error('receipt HEAD test cleanup'));
    for (const gate of pending.values()) gate.resolve();
    await running?.catch(() => {});
  }
}, 60_000);

it('resumes identical producer receipts across commits while workers and finalizers keep their revision pin', async () => {
  const { inputs, plan, manifest } = receiptFixture;
  const originalPlan = await readFile(join(inputs.out, 'plan.json'));
  const originalManifest = structuredClone(manifest), originalIdentity = identity.buildIdentity;
  const currentRevision = 'b'.repeat(40);
  expect(currentRevision).not.toBe(plan.recipe.sourceRevision);
  vi.spyOn(identity, 'buildIdentity').mockImplementation(async (...args) => {
    const result = await originalIdentity(...args);
    return { ...result, recipe: { ...result.recipe, sourceRevision: currentRevision } };
  });
  const open = vi.spyOn(inputs.provider, 'open'), put = vi.spyOn(inputs.store, 'put');
  await expect(verifyBuildReceipts(inputs.out, manifest, inputs.store, undefined, inputs)).resolves.not.toHaveLength(0);
  expect(manifest).toEqual(originalManifest);
  expect(await readFile(join(inputs.out, 'plan.json'))).toEqual(originalPlan);
  expect(await readManifest(join(inputs.out, 'builds', plan.model, plan.buildId, 'manifest.json'))).toEqual(originalManifest);
  await expect(buildShard({ ...inputs, plan, shard: 0 })).rejects.toThrow('recipe or source revision changed');
  await expect(finalizeBuild({ ...inputs, plan })).rejects.toThrow('recipe or source revision changed');
  expect(open).not.toHaveBeenCalled();
  expect(put).not.toHaveBeenCalled();
});

it.each(['hash', 'sourceDirty', 'lockHash', 'id', 'source'] as const)('rejects changed producer %s during cross-commit receipt resume', async field => {
  const { inputs, manifest } = receiptFixture, originalIdentity = identity.buildIdentity;
  vi.spyOn(identity, 'buildIdentity').mockImplementation(async (...args) => {
    const result = await originalIdentity(...args), recipe = { ...result.recipe, sourceRevision: 'b'.repeat(40) };
    if (field === 'sourceDirty') recipe.sourceDirty = !recipe.sourceDirty;
    else if (field === 'source') recipe.source = { ...recipe.source, configurationId: `${recipe.source.configurationId}-changed` };
    else if (field === 'id') recipe.id += '-changed';
    else recipe[field] = recipe[field] === '0'.repeat(64) ? '1'.repeat(64) : '0'.repeat(64);
    return { ...result, recipe };
  });
  const put = vi.spyOn(inputs.store, 'put');
  await expect(verifyBuildReceipts(inputs.out, manifest, inputs.store, undefined, inputs)).rejects.toThrow('recipe or source revision changed');
  expect(put).not.toHaveBeenCalled();
});

it('adopts a previously uploaded R2 manifest when a finalize retry differs only in finalize runtime metrics', async () => {
  const { inputs, plan, manifest } = receiptFixture;
  const manifestKey = `builds/${plan.model}/${plan.buildId}/manifest.json`;
  const firstBytes = encodeBoundedJson(manifest, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS);
  const store = publicationStore();
  store.objects = new Map(inputs.store.objects);
  await store.put(manifestKey, firstBytes, { ifNoneMatch: '*' }, 'application/json');
  const out = await temp.dir('av-parallel-retry-');
  await cp(inputs.out, out, { recursive: true });
  await rm(join(out, `builds/${plan.model}/${plan.buildId}`), { recursive: true, force: true });
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(plan.createdAt) + 60_000);
  let reconciled = false;
  try {
    const retryPath = await finalizeBuild({
      ...inputs, out, store, plan,
      onValidated: async validated => {
        assertValidatedBuild(out, validated.manifest, validated, store);
        const bytes = encodeBoundedJson(validated.manifest, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS);
        await writeImmutable(store, manifestKey, bytes, { contentType: 'application/json' });
        reconciled = true;
      }
    });
    expect(reconciled).toBe(true);
    expect(await readFile(retryPath)).toEqual(Buffer.from(firstBytes));
  } finally { nowSpy.mockRestore(); }
}, 60_000);

it.each([
  ['non-metrics', (stored: typeof receiptFixture.manifest) => { stored.palettes = [...stored.palettes, 'extra']; }],
  ['deterministic-metric', (stored: typeof receiptFixture.manifest) => { stored.metrics.active = Number(stored.metrics.active) + 1; }],
  ['shard-phase', (stored: typeof receiptFixture.manifest) => { (stored.metrics.phasesMs as Record<string, number>).acquireMs += 1; }],
  ['preparation-phase', (stored: typeof receiptFixture.manifest) => { (stored.metrics.phasesMs as Record<string, number>).preparationMs += 1; }],
  ['negative-phase', (stored: typeof receiptFixture.manifest) => { (stored.metrics.phasesMs as Record<string, number>).validateMs = -1; }],
  ['over-budget-phase', (stored: typeof receiptFixture.manifest) => { (stored.metrics.phasesMs as Record<string, number>).validateMs = BUILD_BUDGETS.elapsedMs + 1; }],
  ['null-phases', (stored: typeof receiptFixture.manifest) => { stored.metrics.phasesMs = null; }],
  ['extra-metric', (stored: typeof receiptFixture.manifest) => { stored.metrics.extra = 1; }],
  ['over-budget-elapsed', (stored: typeof receiptFixture.manifest) => { stored.metrics.elapsedMs = BUILD_BUDGETS.elapsedMs + 1; }],
  ['over-budget-rss', (stored: typeof receiptFixture.manifest) => { stored.metrics.peakRssBytes = BUILD_BUDGETS.peakRssBytes + 1; }],
  ['reordered-tool-keys', (stored: typeof receiptFixture.manifest) => {
    stored.tool = Object.fromEntries(Object.entries(stored.tool).reverse()) as typeof stored.tool;
  }]
] as const)('refuses to adopt an R2 manifest with tampered %s on finalize retry', async (_kind, mutateStored) => {
  const { inputs, plan, manifest } = receiptFixture;
  const manifestKey = `builds/${plan.model}/${plan.buildId}/manifest.json`;
  const tampered = structuredClone(manifest);
  mutateStored(tampered);
  const store = publicationStore();
  store.objects = new Map(inputs.store.objects);
  await store.put(manifestKey, encodeBoundedJson(tampered, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS), { ifNoneMatch: '*' }, 'application/json');
  const out = await temp.dir('av-parallel-retry-tampered-');
  await cp(inputs.out, out, { recursive: true });
  await rm(join(out, `builds/${plan.model}/${plan.buildId}`), { recursive: true, force: true });
  await expect(finalizeBuild({
    ...inputs, out, store, plan,
    onValidated: async validated => {
      const bytes = encodeBoundedJson(validated.manifest, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS);
      await writeImmutable(store, manifestKey, bytes, { contentType: 'application/json' });
    }
  })).rejects.toThrow(/Immutable object (hash|size) mismatch/);
}, 60_000);

it.each(['corrupt-json', 'oversized'] as const)('falls through to writeImmutable rejection when stored manifest is %s', async mode => {
  const { inputs, plan } = receiptFixture;
  const manifestKey = `builds/${plan.model}/${plan.buildId}/manifest.json`;
  const store = publicationStore();
  store.objects = new Map(inputs.store.objects);
  const badBytes = mode === 'corrupt-json' ? Buffer.from('{bad-json') : Buffer.alloc(MAX_MANIFEST_BYTES + 1, 0x20);
  await store.put(manifestKey, badBytes, { ifNoneMatch: '*' }, 'application/json');
  const out = await temp.dir('av-parallel-retry-bad-');
  await cp(inputs.out, out, { recursive: true });
  await rm(join(out, `builds/${plan.model}/${plan.buildId}`), { recursive: true, force: true });
  await expect(finalizeBuild({
    ...inputs, out, store, plan,
    onValidated: async validated => {
      const bytes = encodeBoundedJson(validated.manifest, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS);
      await writeImmutable(store, manifestKey, bytes, { contentType: 'application/json' });
    }
  })).rejects.toThrow(/Immutable object (hash|size) mismatch/);
}, 60_000);

it('propagates an ETag mismatch when stored manifest changes between head and get', async () => {
  const { inputs, plan, manifest } = receiptFixture;
  const manifestKey = `builds/${plan.model}/${plan.buildId}/manifest.json`;
  const store = publicationStore();
  store.objects = new Map(inputs.store.objects);
  await store.put(manifestKey, encodeBoundedJson(manifest, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS), { ifNoneMatch: '*' }, 'application/json');
  const origGet = store.get.bind(store);
  vi.spyOn(store, 'get').mockImplementation(async (key, ...args) => {
    if (key === manifestKey) throw Object.assign(new Error('Precondition failed'), { $metadata: { httpStatusCode: 412 } });
    return origGet(key, ...args);
  });
  const out = await temp.dir('av-parallel-retry-412-');
  await cp(inputs.out, out, { recursive: true });
  await rm(join(out, `builds/${plan.model}/${plan.buildId}`), { recursive: true, force: true });
  await expect(finalizeBuild({ ...inputs, out, store, plan })).rejects.toThrow('Precondition failed');
}, 60_000);

it('verifies a committed build rerun end-to-end from a plan-only workspace without serving-receipts.json', async () => {
  const { inputs, plan, manifest, fine } = receiptFixture;
  const manifestKey = `builds/${plan.model}/${plan.buildId}/manifest.json`;
  const provenance = getProvenanceReference(manifest);
  const manifestBytes = encodeBoundedJson(manifest, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS);
  const provenanceBytes = await readFile(join(inputs.out, provenance.key));
  const store = publicationStore();
  store.objects = new Map(inputs.store.objects);
  await store.put(provenance.key, provenanceBytes, { ifNoneMatch: '*' }, 'application/json');
  await store.put(manifestKey, manifestBytes, { ifNoneMatch: '*' }, 'application/json');
  const pointerKey = `catalog/${plan.model}/latest.json`;
  const pointerBody = Buffer.from(JSON.stringify({
    version: 1, model: plan.model, latestBuildId: plan.buildId, epoch: 1, nextSeq: 2,
    activations: [{ seq: 1, kind: 'publish', buildId: plan.buildId, cycle: plan.cycle, intentAt: plan.createdAt }],
    retained: [{ buildId: plan.buildId, manifestKey, cycle: plan.cycle, expiresAt: manifest.expiresAt, mapData: manifest.mapData }]
  }));
  await store.put(pointerKey, pointerBody, { ifNoneMatch: '*' }, 'application/json');
  const out = await temp.dir('av-committed-rerun-');
  await cp(inputs.out, out, { recursive: true });
  await rm(join(out, `builds/${plan.model}/${plan.buildId}`), { recursive: true, force: true });
  const terrainManifestPath = join(out, plan.wholeDomain.terrain.key);
  const terrainManifestBytes = await readFile(terrainManifestPath);
  await rm(join(out, 'terrain'), { recursive: true, force: true });
  await mkdir(dirname(terrainManifestPath), { recursive: true });
  await writeFile(terrainManifestPath, terrainManifestBytes, { flag: 'wx' });
  const restoredManifest = (await store.get(manifestKey, undefined, MAX_MANIFEST_BYTES))!.bytes;
  const restoredProvenance = (await store.get(provenance.key, undefined, provenanceBytes.length))!.bytes;
  expect(sha256(restoredProvenance)).toBe(provenance.sha256);
  await mkdir(dirname(join(out, manifestKey)), { recursive: true });
  await writeFile(join(out, provenance.key), restoredProvenance, { flag: 'wx' });
  await writeFile(join(out, manifestKey), restoredManifest, { flag: 'wx' });
  const authority = workflowAuthority({
    GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: 'owner/repo',
    GITHUB_SHA: plan.recipe.sourceRevision, GITHUB_WORKFLOW_REF: 'owner/repo/.github/workflows/forecast.yml@refs/heads/main',
    GITHUB_RUN_ID: '2', TARGET_ENV: 'staging', MODEL: plan.model
  });
  const onActivation = vi.fn(), recovery = { authority, committedOnly: true, publishNumericWind: true, now: () => Date.parse(plan.deadlineAt) + 60_000 };
  const putSpy = vi.spyOn(store, 'put');
  registered.inputs = { ...inputs, fine };
  try {
    // Finalize recovery and resume pass no seal: publish verifies the receipts and the build itself.
    await publish(store, out, manifest, { ...recovery, onActivation });
    expect(onActivation).toHaveBeenCalledWith({ epoch: 1, activation: expect.objectContaining({ seq: 1, buildId: plan.buildId }) });
    const frame = JSON.parse(restoredProvenance.toString()).frames[0].key as string, original = store.objects.get(frame)!;
    store.objects.set(frame, { ...original, etag: '"tampered"' });
    await expect(publish(store, out, manifest, recovery)).rejects.toThrow(frame);
    store.objects.set(frame, original);
  } finally { registered.inputs = undefined; }
  expect(putSpy).not.toHaveBeenCalled();
  expect(store.objects.get(pointerKey)!.bytes).toEqual(pointerBody);
  const objects = await verifyBuildReceipts(out, manifest, store, undefined, inputs);
  const validated = await validateBuild(out, manifest, inputs.mask, inputs.product, { store, objects });
  // Pointer advancing before publish() rejects committed-only recovery cleanly.
  const newerId = '20261105T000000Z-00000000-0000-4000-8000-000000000001';
  const newerPointer = Buffer.from(JSON.stringify({
    version: 1, model: plan.model, latestBuildId: newerId, epoch: 1, nextSeq: 3,
    retained: [
      { buildId: newerId, manifestKey: `builds/${plan.model}/${newerId}/manifest.json`, cycle: plan.cycle, expiresAt: manifest.expiresAt, mapData: manifest.mapData },
      { buildId: plan.buildId, manifestKey, cycle: plan.cycle, expiresAt: manifest.expiresAt, mapData: manifest.mapData }
    ]
  }));
  store.objects.set(pointerKey, { bytes: newerPointer, etag: 'advanced', lastModified: new Date() });
  await expect(publish(store, out, manifest, {
    authority, validated, committedOnly: true, publishNumericWind: true,
    now: () => Date.parse(plan.deadlineAt) + 60_000
  })).rejects.toThrow('Recovery requires the committed latest build');
}, 60_000);
