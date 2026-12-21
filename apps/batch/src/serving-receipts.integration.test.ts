import { waitFor } from '~tests/wait-for.js';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { ProductDefinition } from '@av/contracts';
import { syntheticWholeDomain } from '../../../scripts/fixtures/whole-domain.js';
import { CYCLE, fixtureProvider, mask, product, publicationStore, readManifest } from '../parallel-fixtures.js';
import { useTempDirs } from '~tests/temp-dirs.js';
import { buildShard, createBuildPlan, finalizeBuild, verifyBuildReceipts } from './parallel.js';
import { validateBuild } from './validate.js';
import * as identity from './identity.js';

const temp = useTempDirs();

// Force multiple serving shards on the small grid to exercise the HEAD limit.
vi.mock('@av/forecast', async importOriginal => {
  const actual = await importOriginal<typeof import('@av/forecast')>();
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
  return { inputs, plan, manifest: await readManifest(await finalizeBuild({ ...inputs, plan })) };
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

it('HEADs worker objects once on a receipts-only resume', async () => {
  const { inputs, manifest } = receiptFixture, store = publicationStore();
  store.objects = new Map(inputs.store.objects);
  const head = vi.spyOn(store, 'head');
  const objects = await verifyBuildReceipts(inputs.out, manifest, store, undefined, inputs);
  await validateBuild(inputs.out, manifest, inputs.mask, inputs.product, { store, objects });
  // Serving shards also take the HEAD that proves their ETag.
  const serving = new Set(manifest.surfaces.flatMap(surface => surface.samples.shards.map(shard => shard.key)));
  const heads = new Map<string, number>();
  for (const [key] of head.mock.calls) heads.set(key, (heads.get(key) ?? 0) + 1);
  for (const { key } of objects) {
    const twice = serving.has(key) || key.endsWith('/map-data.json') || key.endsWith('/map-data/layout.json');
    expect([key, heads.get(key)]).toEqual([key, twice ? 2 : 1]);
  }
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
