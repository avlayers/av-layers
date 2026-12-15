import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, expect, it, vi } from 'vitest';
import { getProduct } from '@av/contracts/models';
import {
  createWholeDomainDescriptors, manifestV5Schema, profileResponseSchema, sampleResponseV5Schema,
  SUPPORT_CLOUD_CAPPED, SUPPORT_CUMULUS, SUPPORT_OVERDEVELOPED, type ProductDefinition
} from '@av/contracts';
import { projectClientManifest } from '@av/contracts/manifest-client';
import { decodeRoutePack } from '@av/contracts/route-pack';
import { routePackReads, routePackValues, type PinnedBuild } from '@av/client';
import { createApp } from '../src/index';
import { bodyOf, fetchApi, workerEnv } from './api-env';
import index from '../../../tests/fixtures/retained-writers/index.json' with { type: 'json' };

interface Corpus {
  sourceRevision: string; model: string; now: number;
  product: Pick<ProductDefinition, 'grid' | 'bounds' | 'coverageId' | 'coverageDescription' | 'maxNativeZoom' | 'supportHaloCells' | 'terrainSubdivisionFactor'>;
  objects: [string, string][]; shardSha: [string, string][];
  responses: Record<'manifest' | 'sample' | 'profile' | 'tile' | 'route', { path: string; bytes: string }>;
}
const bytes = (base64: string) => new Uint8Array(Buffer.from(base64, 'base64'));
const json = (base64: string): unknown => JSON.parse(Buffer.from(base64, 'base64').toString());
afterEach(() => vi.useRealTimers());

it.each(index)('reads $file through the candidate Worker and client', async entry => {
  const compressed = readFileSync(new URL(`../../../tests/fixtures/retained-writers/${entry.file}`, import.meta.url));
  expect(compressed.length).toBe(entry.bytes);
  expect(createHash('sha256').update(compressed).digest('hex')).toBe(entry.sha256);
  const corpus = JSON.parse(gunzipSync(compressed).toString()) as Corpus;
  expect(corpus.sourceRevision).toBe(entry.sourceRevision);
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(corpus.now);
  const objects = new Map(corpus.objects.map(([key, value]) => [key, bytes(value)])), digests = new Map(corpus.shardSha);
  const bucket = { get: async (key: string, options?: { range?: { offset: number; length: number } }) => {
    const object = objects.get(key);
    if (!object) return null;
    const offset = options?.range?.offset ?? 0, length = options?.range?.length ?? object.length;
    return { size: object.length, range: options?.range, etag: createHash('sha256').update(object).digest('hex'),
      customMetadata: { sha256: digests.get(key) }, body: bodyOf(object.slice(offset, offset + length)) };
  } } as unknown as R2Bucket;
  const product = { ...getProduct(corpus.model)!, ...corpus.product }, app = createApp({ products: { [corpus.model]: product } });
  expect(createWholeDomainDescriptors(product).layers['star-rating']!.methodId).toMatch(/-v14$/);
  const env = workerEnv(bucket);
  const storedCloudFlags = entry.methods.some(id => /^native-soaring(?:-[a-z0-9-]+)?-v(?:[3-9]|\d{2,})$/.test(id));
  for (const [kind, saved] of Object.entries(corpus.responses)) {
    const response = await fetchApi(app, saved.path, env);
    expect(response.status, `${kind}: ${await response.clone().text()}`).toBe(200);
    const received = new Uint8Array(await response.arrayBuffer());
    // Version-1 route packs retain their writer bytes; today's client marks their categorical support incomplete.
    if (kind === 'tile' || kind === 'route') expect(received, kind).toEqual(bytes(saved.bytes));
    else if (kind === 'profile' && storedCloudFlags) {
      // Synthetic v3 retained corpora were captured with thermal-velocity support=0 before /profile read stored cloud flags.
      const expected = profileResponseSchema.parse(json(saved.bytes));
      const adjusted = { ...expected, frames: expected.frames.map(frame => {
        const w = frame.layers['thermal-velocity'];
        if (w?.status !== 'valid') return frame;
        const flag = (recomputed: boolean | null, bit: number) =>
          recomputed !== null || (w.support & bit) !== 0 ? (w.support & bit) !== 0 : null;
        return { ...frame, derived: { ...frame.derived,
          cumulus: flag(frame.derived.cumulus, SUPPORT_CUMULUS),
          overdeveloped: flag(frame.derived.overdeveloped, SUPPORT_OVERDEVELOPED),
          cloudCapped: flag(frame.derived.cloudCapped, SUPPORT_CLOUD_CAPPED) } };
      }) };
      expect(JSON.parse(new TextDecoder().decode(received)), kind).toEqual(adjusted);
    } else expect(JSON.parse(new TextDecoder().decode(received)), kind).toEqual(json(saved.bytes));
  }
  const manifest = manifestV5Schema.parse(json(corpus.responses.manifest.bytes));
  expect(projectClientManifest(manifest).manifest).toEqual(manifest);
  expect(Object.keys(manifest.descriptors.methods).sort()).toEqual(entry.methods);
  const sample = sampleResponseV5Schema.parse(json(corpus.responses.sample.bytes));
  expect(sample.frames[0]!.layers['star-rating']).toMatchObject({ status: 'valid', value: 3.5 });
  expect(profileResponseSchema.parse(json(corpus.responses.profile.bytes)).frames).toHaveLength(1);
  const pack = decodeRoutePack(bytes(corpus.responses.route.bytes));
  expect(pack.version).toBe(1);
  const build: PinnedBuild = { manifest, templates: {}, expiresAtMs: Date.parse(manifest.expiresAt) };
  const reading = routePackReads(build, [{ lat: 9, lon: -180, frame: pack.frames[0]! }]);
  expect(reading.packs).toHaveLength(1);
  expect(routePackValues(build, reading.reads[0]!, new Map([[reading.packs[0]!.key, pack]])))
    .toMatchObject({ hazard: 'hazard-data-missing' });
});
