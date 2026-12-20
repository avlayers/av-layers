import { INDEXED_PRODUCT } from '~tests/model-fixtures';
import { MemoryCache, bodyOf, encodeJson, r2Object, sha256Hex } from './api-env';
import { realCoverage, realPublication } from './api-real-publication';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as contracts from '@av/contracts';
import { nominalGridSpacingMeters, PRODUCTS } from '@av/contracts/models';
import { createWholeDomainDescriptors, readerDigest, MAX_MANIFEST_BYTES, MAX_SAMPLE_RANGE_BYTES, MAX_SAMPLE_VALUES, encodeSparseCoverage, gridToGeographic,
  type ForecastSurfaceV5, type ProductDefinition } from '@av/contracts';
import { planSample, planShardedPackedSample, prepareShardedSamplePackLayout } from '@av/forecast';
import worker, { createApp } from '../src/index';
import { createV5Fixture } from './v5-fixture';
import { coverageMemory, resolveSparseCoverage } from '../src/coverage';
import starV14Fixture from '../../../packages/contracts/src/fixtures/star-v14-descriptors.json' with { type: 'json' };
import starV15Fixture from '../../../packages/contracts/src/fixtures/star-v15-descriptors.json' with { type: 'json' };
import starV16Fixture from '../../../packages/contracts/src/fixtures/star-v16-descriptors.json' with { type: 'json' };
import starV17Fixture from '../../../packages/contracts/src/fixtures/star-v17-descriptors.json' with { type: 'json' };
import { inFlightAllocationBytes, ISOLATE_CACHE_BUDGETS, ResourceLimitError } from '../src/resources';

const now = Date.parse('2026-10-30T00:00:00Z');
const cycle = '2026-10-29T18:00:00.000Z';
const hash = 'a'.repeat(64);
const buildId = (ordinal: number) => `20261029T180000Z-00000000-0000-0000-0000-${String(ordinal).padStart(12, '0')}`;
const primary = buildId(1), secondary = buildId(2), bad = buildId(3), archived = buildId(4);
const fixtureGrid = { kind: 'regular-latlon' as const, width: 32, height: 18, lon0: -180, lat0: 8, dx: 11.25, dy: -1, wrapLongitude: true, earthRadiusM: 6371229 };
const ctx = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {}, props: {} };
let pending: Promise<unknown>[] = [];
const tile = (id = primary, z = 1) => `/tiles/gfs/${id}/usable-lift-agl/f003/${z}/0/0.webp`;
const provenancePath = (id = primary) => `/v1/models/gfs/runs/${id}/provenance`;
const allFrames = `/v1/models/gfs/runs/${primary}/sample?lat=0&lon=0&frame=all&layers=precip-rate`;

function publication(id: string, expiry = new Date(now + 60_000).toISOString(), frameCount = 8) {
  const fixture = createV5Fixture({ product: INDEXED_PRODUCT, grid: fixtureGrid, bounds: [-180, -10, 180, 9],
    maxZoom: 5, buildId: id, cycleTime: Date.parse(cycle), frameHours: Array.from({ length: frameCount }, (_, i) => (i + 1) * 3),
    framePrefix: 'f', coveredTile: true });
  fixture.manifest.expiresAt = expiry;
  return { ...fixture, retained: { buildId: id, manifestKey: `builds/gfs/${id}/manifest.json`, cycle, expiresAt: expiry } };
}
type Publication = ReturnType<typeof publication>;
const provenanceIndex = (pub: Publication) => ({ version: 2, model: 'gfs', buildId: pub.manifest.buildId, cycle, provider: 'NOAA',
  frames: pub.manifest.frames.map(frame => ({ frame: frame.id, hour: Number(frame.id.slice(1)),
    key: `builds/gfs/${pub.manifest.buildId}/provenance/${frame.id}.json`, bytes: 1, sha256: hash })) });

/** Points `pub`'s manifest at a provenance sidecar holding `payload`. */
function sidecar(pub: Publication, payload: unknown = provenanceIndex(pub)) {
  const key = `builds/gfs/${pub.manifest.buildId}/provenance.json`;
  const bytes = payload instanceof Uint8Array ? payload : encodeJson(payload), sha256 = sha256Hex(bytes);
  pub.manifest.source = { provider: 'NOAA', provenanceKey: key, provenanceSha256: sha256 };
  return { key, bytes, sha256 };
}
/** Installs `pub` with its provenance index followed by `padding(index length)` spaces. */
function paddedSidecar(pub: Publication, padding: (length: number) => number) {
  const { provider: _provider, ...index } = provenanceIndex(pub), json = JSON.stringify(index);
  const receipt = sidecar(pub, new TextEncoder().encode(json + ' '.repeat(padding(json.length))));
  bucket.install(pub); bucket.objects.set(receipt.key, receipt.bytes);
  return receipt;
}
function installedSidecar(pub = publication(primary)) {
  const receipt = sidecar(pub);
  bucket.install(pub); bucket.objects.set(receipt.key, receipt.bytes);
  return receipt;
}

type Range = { offset: number; length: number };
const stream = (bytes: Uint8Array, onRead = () => {}) =>
  new ReadableStream<Uint8Array>({ pull(controller) { onRead(); controller.enqueue(bytes); controller.close(); } }, { highWaterMark: 0 });
const bytesOf = (value: unknown) => value instanceof Uint8Array ? value : encodeJson(value);

class MemoryBucket {
  objects = new Map<string, unknown>();
  reads: { key: string; range?: Range }[] = [];
  active = 0;
  maxActive = 0;
  missingSamples = false;
  shortRange = false;
  expireDuringRange = false;
  expireDuringProvenance = false;
  private shardSha = new Map<string, string>();
  install(...pubs: Publication[]) {
    for (const pub of pubs) {
      for (const [key, value] of pub.objects) this.objects.set(key, value);
      for (const [key, value] of pub.shardSha) this.shardSha.set(key, value);
      this.objects.set(pub.retained.manifestKey, pub.manifest);
    }
    this.objects.set('catalog/gfs/latest.json', { version: 1, model: 'gfs', latestBuildId: pubs.at(-1)!.manifest.buildId, retained: pubs.map(p => p.retained) });
  }
  protected async slowRange() {
    this.active++; this.maxActive = Math.max(this.maxActive, this.active);
    await new Promise(resolve => setTimeout(resolve, 1));
    this.active--;
  }
  async get(key: string, options?: { range?: Range }) {
    const range = options?.range, value = this.objects.get(key), sha256 = this.shardSha.get(key);
    this.reads.push({ key, range });
    if (sha256 && value instanceof Uint8Array) {
      if (this.missingSamples || !range) return null;
      await this.slowRange();
      if (this.expireDuringRange) vi.setSystemTime(now + 60_000);
      const bytes = value.slice(range.offset, range.offset + range.length - (this.shortRange ? 1 : 0));
      return { size: value.byteLength, range, customMetadata: { sha256 }, body: stream(bytes) };
    }
    if (value === undefined) return null;
    const bytes = bytesOf(value), expire = this.expireDuringProvenance && key.endsWith('/provenance.json');
    return { size: bytes.byteLength, body: stream(bytes, () => { if (expire) vi.setSystemTime(now + 60_000); }) };
  }
}

/** Serves real-coverage publications with zero-filled shard ranges and records the peak in-flight allocation. */
class SparseMemoryBucket extends MemoryBucket {
  maxInFlight = 0;
  constructor(private seeded: Map<string, unknown>, private shards: Map<string, { bytes: number; sha256: string }>) { super(); }
  override async get(key: string, options?: { range?: Range }) {
    this.reads.push({ key, range: options?.range });
    this.maxInFlight = Math.max(this.maxInFlight, inFlightAllocationBytes());
    const shard = this.shards.get(key), value = this.seeded.get(key);
    if (shard) {
      if (!options?.range) return null;
      await this.slowRange();
      return { size: shard.bytes, range: options.range, customMetadata: { sha256: shard.sha256 }, body: stream(new Uint8Array(options.range.length)) };
    }
    if (value === undefined) return null;
    const bytes = bytesOf(value);
    return { size: bytes.byteLength, body: stream(bytes) };
  }
}
type RealPublication = Awaited<ReturnType<typeof realPublication>>;
const realSample = ({ manifest, samplePoint }: RealPublication) =>
  `/v1/models/${manifest.model}/runs/${manifest.buildId}/sample?lat=${samplePoint.lat}&lon=${samplePoint.lon}&frame=${manifest.frames[0]!.id}&layers=usable-lift-msl`;
/** Replaces the stored manifest of `publication` with `manifest`. */
const restore = (publication: RealPublication, manifest: object) => publication.objects.set(publication.manifestKey, encodeJson(manifest));

/**
 * Republishes `surface`'s coverage descriptor under `id` with `description` in place of today's coverage prose, as a
 * build of an earlier coverage would have stored it.
 */
function relabelCoverage(publication: RealPublication, surface: RealPublication['manifest']['surfaces'][number], id: string, description: string) {
  const old = `coverage/${surface.coverage.hash}`, current = publication.manifest.descriptors.coverageDescription;
  const descriptor = JSON.parse(new TextDecoder().decode(publication.objects.get(surface.coverage.maskKey) as Uint8Array)) as { policy: string };
  expect(descriptor.policy.startsWith(current)).toBe(true);
  const bytes = encodeJson({ ...descriptor, id, policy: description + descriptor.policy.slice(current.length) }), hash = sha256Hex(bytes), prefix = `coverage/${hash}`;
  publication.objects.set(`${prefix}/manifest.json`, bytes);
  for (const name of ['sparse.bin', 'tiles.bin']) publication.objects.set(`${prefix}/${name}`, publication.objects.get(`${old}/${name}`));
  return { ...surface, coverage: { ...surface.coverage, id, hash, maskKey: `${prefix}/manifest.json` }, samples: { ...surface.samples, coverageHash: hash },
    ...(surface.terrain ? { terrain: { ...surface.terrain, coverageHash: hash } } : {}) };
}

let app: ReturnType<typeof createApp>;
let bucket: MemoryBucket;
let cache: MemoryCache;
type RateLimit = Parameters<typeof worker.fetch>[1]['SAMPLE_RATE_LIMITER']['limit'];
let limiter: { limit: ReturnType<typeof vi.fn<RateLimit>> };
type Bindings = Parameters<typeof worker.fetch>[1];
const bindings = (env: Partial<Bindings> = {}): Bindings => ({ BUCKET: bucket as unknown as R2Bucket, SAMPLE_RATE_LIMITER: limiter, ...env });
/** One request with a client IP unless `init` sets one; `env` adds or overrides bindings. */
const request = (path: string, init?: RequestInit, env: Partial<Bindings> = {}, target: { fetch: typeof app.fetch } = app) => {
  const headers = new Headers(init?.headers);
  if (!headers.has('cf-connecting-ip')) headers.set('cf-connecting-ip', '192.0.2.1');
  return target.fetch(new Request(`https://api.example${path}`, { ...init, headers }), bindings(env), ctx);
};
/** `request`, then waits for its background work. */
async function call(path: string, init?: RequestInit, env?: Partial<Bindings>) {
  const result = await request(path, init, env);
  await Promise.all(pending.splice(0));
  return result;
}
async function callSparse(sparse: SparseMemoryBucket, path: string) {
  const result = await worker.fetch(new Request(`https://api.example${path}`, { headers: { 'cf-connecting-ip': '192.0.2.1' } }),
    { ...bindings({ AV_RESPONSE_CACHE: 'off' }), BUCKET: sparse as unknown as R2Bucket }, ctx);
  await Promise.all(pending.splice(0));
  return result;
}
const reads = (match: (key: string) => boolean) => bucket.reads.filter(read => match(read.key));
const sampleReads = () => reads(key => key.includes('/samples/'));
const pointerReads = () => reads(key => key === 'catalog/gfs/latest.json');
const buildManifestReads = () => reads(key => key.startsWith('builds/') && key.endsWith('/manifest.json'));
/** Response cache entries. */
const cachedResponses = () => [...cache.entries.keys()];
const cachedManifest = () => [...cache.internal.keys()].some(key => decodeURIComponent(key).includes('/manifest.json'));
const replaceBucket = () => { bucket = new MemoryBucket(); cache.internal.clear(); return bucket; };
const fakeTimeouts = () => vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
async function advance<T>(promise: Promise<T>) { await vi.advanceTimersByTimeAsync(1_000); return promise; }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  pending = [];
  bucket = new MemoryBucket();
  limiter = { limit: vi.fn<RateLimit>(async () => ({ success: true })) };
  const fixture = publication(primary);
  bucket.install(fixture);
  app = createApp({ products: Object.fromEntries(PRODUCTS.map(product => [product.modelId, product.modelId === 'gfs' ? fixture.product : product])) });
  cache = new MemoryCache();
  vi.stubGlobal('caches', { default: cache });
});
afterEach(() => { vi.useRealTimers(); });

describe('read-only worker', () => {
  it('serves configured real fine coverages concurrently and reuses warm sparse masks', async () => {
    // One regular lat-lon and one Lambert product; concurrency and mask reuse do not branch on the model.
    const served = PRODUCTS.filter(product => product.modelId === 'gfs' || product.modelId === 'rrfs');
    const publications = await Promise.all(served.map(product => realPublication(product, '20261030T000000Z-12345678-1234-4234-8234-123456789abc', now)));
    const sparse = new SparseMemoryBucket(new Map(publications.flatMap(item => [...item.objects])), new Map(publications.flatMap(item => [...item.shards])));
    const paths = publications.map(realSample), sparseReads = () => sparse.reads.filter(item => item.key.endsWith('/sparse.bin'));
    const binding = vi.spyOn(contracts, 'assertSampleLayoutBindingV5');
    for (const response of await Promise.all(paths.map(path => callSparse(sparse, path)))) {
      expect(response.status, await response.clone().text()).toBe(200);
      await response.arrayBuffer();
    }
    const coldReads = sparseReads().length;
    expect(coldReads).toBe(served.length);
    expect(binding).toHaveBeenCalledTimes(served.length);
    for (const path of [...paths, ...paths]) {
      const response = await callSparse(sparse, path);
      expect(response.status, await response.clone().text()).toBe(200);
      expect(response.headers.get('x-av-response-cache')).toBe('bypass');
      await response.arrayBuffer();
    }
    expect(binding).toHaveBeenCalledTimes(served.length);
    expect(sparseReads()).toHaveLength(coldReads);
    expect(coverageMemory(sparse as unknown as R2Bucket)).toMatchObject({ leasedBytes: 0 });
    expect(coverageMemory(sparse as unknown as R2Bucket).cachedBytes).toBeLessThanOrEqual(ISOLATE_CACHE_BUDGETS.coverage);
    expect(sparse.maxInFlight).toBeLessThanOrEqual(32 * 1024 * 1024);
  }, 120_000);

  it('refuses GFS builds published under retired soaring-land-v1 or other non-current coverage ids', async () => {
    const V1_DESCRIPTION = 'Land and coastal buffer between 55°S and 65°N; Russia, China, Greenland, Antarctica and Africa excluded.';
    const gfs = PRODUCTS.find(product => product.modelId === 'gfs')!;
    expect(gfs.coverageId).toBe('soaring-land-v2');
    expect(gfs.coverageDescription).not.toBe(V1_DESCRIPTION);
    for (const [i, id] of (['soaring-land-v1', 'soaring-land-v0'] as const).entries()) {
      const publication = await realPublication(gfs, `20261030T000000Z-12345678-1234-4234-8234-00000000002${i}`, now);
      restore(publication, { ...publication.manifest, descriptors: { ...publication.manifest.descriptors, coverageDescription: V1_DESCRIPTION },
        surfaces: publication.manifest.surfaces.map(surface => relabelCoverage(publication, surface, id, V1_DESCRIPTION)) });
      const response = await callSparse(new SparseMemoryBucket(publication.objects, publication.shards), realSample(publication));
      expect(response.status, await response.clone().text()).toBe(503);
      await response.arrayBuffer();
    }
  }, 60_000);

  it('reads builds published under an earlier version of a method whose content is unchanged, and no other', async () => {
    const gfs = PRODUCTS.find(product => product.modelId === 'gfs')!, current = createWholeDomainDescriptors(gfs);
    const earlier = (descriptors: typeof current, from: string, to: string) => ({ ...descriptors,
      layers: Object.fromEntries(Object.entries(descriptors.layers).map(([id, layer]) => [id, layer.methodId === from ? { ...layer, methodId: to } : layer])),
      methods: Object.fromEntries(Object.entries(descriptors.methods).map(([id, method]) => id === from ? [to, { ...method, id: to }] : [id, method])) });
    const star = current.layers['star-rating']!.methodId, convergence = current.layers['bl-convergence']!.methodId;
    const both = earlier(earlier(current, star, 'native-star-rating-v1'), convergence, 'native-convergence-v3');
    const sameContentV12V2 = earlier(earlier(current, star, 'native-star-rating-v12'), convergence, 'native-convergence-v2');
    const later = earlier(current, star, 'native-star-rating-v19'), renamed = earlier(current, star, 'other-star-rating-v1');
    const drift = { ...both, methods: { ...both.methods, 'native-star-rating-v1': { ...both.methods['native-star-rating-v1']!, caveats: ['changed'] } } };
    // The parcel methods as production published them before the parcel bump: v2 with today's content.
    const v2 = ['soaring', 'cloud', 'wind'].reduce((descriptors, group) => earlier(descriptors, `native-${group}-v3`, `native-${group}-v2`), current);
    expect(Object.keys(v2.methods)).toEqual(expect.arrayContaining(['native-soaring-v2', 'native-cloud-v2', 'native-wind-v2']));
    const published = (fixture: unknown) => {
      const { layers, method } = fixture as { layers: typeof current.layers; method: (typeof current.methods)[string] };
      return { ...current, layers: { ...current.layers, ...layers },
        methods: { ...Object.fromEntries(Object.entries(current.methods).filter(([id]) => id !== star)), [method.id]: method } };
    };
    const liftId = current.layers['usable-lift-msl']!.methodId, lift = current.methods[liftId]!;
    const driftedCloud = { ...current, methods: { ...current.methods, [liftId]: { ...lift, caveats: [...lift.caveats.slice(0, -1), 'changed'] } } };
    const legacyStormV1 = createWholeDomainDescriptors(gfs, { legacyStormLevel: 'v1' });
    const cases = [[both, 200], [sameContentV12V2, 200], [v2, 200], [legacyStormV1, 200], [published(starV17Fixture.gfs), 200], [published(starV16Fixture.gfs), 200], [published(starV15Fixture.gfs), 200], [published(starV14Fixture.gfs), 200], [published(JSON.parse(JSON.stringify(starV14Fixture.gfs).replace(/(native-star-rating(?:-model-levels)?)-v14"/g, '$1-v13"'))), 200],
      [driftedCloud, 503], [later, 503], [renamed, 503], [drift, 503]] as const;
    for (const [i, [descriptors, status]] of cases.entries()) {
      const publication = await realPublication(gfs, `20261030T000000Z-12345678-1234-4234-8234-0000000000${String(10 + i)}`, now);
      const key = [...publication.objects.keys()].find(item => item.endsWith(`${publication.manifest.buildId}/manifest.json`))!;
      const ids = new Set(publication.manifest.layers.map(layer => descriptors.layers[layer]!.methodId)), method = { ...publication.manifest.method, id: [...ids].join('+') };
      publication.objects.set(key, new TextEncoder().encode(JSON.stringify({ ...publication.manifest, method, descriptors })));
      const { manifest, samplePoint, objects, shards } = publication;
      const response = await callSparse(new SparseMemoryBucket(objects, shards), `/v1/models/gfs/runs/${manifest.buildId}/sample?lat=${samplePoint.lat}&lon=${samplePoint.lon}&frame=${manifest.frames[0].id}&layers=usable-lift-msl`);
      expect(response.status, await response.clone().text()).toBe(status);
      await response.arrayBuffer();
    }
  }, 60_000);

  it('bounds outgoing copies for coalesced large provenance waiters before constructing their responses', async () => {
    const receipt = paddedSidecar(publication(primary), length => 1024 * 1024 - length);
    const results = await Promise.all(Array.from({ length: 20 }, () => app.fetch(new Request(`https://api.example${provenancePath()}`),
      bindings({ AV_RESPONSE_CACHE: 'off' }), ctx)));
    expect(results.every(response => response.status === 200 || response.status === 503)).toBe(true);
    const successes = results.filter(response => response.status === 200);
    expect(successes.length).toBeGreaterThan(0); expect(successes.length).toBeLessThanOrEqual(4);
    expect(reads(key => key === receipt.key)).toHaveLength(1);
    await Promise.all(results.map(async response => {
      const body = await response.text();
      if (response.status === 200) expect(body).toBe(new TextDecoder().decode(receipt.bytes));
      else {
        expect(JSON.parse(body)).toMatchObject({ title: 'resource-limit', detail: 'Serving resource budget exceeded' });
        expect(response.headers.get('cache-control')).toBe('no-store');
      }
    }));
    expect((await call('/healthz')).status).toBe(200);
  });

  it('serves a multi-megabyte 24-frame provenance sidecar within MAX_PROVENANCE_BYTES', async () => {
    const pub = publication(primary, new Date(now + 60_000).toISOString(), 24);
    const receipt = paddedSidecar(pub, () => 24 * 64 * 1024);
    expect(receipt.bytes.byteLength).toBeGreaterThan(1024 * 1024);
    const response = await call(provenancePath());
    expect(response.status).toBe(200);
    expect((await response.arrayBuffer()).byteLength).toBe(receipt.bytes.byteLength);
  });

  it('answers an oversized provenance sidecar as publication-invalid without Retry-After', async () => {
    paddedSidecar(publication(primary), () => contracts.MAX_PROVENANCE_BYTES);
    const response = await call(provenancePath());
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBeNull();
    expect(await response.json()).toMatchObject({ title: 'publication-invalid', detail: 'Stored object exceeds its byte budget' });
  });

  it('reports the current deployment marker without storage reads or caching, while supporting local runs', async () => {
    const local = await call('/healthz');
    expect(local.status).toBe(200);
    // Each model advertises what its reader admits, as the publisher computes it from the same contracts.
    const readers = Object.fromEntries(await Promise.all(PRODUCTS.map(async product => [product.modelId, await readerDigest(product.modelId === 'gfs' ? publication(primary).product : product)])));
    expect(new Set(Object.values(readers)).size).toBe(PRODUCTS.length);
    expect(await local.json()).toEqual({ ok: true, capabilities: ['artifact-max-zoom', 'manifest-format-1', 'manifest-format-2', 'manifest-format-3'], readers });
    for (const deploymentId of [`${'a'.repeat(40)}-12345-1`, `${'a'.repeat(40)}-12345-2`]) {
      const response = await app.fetch(new Request('https://api.example/healthz'), bindings({ AV_DEPLOYMENT_ID: deploymentId }), ctx);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, deploymentId, capabilities: ['artifact-max-zoom', 'manifest-format-1', 'manifest-format-2', 'manifest-format-3'], readers });
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.has('etag')).toBe(false);
    }
    expect(bucket.reads).toHaveLength(0);
    expect(cache.matches).toBe(0);
  });

  it('serves pinned Swagger assets with integrity and a CSP matching the inline initializer', async () => {
    const docs = await call('/docs');
    expect(docs.status).toBe(200);
    const html = await docs.text(), init = html.match(/<script>([^<]+)<\/script>/)?.[1] ?? '';
    expect(html.match(/swagger-ui-dist@5\.34\.1\/swagger-ui(?:-bundle\.js|\.css)/g)).toHaveLength(2);
    expect(html.match(/integrity="sha384-[^"]+" crossorigin="anonymous"/g)).toHaveLength(2);
    expect(init).toContain('validatorUrl:null');
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(init)));
    expect(docs.headers.get('content-security-policy')).toContain(`'sha256-${btoa(String.fromCharCode(...digest))}'`);
  });

  it('routes metadata, palette suffixes, tilejson and generated OpenAPI', async () => {
    const latest = await call('/v1/models/gfs/latest?expand=manifest');
    expect(latest.status, await latest.clone().text()).toBe(200);
    expect(((await latest.json()) as { manifest: { buildId: string } }).manifest.buildId).toBe(primary);
    expect((await call('/v1/palettes/lift.json')).status).toBe(200);
    expect((await call('/v1/palettes/rain.svg')).headers.get('content-type')).toContain('image/svg+xml');
    const tilejson = await call(`/v1/models/gfs/runs/${primary}/layers/usable-lift-agl/f003/tilejson.json`);
    expect(tilejson.status).toBe(200);
    expect(((await tilejson.json()) as { tiles: string[] }).tiles[0]).toContain('/usable-lift-agl/f003/');
    type Operation = { get: { parameters: { name: string }[]; responses: Record<string, { content?: Record<string, { schema: { type?: string } }> }> } };
    const { paths } = await (await call('/openapi.json')).json() as { paths: Record<string, Operation> };
    const sample = paths['/v1/models/{model}/runs/{buildId}/sample']!.get, webp = '/tiles/{model}/{buildId}/{layer}/{frame}/{z}/{x}/{y}.webp';
    for (const path of ['/v1/catalog', '/v1/models/{model}/latest', '/v1/models/{model}/runs/{buildId}/sample',
      '/v1/models/{model}/runs/{buildId}/provenance', webp]) {
      expect(paths[path]!.get).toBeDefined();
    }
    expect(sample.parameters.map(p => p.name)).toEqual(expect.arrayContaining(['lat', 'lon', 'frame', 'layers']));
    expect(sample.responses['200']!.content?.['application/json']!.schema).toHaveProperty('properties.version.const', 5);
    expect(paths[webp]!.get.responses['200']!.content?.['image/webp']).toBeDefined();
    expect(sample.responses['429']).toBeDefined();
  });
  it('serves immutable ridge tiles and manifests by build, and refuses unknown builds or addresses', async () => {
    const build = 'ridge-v2-fa356a37-20261218T2316Z', bytes = new Uint8Array([65, 86, 82, 71, 2]);
    bucket.objects.set(`terrain/ridge/${build}/manifest.bin`, bytes);
    bucket.objects.set(`terrain/ridge/${build}/10/123/456.ridge`, bytes);
    for (const path of [`/v1/terrain/ridge/${build}/manifest`, `/v1/terrain/ridge/${build}/10/123/456`]) {
      const ok = await call(path);
      expect(ok.status, path).toBe(200);
      expect(new Uint8Array(await ok.arrayBuffer())).toEqual(bytes);
      expect(ok.headers.get('content-type')).toBe('application/octet-stream');
      expect(ok.headers.get('cache-control')).toContain('immutable');
    }
    for (const missing of [`${build}/10/123/457`, 'ridge-v2-00000000-20261218T2316Z/manifest', 'latest/manifest']) expect((await call(`/v1/terrain/ridge/${missing}`)).status, missing).toBe(404);
    for (const bad of ['11/1/1', '10/1024/0', '10/01/0', '10/-1/0', '10/1/x']) expect((await call(`/v1/terrain/ridge/${build}/${bad}`)).status, bad).toBe(400);
  });

  it('serves the pinned z11 release within one read per miss and the same 1 MiB limit', async () => {
    const build = 'ridge-v3-fa356a37-20261220T123456Z', path = `/v1/terrain/ridge/${build}`, prefix = `terrain/ridge/${build}`;
    for (const bad of ['10/1/1', '11/2048/1', '11/1/2048', '11/01/1', '11/1/-1']) expect((await call(`${path}/${bad}`)).status, bad).toBe(400);
    for (const bad of ['00000000-20261220T123456Z', 'fa356a37-20261220T1234Z', 'fa356a37-20260229T123456Z', 'fa356a37-20261220T246080Z']) {
      expect((await call(`/v1/terrain/ridge/ridge-v3-${bad}/manifest`)).status, bad).toBe(404);
    }
    expect(bucket.reads).toHaveLength(0);
    const manifest = new Uint8Array([65, 86, 82, 77, 1]), tile = new Uint8Array(1 << 20);
    bucket.objects.set(`${prefix}/manifest.bin`, manifest);
    bucket.objects.set(`${prefix}/11/2047/0.ridge`, tile);
    const response = await call(`${path}/11/2047/0`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('immutable');
    expect((await response.arrayBuffer()).byteLength).toBe(tile.length);
    expect(new Uint8Array(await (await call(`${path}/manifest`)).arrayBuffer())).toEqual(manifest);
    expect(bucket.reads.map(read => read.key)).toEqual([`${prefix}/11/2047/0.ridge`, `${prefix}/manifest.bin`]);
    expect((await call(`${path}/11/1/1`)).status).toBe(404);
    bucket.objects.set(`${prefix}/11/1/2.ridge`, new Uint8Array(tile.length + 1));
    expect((await call(`${path}/11/1/2`)).status).toBe(503);
  });

  it('links verified provenance from latest and build metadata without changing stored manifests', async () => {
    const pub = publication(primary), receipt = installedSidecar(pub), url = `https://api.example${provenancePath()}`;
    const latest = await (await call('/v1/models/gfs/latest?expand=manifest')).json();
    expect(latest).toMatchObject({ manifest: { source: { provenanceUrl: url, provenanceSha256: receipt.sha256 } } });
    const manifestPath = `/v1/models/gfs/runs/${primary}`;
    await cache.put(new Request(`https://api.example${manifestPath}`), new Response(JSON.stringify(pub.manifest), { headers: { etag: `"manifest-${primary}"` } }));
    const full = await call(manifestPath, { headers: { 'if-none-match': `"manifest-${primary}"` } });
    expect(full.status).toBe(200);
    expect(await full.json()).toMatchObject({ source: { provenanceUrl: url } });
    const samplePath = `/v1/models/gfs/runs/${primary}/sample?lat=80&lon=0&frame=f003&layers=precip-rate`;
    const oldSampleTag = `"sample-${sha256Hex(`https://api.example${samplePath}`)}"`;
    await cache.put(new Request(`https://api.example${samplePath}`), new Response(JSON.stringify({ source: pub.manifest.source }), { headers: { etag: oldSampleTag } }));
    const sample = await call(samplePath, { headers: { 'if-none-match': oldSampleTag } });
    expect(sample.status).toBe(200);
    expect(await sample.json()).toMatchObject({ source: { provenanceUrl: url } });
    expect(pub.manifest.source).not.toHaveProperty('provenanceUrl');
    const result = await call(provenancePath());
    expect(result.status).toBe(200);
    expect(result.headers.get('etag')).toBe(`"${receipt.sha256}"`);
    expect(await result.text()).toBe(new TextDecoder().decode(receipt.bytes));
  });
  it('caches verified provenance while enforcing expiry before cache hits and conditional responses', async () => {
    const receipt = installedSidecar(), first = await call(provenancePath());
    const conditional = { headers: { 'if-none-match': first.headers.get('etag')! } };
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('public, max-age=60, immutable');
    vi.setSystemTime(now + 10_000);
    const hit = await call(provenancePath(), conditional);
    expect(hit.status).toBe(304);
    expect(hit.headers.get('cache-control')).toBe('public, max-age=50, immutable');
    expect(reads(key => key === receipt.key)).toHaveLength(1);
    const cacheReads = cache.matches;
    vi.setSystemTime(now + 60_000);
    const expired = await call(provenancePath(), conditional);
    expect(expired.status).toBe(404);
    expect(expired.headers.get('cache-control')).toBe('no-store');
    expect(cache.matches).toBe(cacheReads);
  });
  it('rechecks retained membership before serving cached provenance', async () => {
    installedSidecar();
    expect((await call(provenancePath())).status).toBe(200);
    const cacheReads = cache.matches;
    bucket.install(publication(secondary));
    fakeTimeouts();
    vi.setSystemTime(now + 15_000);
    expect((await advance(call(provenancePath()))).status).toBe(404);
    expect(cache.matches).toBe(cacheReads);
  });
  it('keeps missing or corrupt provenance failures uncached', async () => {
    const receipt = installedSidecar();
    bucket.objects.delete(receipt.key);
    for (const corrupt of [false, true]) {
      if (corrupt) bucket.objects.set(receipt.key, new TextEncoder().encode('{"frames":[]}'));
      const result = await call(provenancePath());
      expect(result.status).toBe(503);
      expect(result.headers.get('cache-control')).toBe('no-store');
      expect(await result.json()).toMatchObject({ title: corrupt ? 'publication-invalid' : 'publication-incomplete' });
      expect(cachedResponses()).toEqual([]);
    }
    bucket.objects.set(receipt.key, receipt.bytes);
    expect((await call(provenancePath())).status).toBe(200);
  });
  it.each([
    { provenanceKey: 'private/other.json', provenanceSha256: hash },
    { provenanceKey: `builds/gfs/${primary}/provenance.json` },
    { provenanceSha256: hash },
    { provenanceKey: `builds/gfs/${primary}/provenance.json`, provenanceSha256: 'not-a-sha256' }
  ])('rejects invalid provenance references before cache or object access: %j', async source => {
    const pub = publication(primary);
    bucket.install(pub);
    bucket.objects.set(pub.retained.manifestKey, { ...pub.manifest, source: { ...source, frames: [] } });
    const result = await call(provenancePath());
    expect(result.status).toBe(503);
    expect(await result.json()).toMatchObject({ title: 'publication-invalid' });
    expect(cache.matches).toBe(0);
    expect(bucket.reads.map(read => read.key)).toEqual(['catalog/gfs/latest.json', pub.retained.manifestKey]);
    expect(cachedManifest()).toBe(false);
  });
  it('rejects hash-valid provenance with invalid JSON or mismatched identity', async () => {
    const pub = publication(primary), receipt = sidecar(pub, { version: 1, model: 'gfs', buildId: 'another-build', cycle, frames: [] });
    bucket.install(pub); bucket.objects.set(receipt.key, receipt.bytes);
    expect((await call(provenancePath())).status).toBe(503);
    const malformed = new TextEncoder().encode('not JSON');
    pub.manifest.source.provenanceSha256 = sha256Hex(malformed);
    replaceBucket().install(pub); bucket.objects.set(receipt.key, malformed);
    expect((await call(provenancePath())).status).toBe(503);
    expect(cachedResponses()).toEqual([]);
  });
  it('refuses provenance that expires during its object read', async () => {
    installedSidecar();
    bucket.expireDuringProvenance = true;
    const result = await call(provenancePath());
    expect(result.status).toBe(404);
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(cachedResponses()).toEqual([]);
  });
  it('rejects alpha manifests without the mandatory provenance sidecar reference', async () => {
    const pub = publication(archived);
    bucket.install(pub);
    bucket.objects.set(pub.retained.manifestKey, { ...pub.manifest, source: { provider: 'NOAA', frames: [] } });
    expect((await call('/v1/models/gfs/latest?expand=manifest')).status).toBe(503);
    expect((await call(provenancePath(archived))).status).toBe(503);
  });
  it('advertises transparent no-lift and validates the exact palette JSON and SVG bytes', async () => {
    const latest = await (await call('/v1/models/gfs/latest?expand=manifest')).json() as { manifest: { descriptors: { palettes: { id: string; noLiftColor?: string }[] } } };
    expect(latest.manifest.descriptors.palettes.find(palette => palette.id === 'lift')?.noLiftColor).toBe('#00000000');
    for (const extension of ['json', 'svg']) {
      const path = `/v1/palettes/lift.${extension}`;
      const result = await call(path, { headers: { 'if-none-match': '"palette-lift-v2"' } });
      expect(result.status).toBe(200);
      expect(result.headers.get('cache-control')).toMatch(/^public, max-age=\d+$/);
      const text = await result.text(), etag = `"${sha256Hex(text)}"`;
      expect(result.headers.get('etag')).toBe(etag);
      if (extension === 'json') {
        expect(JSON.parse(text)).toMatchObject({ noLiftColor: '#00000000', interpolation: 'step' });
        const { interpolation: _interpolation, ...legacy } = JSON.parse(text) as Record<string, unknown>;
        expect(result.headers.get('etag')).not.toBe(`"${sha256Hex(JSON.stringify(legacy))}"`);
      } else {
        for (const label of ['font-size="12"', '>0–300 m</text>', '>6400–6700+ m</text>', 'no usable lift (transparent)']) expect(text).toContain(label);
      }
      expect((await call(path, { headers: { 'if-none-match': etag } })).status).toBe(304);
      const rain = await call(`/v1/palettes/rain.${extension}`, { headers: { 'if-none-match': '"palette-rain-v2"' } });
      expect(rain.status).toBe(200);
      const rainText = await rain.text();
      expect(rain.headers.get('etag')).toBe(`"${sha256Hex(rainText)}"`);
      if (extension === 'json') expect(JSON.parse(rainText)).not.toHaveProperty('interpolation');
      else expect(rainText).toContain('&lt; 0.1 mm/h (transparent)');
    }
  });
  it('revalidates weak, listed and wildcard If-None-Match tags with a 304 (RFC 9110 weak comparison)', async () => {
    const path = '/v1/palettes/lift.json', etag = (await call(path)).headers.get('etag')!;
    for (const tag of [etag, `W/${etag}`, `"other", W/${etag}`, '*']) {
      const result = await call(path, { headers: { 'if-none-match': tag } });
      expect(result.status, tag).toBe(304);
      expect(result.headers.get('etag')).toBe(etag);
    }
    expect((await call(path, { headers: { 'if-none-match': 'W/"other"' } })).status).toBe(200);
  });
  it('validates route parameter lengths and rejects unknown models and layers', async () => {
    for (const [path, status] of [[`/v1/models/${'a'.repeat(129)}/latest`, 400], [`/v1/models/gfs/runs/${'a'.repeat(129)}`, 400],
      ['/v1/models/unknown/latest', 404], [`/v1/models/gfs/runs/${primary}/layers/unknown/f003/tilejson.json`, 404]] as const) {
      expect((await call(path)).status).toBe(status);
    }
  });
  it('rejects noncanonical encoded paths, duplicate/unknown query and bad tile coordinates', async () => {
    for (const path of ['/v1/models/%67fs/latest', '/v1/models/gfs/latest?expand=manifest&expand=manifest', '/v1/models/gfs/latest?other=x',
      `/v1/models/gfs/runs/${primary}/sample?lat=0&lon=0&lat=1`, tile().replace('/1/0/0', '/01/0/0'), tile().replace('/1/0/0', '/1/2/0')]) {
      const result = await call(path);
      expect(result.status, path).toBe(400);
      expect(result.headers.get('cache-control')).toBe('no-store');
    }
  });
  it('refreshes a stale per-model pointer once on membership miss before blank or cache', async () => {
    expect((await call(tile())).status).toBe(200);
    bucket.install(publication(primary), publication(secondary));
    fakeTimeouts();
    vi.setSystemTime(now + 1001);
    const before = pointerReads().length;
    expect((await advance(call(tile(secondary)))).status).toBe(200);
    expect(pointerReads().length - before).toBe(1);
    const cacheReads = cache.matches;
    const missing = await advance(call(tile('unknown')));
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { title: string }).title).toBe('not-retained');
    expect(cache.matches).toBe(cacheReads);
    expect(pointerReads().length - before).toBe(2);
  });
  it('caches pointers and refreshes after fifteen seconds', async () => {
    expect((await call('/v1/models/gfs/runs')).status).toBe(200);
    expect((await call('/v1/models/gfs/runs')).status).toBe(200);
    expect(pointerReads()).toHaveLength(1);
    vi.setSystemTime(now + 15_000);
    expect((await call('/v1/models/gfs/runs')).status).toBe(200);
    expect(pointerReads()).toHaveLength(2);
  });
  it('advertises only admitted production products and identifies a missing manifest', async () => {
    const catalog = await (await call('/v1/catalog')).json() as { models: { model: string; available: boolean }[] };
    const synthetic = publication(primary).product;
    expect(catalog.models).toMatchObject(PRODUCTS.map(product => product.modelId === 'gfs'
      ? { model: synthetic.modelId, bounds: synthetic.bounds, nominalDxMeters: nominalGridSpacingMeters(synthetic.grid, synthetic.bounds) }
      : { model: product.modelId, bounds: product.bounds, nominalDxMeters: product.nominalDxMeters }));
    expect((await call('/v1/models/hrrr/latest')).status).toBe(404);
    const broken = publication(bad);
    replaceBucket().install(broken);
    bucket.objects.delete(broken.retained.manifestKey);
    const incomplete = await call('/v1/catalog');
    expect(incomplete.status).toBe(200);
    expect(await incomplete.json())
      .toMatchObject({ models: expect.arrayContaining([expect.objectContaining({ model: 'gfs', available: false, error: 'publication-incomplete' })]) });
    replaceBucket();
    const unavailable = await call('/v1/catalog');
    expect(unavailable.status).toBe(200);
    expect(await unavailable.json())
      .toMatchObject({ models: PRODUCTS.map(product => ({ model: product.modelId, available: false, error: 'publication-unavailable' })) });
  });
  it('validates blank tiles and bounds each origin response by build expiry', async () => {
    const first = await call(tile());
    expect(first.status).toBe(200);
    expect(first.headers.get('content-type')).toBe('image/webp');
    expect(first.headers.get('cache-control')).toBe('public, max-age=60, immutable');
    const bytes = new Uint8Array(await first.arrayBuffer()), text = (from: number, to: number) => new TextDecoder().decode(bytes.subarray(from, to));
    expect(bytes.byteLength).toBeGreaterThan(25);
    expect(text(0, 4)).toBe('RIFF');
    expect(text(8, 12)).toBe('WEBP');
    const dims = (bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24)) >>> 0;
    expect((dims & 0x3fff) + 1).toBe(256);
    expect(((dims >>> 14) & 0x3fff) + 1).toBe(256);
    vi.setSystemTime(now + 10_000);
    expect((await call(tile())).headers.get('cache-control')).toBe('public, max-age=50, immutable');
    expect((await call(`/tiles/gfs/${primary}/usable-lift-agl/f999/1/0/0.webp`)).status).toBe(404);
    const hits = cache.matches;
    vi.setSystemTime(now + 60_000);
    const expired = await call(tile());
    expect(expired.status).toBe(404);
    expect(expired.headers.get('cache-control')).toBe('no-store');
    expect(cache.matches).toBe(hits);
  });
  it('preserves pinned origin tiles across rollback and rejects them after retention removal', async () => {
    const target = publication(secondary);
    bucket.install(target, publication(primary));
    const first = await call(tile());
    expect(first.status).toBe(200);
    await first.arrayBuffer();
    const pointer = bucket.objects.get('catalog/gfs/latest.json') as { latestBuildId: string };
    bucket.objects.set('catalog/gfs/latest.json', { ...pointer, latestBuildId: target.manifest.buildId });
    vi.setSystemTime(now + 16_000);
    expect(await (await call('/v1/models/gfs/latest')).json()).toMatchObject({ pointer: { latestBuildId: target.manifest.buildId } });
    const pinned = await call(tile());
    expect(pinned.status).toBe(200);
    expect(pinned.headers.get('x-av-response-cache')).toBe('not-applicable');
    await pinned.arrayBuffer();
    const matches = cache.matches;
    bucket.install(target);
    vi.setSystemTime(now + 32_000);
    const removed = await call(tile());
    expect(removed.status).toBe(404);
    expect(removed.headers.get('cache-control')).toBe('no-store');
    expect(cache.matches).toBe(matches);
    await removed.arrayBuffer();
  });
  it('rejects a retained v4 manifest before cache, blank tiles or sample ranges', async () => {
    const old = publication(bad);
    bucket.install(old, publication(primary));
    bucket.objects.set(old.retained.manifestKey, { ...old.manifest, version: 4 });
    for (const path of [tile(bad), `/v1/models/gfs/runs/${bad}/sample?lat=0&lon=0&frame=all&layers=precip-rate`]) {
      const result = await call(path);
      expect(result.status).toBe(503);
      expect(result.headers.get('cache-control')).toBe('no-store');
      expect(((await result.json()) as { title: string }).title).toBe('publication-invalid');
      expect([...cache.entries.keys()].some(url => url.startsWith('https://api.example'))).toBe(false);
    }
    expect(sampleReads()).toHaveLength(0);
  });
  it('limits sample requests before any R2 reads and fails closed if limiter or client IP is unavailable', async () => {
    const path = `/v1/models/gfs/runs/${primary}/sample?lat=0&lon=0`;
    limiter.limit.mockResolvedValue({ success: false });
    const limited = await call(path, { headers: { 'cf-connecting-ip': '2001:db8::1', 'x-forwarded-for': '203.0.113.1' } });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('cache-control')).toBe('no-store');
    expect(limiter.limit).toHaveBeenCalledWith({ key: '2001:db8::1' });
    expect(bucket.reads).toHaveLength(0);
    limiter.limit.mockRejectedValue(new Error('unavailable'));
    const failed = await call(path);
    expect(failed.status).toBe(503);
    expect(failed.headers.get('cache-control')).toBe('no-store');
    expect(bucket.reads).toHaveLength(0);
    expect((await app.fetch(new Request(`https://api.example${path}`, { headers: { 'x-forwarded-for': '192.0.2.7' } }), bindings(), ctx)).status).toBe(503);
    expect((await request(path, undefined, { SAMPLE_RATE_LIMITER: undefined as never })).status).toBe(503);
    expect(bucket.reads).toHaveLength(0);
  });
  it('allows a missing IP only with the explicit local flag and a working limiter', async () => {
    const local = (env: Partial<Bindings> = {}) => app.fetch(new Request(`http://localhost:8787/v1/models/gfs/runs/${primary}/sample?lat=0&lon=0&layers=precip-rate`),
      bindings(env), ctx);
    expect((await local()).status).toBe(503);
    expect((await local({ AV_LOCAL_DEVELOPMENT: 'false' })).status).toBe(503);
    expect((await local({ AV_LOCAL_DEVELOPMENT: 'true', SAMPLE_RATE_LIMITER: undefined as never })).status).toBe(503);
    expect((await local({ AV_LOCAL_DEVELOPMENT: 'true' })).status).toBe(200);
    expect(limiter.limit).toHaveBeenCalledWith({ key: 'localhost' });
    limiter.limit.mockResolvedValue({ success: false });
    expect((await local({ AV_LOCAL_DEVELOPMENT: 'true' })).status).toBe(429);
  });
  it('rejects malformed client IPs even in local development', async () => {
    for (const ip of ['999.1.1.1', '1.2.3', '01.2.3.4', '1.2.3.4.5', 'abcd:ef', '::::', '2001:db8::1::2', '::ffff:999.1.1.1', 'garbage']) {
      for (const local of [undefined, 'true']) {
        const result = await request(`/v1/models/gfs/runs/${primary}/sample?lat=0&lon=0`, { headers: { 'cf-connecting-ip': ip } }, { AV_LOCAL_DEVELOPMENT: local });
        expect(result.status, ip).toBe(503);
      }
    }
    expect(limiter.limit).not.toHaveBeenCalled();
    expect(bucket.reads).toHaveLength(0);
  });
  it('uses valid IPv4 and IPv6 addresses as limiter keys', async () => {
    for (const ip of ['192.0.2.1', '2001:db8::1', '::1', '::ffff:192.0.2.1']) {
      expect((await call(`/v1/models/gfs/runs/${primary}/sample?lat=0&lon=0&layers=precip-rate`, { headers: { 'cf-connecting-ip': ip } })).status, ip).toBe(200);
      expect(limiter.limit).toHaveBeenLastCalledWith({ key: ip });
    }
  });
  it('rejects repeated uncached samples before further R2 reads', async () => {
    let count = 0;
    limiter.limit.mockImplementation(async () => ({ success: ++count <= 2 }));
    for (const lon of ['0', '0.01']) expect((await call(`/v1/models/gfs/runs/${primary}/sample?lat=0&lon=${lon}&layers=precip-rate`)).status).toBe(200);
    const readCount = bucket.reads.length;
    expect((await call(`/v1/models/gfs/runs/${primary}/sample?lat=0&lon=0.02&layers=precip-rate`)).status).toBe(429);
    expect(bucket.reads).toHaveLength(readCount);
  });
  it('reports an expected but absent archive as 503 and does not cache it', async () => {
    const result = await call(tile(primary, 0));
    expect(result.status).toBe(503);
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(cachedResponses()).toEqual([]);
  });
  it('serves HEAD, ETags, CORS and structured method errors', async () => {
    const first = await call(tile());
    expect(first.headers.get('access-control-allow-origin')).toBe('*');
    const head = await call(tile(), { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    expect(head.headers.get('etag')).toBe(first.headers.get('etag'));
    expect((await call(tile(), { headers: { 'if-none-match': first.headers.get('etag')! } })).status).toBe(304);
    const invalid = await call(tile(), { method: 'POST' });
    expect(invalid.status).toBe(405);
    expect(invalid.headers.get('access-control-allow-origin')).toBe('*');
    expect((await call(tile(), { method: 'OPTIONS' })).status).toBe(204);
  });
  it.each(['missing', 'short', 'expired'] as const)('does one uncached read for a %s pack and permits a healthy retry', async defect => {
    Object.assign(bucket, { missingSamples: defect === 'missing', shortRange: defect === 'short', expireDuringRange: defect === 'expired' });
    const result = await call(allFrames);
    expect(result.status).toBe(defect === 'expired' ? 404 : 503);
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(sampleReads()).toHaveLength(1);
    expect(cachedResponses()).toEqual([]);
    Object.assign(bucket, { missingSamples: false, shortRange: false, expireDuringRange: false });
    vi.setSystemTime(now);
    expect((await call(allFrames)).status).toBe(200);
    expect(sampleReads()).toHaveLength(2);
  });

  it('cancels a sample body with mismatched object size before reading it and permits retry', async () => {
    const get = bucket.get.bind(bucket), cancel = vi.fn(), pull = vi.fn();
    let invalid = true;
    vi.spyOn(bucket, 'get').mockImplementation(async (key, options) => key.includes('/samples/') && invalid
      ? { size: 1, body: new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 }) }
      : get(key, options));
    const result = await call(allFrames);
    expect(result.status).toBe(503);
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(cancel).toHaveBeenCalledOnce();
    expect(pull).not.toHaveBeenCalled();
    expect(cachedResponses()).toEqual([]);
    invalid = false;
    expect((await call(allFrames)).status).toBe(200);
  });

  it('rejects oversized manifests before result selection or numeric reads', async () => {
    const oversized = publication(bad);
    bucket.install(oversized);
    bucket.objects.set(oversized.retained.manifestKey, new Uint8Array(MAX_MANIFEST_BYTES + 1));
    for (const query of ['lat=0&lon=0&frame=all', 'lat=0.125&lon=0.125&frame=f003&layers=precip-rate']) {
      const result = await call(`/v1/models/gfs/runs/${bad}/sample?${query}`);
      expect(result.status).toBe(503);
      expect(result.headers.get('cache-control')).toBe('no-store');
    }
    expect(sampleReads()).toHaveLength(0);
    expect(cachedResponses()).toEqual([]);
  });

  it.each(['storedCells', 'channelCount', 'bytes', 'key'] as const)('rejects inconsistent pack %s before numeric reads or response cache', async field => {
    const pub = publication(bad), samples = pub.manifest.surfaces[0]!.samples;
    if (field === 'key') samples.shards[0]!.key = 'builds/another/sample.bin';
    else if (field === 'bytes') samples.shards[0]!.bytes++;
    else samples[field]++;
    bucket.install(pub);
    expect((await call(`/v1/models/gfs/runs/${bad}/sample?lat=0&lon=0&frame=all&layers=precip-rate`)).status).toBe(503);
    expect(cachedResponses()).toEqual([]);
    expect(sampleReads()).toHaveLength(0);
  });

  it('does zero numeric reads outside coverage and fails missing or short ranges visibly', async () => {
    const outside = await call(`/v1/models/gfs/runs/${primary}/sample?lat=-50&lon=0&frame=all`);
    expect(outside.status).toBe(200);
    expect(((await outside.json()) as { frames: { layers: Record<string, { status: string }> }[] }).frames[0]!.layers['precip-rate']!.status).toBe('outside-domain');
    expect(sampleReads()).toHaveLength(0);
    bucket.missingSamples = true;
    const missing = await call(`/v1/models/gfs/runs/${primary}/sample?lat=0&lon=0&layers=precip-rate`);
    expect(missing.status).toBe(503);
    expect(missing.headers.get('cache-control')).toBe('no-store');
    bucket.missingSamples = false; bucket.shortRange = true;
    expect((await call(`/v1/models/gfs/runs/${primary}/sample?lat=0&lon=0&layers=precip-rate`)).status).toBe(503);
  });
  it('rejects oversized selection, malformed coordinates and invalid pointers', async () => {
    const tooMany = Array.from({ length: Math.floor(MAX_SAMPLE_VALUES / 3) + 1 }, (_, i) => `f${i}`).join(',');
    expect((await call(`/v1/models/gfs/runs/${primary}/sample?lat=0&lon=0&frame=${tooMany}`)).status).toBe(429);
    for (const query of ['lat=nan&lon=0', 'lat=91&lon=0', 'lat=0&lon=', 'lat=0&lon=0&layers=precip-rate,precip-rate']) {
      const result = await call(`/v1/models/gfs/runs/${primary}/sample?${query}`);
      expect(result.status).toBe(400);
      expect(result.headers.get('access-control-allow-origin')).toBe('*');
    }
    replaceBucket().objects.set('catalog/gfs/latest.json', { version: 1, model: 'gfs', retained: [] });
    const result = await call('/v1/models/gfs/latest');
    expect(result.status).toBe(503);
    expect(result.headers.get('cache-control')).toBe('no-store');
  });
  it('checks expiry again after an in-flight numeric read', async () => {
    bucket.expireDuringRange = true;
    expect((await call(`/v1/models/gfs/runs/${primary}/sample?lat=0&lon=0&layers=precip-rate`)).status).toBe(404);
    expect(cachedResponses()).toEqual([]);
  });
  it('serves warm tile GET, HEAD and 304 responses without re-reading manifest.json from R2', async () => {
    const first = await call(tile()), manifestReads = () => reads(key => key === `builds/gfs/${primary}/manifest.json`);
    expect(first.status).toBe(200);
    expect(manifestReads().length).toBe(1);
    expect((await call(tile())).status).toBe(200);
    expect((await call(tile(), { method: 'HEAD' })).status).toBe(200);
    expect((await call(tile(), { headers: { 'if-none-match': first.headers.get('etag')! } })).status).toBe(304);
    expect(manifestReads()).toHaveLength(1);
  });
  it('indexes every independently loaded manifest during concurrent cold requests', async () => {
    const responses = await Promise.all(Array.from({ length: 4 }, () => call(tile())));
    expect(responses.map(result => result.status)).toEqual([200, 200, 200, 200]);
    const coldReads = buildManifestReads().length;
    expect((await call(tile())).status).toBe(200);
    expect(buildManifestReads()).toHaveLength(coldReads);
    vi.setSystemTime(now + 60_000);
    const matches = cache.matches;
    expect((await call(tile())).status).toBe(404);
    expect(cache.matches).toBe(matches);
  });

  it('rejects ambiguous artifact records without caching the invalid manifest', async () => {
    const pub = publication(primary);
    pub.manifest.artifacts.push({ ...pub.manifest.artifacts[0]! });
    bucket.install(pub);
    const ambiguous = await call(tile());
    expect(ambiguous.status).toBe(503);
    expect((await ambiguous.json() as { title: string }).title).toBe('publication-invalid');
    expect(cachedResponses()).toEqual([]);
    expect(cachedManifest()).toBe(false);
    pub.manifest.artifacts.pop();
    expect((await call(tile())).status).toBe(200);
    expect(buildManifestReads()).toHaveLength(2);
  });

  it('does not cache a cold manifest that expires while its body is read', async () => {
    const get = bucket.get.bind(bucket);
    const spy = vi.spyOn(bucket, 'get').mockImplementation(async (key, options) => {
      const object = await get(key, options);
      if (!key.endsWith('/manifest.json') || !object) return object;
      return { ...object, body: object.body.pipeThrough(new TransformStream({ transform(chunk, controller) {
        vi.setSystemTime(now + 60_000);
        controller.enqueue(chunk);
      } })) };
    });
    expect((await call(tile())).status).toBe(404);
    expect(cachedResponses()).toEqual([]);
    spy.mockRestore();
    vi.setSystemTime(now);
    expect((await call(tile())).status).toBe(200);
    expect(buildManifestReads()).toHaveLength(2);
  });

  it('coalesces concurrent cold pointer and manifest loads into materialized data', async () => {
    const results = await Promise.all(Array.from({ length: 24 }, () => call('/v1/models/gfs/latest?expand=manifest')));
    expect(results.every(result => result.status === 200)).toBe(true);
    expect(pointerReads()).toHaveLength(1);
    expect(reads(key => key === `builds/gfs/${primary}/manifest.json`)).toHaveLength(1);
    expect((await results[0]!.json() as { manifest: { buildId: string } }).manifest.buildId).toBe(primary);
  });

  it('coalesces duplicate cold sample ranges and exposes request-scoped cost counters', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => call(allFrames)));
    expect(results.every(result => result.status === 200)).toBe(true);
    expect(sampleReads()).toHaveLength(1);
    expect(results.reduce((sum, result) => sum + Number(result.headers.get('x-av-r2-reads')), 0)).toBe(bucket.reads.length);
    const warm = await call(allFrames);
    expect(warm.headers.get('x-av-r2-reads')).toBe('0');
    expect(Number(warm.headers.get('x-av-cache-hits'))).toBeGreaterThan(0);
  });

  it('bypasses response caching through a deployment binding while retaining isolate metadata caches', async () => {
    await call(allFrames);
    const before = sampleReads().length, response = await request(allFrames, undefined, { AV_RESPONSE_CACHE: 'off' });
    expect(response.status).toBe(200);
    expect(response.headers.get('x-av-response-cache')).toBe('bypass');
    expect(response.headers.get('x-av-r2-reads')).toBe('1');
    expect(sampleReads().length).toBe(before + 1);
    expect((await call(allFrames)).headers.get('x-av-response-cache')).toBe('hit');
  });

  it('bounds unknown-build refreshes and briefly caches unavailable publications', async () => {
    fakeTimeouts();
    vi.setSystemTime(now);
    const unknown = await advance(Promise.all(Array.from({ length: 40 }, (_, i) => call(`/v1/models/gfs/runs/unknown-${i}`))));
    expect(unknown.filter(result => result.status === 404)).toHaveLength(32);
    expect(unknown.filter(result => result.status === 503)).toHaveLength(8);
    await Promise.all(unknown.map(async result => { if (result.status === 503) expect(await result.json()).toMatchObject({ title: 'resource-limit' }); else await result.body?.cancel(); }));
    expect(pointerReads()).toHaveLength(2);
    vi.setSystemTime(now + 1001);
    expect((await advance(call('/v1/models/gfs/runs/unknown-41'))).status).toBe(404);
    expect(pointerReads()).toHaveLength(3);
    replaceBucket();
    for (let i = 0; i < 10; i++) expect((await call('/v1/models/gfs/latest')).status).toBe(503);
    expect(bucket.reads).toHaveLength(1);
    bucket.install(publication(secondary));
    vi.setSystemTime(Date.now() + 5_001);
    expect((await call('/v1/models/gfs/latest')).status).toBe(200);
  });

  it('rejects an oversized object before reading its body and rejects oversized URLs before storage', async () => {
    const read = vi.fn(), get = bucket.get.bind(bucket);
    vi.spyOn(bucket, 'get').mockImplementation(async (key, options) => key === 'catalog/gfs/latest.json'
      ? { size: 128 * 1024 + 1, body: new ReadableStream({ pull: read }, { highWaterMark: 0 }) }
      : get(key, options));
    expect((await call('/v1/models/gfs/latest')).status).toBe(503);
    expect(read).not.toHaveBeenCalled();
    const count = bucket.reads.length;
    expect((await call(`/v1/models/gfs/latest?expand=${'x'.repeat(17 * 1024)}`)).status).toBe(400);
    expect(bucket.reads).toHaveLength(count);
  });

  it('rejects inherited object property names on palette endpoints with 404', async () => {
    for (const name of ['constructor.json', 'toString.json', 'valueOf.svg']) expect((await call(`/v1/palettes/${name}`)).status, name).toBe(404);
    expect((await call('/v1/palettes/__proto__.json')).status).toBe(400);
  });
  it('reports one structured event with a matched route and stable failure code', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {}), errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failure = new TypeError('R2 backend timeout'), event = (index: number) => JSON.parse(log.mock.calls[index]![0]);
    vi.spyOn(bucket, 'get').mockRejectedValueOnce(failure);
    const res = await call('/v1/models/gfs/latest');
    expect(res.status).toBe(503);
    expect(res.headers.get('server-timing')).toMatch(/worker;dur=\d+\.\d+, r2;dur=\d+\.\d+/);
    expect(log).toHaveBeenCalledTimes(1);
    expect(event(0)).toMatchObject({ event: 'api-request', method: 'GET', route: '/v1/models/:model/latest', model: 'gfs', status: 503,
      problemCode: 'publication-unavailable', r2Reads: 1 });
    expect(log.mock.calls[0]![0]).not.toContain('R2 backend timeout');
    expect(errorLog).toHaveBeenCalledExactlyOnceWith('Storage read failed', failure);

    log.mockClear();
    const metered = (method: string) => request(`/v1/models/gfs/runs/${primary}/sample?lat=0&lon=0&layers=precip-rate`, { method }, { AV_REQUEST_METRICS: 'true' });
    const valid = await metered('GET');
    expect(valid.status).toBe(200); await valid.arrayBuffer();
    expect(valid.headers.get('server-timing')).toContain('admit;dur=');
    const early = await metered('POST');
    expect(early.status).toBe(405); await early.arrayBuffer();
    expect(log).toHaveBeenCalledTimes(2);
    expect(event(0)).toMatchObject({ route: '/v1/models/:model/runs/:buildId/sample', model: 'gfs', buildId: primary, status: 200 });
    expect(event(1)).toMatchObject({ route: 'unmatched', status: 405, problemCode: 'method-not-allowed' });
    expect(log.mock.calls.flat().join(' ')).not.toContain('lat=0');
    await Promise.all(pending.splice(0));
  });

  it('records client cancellation without a publication failure', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {}), errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const controller = new AbortController();
    let release!: (value: null) => void, reading!: () => void;
    const read = new Promise<null>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { reading = resolve; });
    vi.spyOn(bucket, 'get').mockImplementationOnce(() => { reading(); return read; });
    const pendingResponse = app.fetch(new Request(`https://api.example/tiles/gfs/${primary}/precip-rate/f001/0/0/0.webp`, { signal: controller.signal }),
      bindings({ AV_REQUEST_METRICS: 'true' }), ctx);
    await started;
    controller.abort(new DOMException('Map moved', 'AbortError'));
    try {
      const res = await pendingResponse;
      expect(res.status).toBe(499);
      expect(res.body).toBeNull();
      expect(log).toHaveBeenCalledTimes(1);
      const event = JSON.parse(log.mock.calls[0]![0]);
      expect(event).toMatchObject({ status: 499, aborted: true });
      expect(event).not.toHaveProperty('problemCode');
      expect(errorLog).not.toHaveBeenCalled();
    } finally { release(null); await Promise.all(pending.splice(0)); }
  });
});

describe('errors and validators', () => {
  const latest = '/v1/models/gfs/latest', sample = () => `/v1/models/gfs/runs/${primary}/sample`;
  it('answers a storage body failure 503 with Retry-After and an unexpected error 500', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing = new ReadableStream<Uint8Array>({ pull(controller) { controller.error(new TypeError('stream reset')); } });
    vi.spyOn(bucket, 'get').mockResolvedValueOnce({ size: 10, body: failing } as never);
    const reset = await call(latest);
    expect(reset.status).toBe(503);
    expect(reset.headers.get('retry-after')).toBe('1');
    expect(reset.headers.get('access-control-expose-headers')).toContain('Retry-After');
    expect(await reset.json()).toMatchObject({ title: 'publication-unavailable' });
    vi.spyOn(contracts, 'computeFreshness').mockImplementationOnce(() => { throw new TypeError('bug'); });
    const bug = await call(latest);
    expect(bug.status).toBe(500);
    expect(bug.headers.get('retry-after')).toBeNull();
    expect(await bug.json()).toMatchObject({ title: 'internal-error' });
    expect(errorLog).toHaveBeenCalledWith('Worker request failed', expect.any(TypeError));
  });
  it('reads through a failing Cache API', async () => {
    vi.spyOn(cache, 'match').mockRejectedValue(new Error('cache unavailable'));
    expect((await call(latest)).status).toBe(200);
    expect((await call(tile(primary, 0))).status).toBe(503);
  });
  it('maps a corrupt archive to publication-invalid and a missing one to publication-incomplete', async () => {
    expect(await (await call(tile(primary, 0))).json()).toMatchObject({ title: 'publication-incomplete' });
    const { artifacts } = await (await call(`/v1/models/gfs/runs/${primary}`)).json() as { artifacts: { layer: string; frame: string; tilesKey: string }[] };
    bucket.objects.set(artifacts.find(item => item.layer === 'usable-lift-agl' && item.frame === 'f003')!.tilesKey, new Uint8Array(16_384).fill(7));
    const corrupt = await call(tile(primary, 0));
    expect(corrupt.status).toBe(503);
    expect(await corrupt.json()).toMatchObject({ title: 'publication-invalid' });
  });
  it('sends Retry-After on the limiter 429 and names bad parameters', async () => {
    limiter.limit.mockResolvedValueOnce({ success: false });
    const limited = await call(`${sample()}?lat=1&lon=1`);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('10');
    const detail = async (path: string) => ((await (await call(path)).json()) as { detail: string }).detail;
    expect(await detail(`${sample()}?lat=1`)).toBe('Invalid parameter: lon');
    expect(await detail(`${sample()}?lat=1&lat=2&lon=1`)).toBe('Invalid parameter: lat');
    expect(await detail(`${sample()}?lat=1&lon=1&foo=1`)).toBe('Unknown query parameter: foo');
    expect(await detail('/openapi.json?x=1')).toBe('Unknown query parameter: x');
  });
  it('revalidates discovery and the OpenAPI document with their ETags', async () => {
    for (const path of ['/v1/catalog', latest, '/openapi.json']) {
      const first = await call(path), etag = first.headers.get('etag');
      expect(etag, path).toMatch(/^"[a-f0-9]{64}"$/);
      expect((await call(path, { headers: { 'if-none-match': etag! } })).status, path).toBe(304);
    }
    expect((await call('/openapi.json')).headers.get('cache-control')).toBe('public, max-age=300');
  });
});

/** A one-group surface over `product`'s real coverage with its coverage objects. */
async function coverageFixture(product: ProductDefinition, native = false) {
  const { mask, description } = await realCoverage(product, native ? 'native' : 'fine');
  const sparse = encodeSparseCoverage(mask.coverage), channels = product.frameHours.length * (native ? 1 : 2);
  const layout = prepareShardedSamplePackLayout(mask.grid, mask.coverage.blockIds, channels);
  const hash = description.hash, prefix = `coverage/${hash}`;
  const surface: ForecastSurfaceV5 = {
    id: native ? 'native' : 'fine', kind: native ? 'native' : 'fine', grid: mask.grid, gridHash: description.descriptor.gridHash,
    coverage: { id: product.coverageId, hash, maskKey: `${prefix}/manifest.json`, maxZoom: product.maxNativeZoom, gridHash: description.descriptor.gridHash },
    layers: native ? ['precip-rate'] : ['usable-lift-msl', 'usable-lift-agl'],
    samples: { format: 'frame-group-block-shards-v1', blockSize: 16, channelOrder: 'frame-then-layer', channelCount: channels,
      coverageHash: hash, blockCount: layout.blockCount, storedCells: layout.storedCells,
      shards: layout.shards.map((shard, i) => ({ group: 0, firstFrame: 0, frameCount: product.frameHours.length, blockShard: i, firstBlock: shard.firstBlock, blockCount: shard.blockCount, storedCells: shard.byteLength / (channels * 5), bytes: shard.byteLength, key: `shard-${i}`, sha256: 'a'.repeat(64) })) }
  };
  return { surface, descriptor: description.descriptor, bytes: description.bytes, sparse, tiles: mask.tiles, layout };
}

it('retains configured fine and native masks within the cache budget', async () => {
  const fine = await Promise.all(PRODUCTS.map(product => coverageFixture(product)));
  const fixtures = [...fine, ...await Promise.all(PRODUCTS.filter(product => product.layers.includes('precip-rate')).map(product => coverageFixture(product, true)))];
  const objects = new Map<string, Uint8Array>();
  for (const item of fixtures) {
    const prefix = `coverage/${item.surface.coverage.hash}`;
    objects.set(`${prefix}/manifest.json`, item.bytes); objects.set(`${prefix}/sparse.bin`, item.sparse); objects.set(`${prefix}/tiles.bin`, item.tiles);
  }
  let reads = 0;
  const bucket = { get: async (key: string) => { reads++; return r2Object(objects.get(key)); } } as unknown as R2Bucket;
  for (const item of fixtures) {
    const grid = item.surface.grid, block = item.layout.block(0);
    const point = gridToGeographic(grid, block.column + block.width - 1.5, block.row + block.height - 1.5)!;
    const sample = planSample(grid, point.lat, point.lon)!;
    const plan = planShardedPackedSample(item.layout, sample, Array.from({ length: item.surface.samples.channelCount }, (_, i) => i));
    expect(plan.byteRange.length).toBe((block.width + 2) * item.surface.samples.channelCount * 5);
    expect(plan.byteRange.length).toBeLessThanOrEqual(MAX_SAMPLE_RANGE_BYTES);
    (await resolveSparseCoverage(bucket, item.surface, undefined, item.descriptor.bounds)).release();
  }
  const coldReads = reads;
  for (const item of fixtures) (await resolveSparseCoverage(bucket, item.surface, undefined, item.descriptor.bounds)).release();
  expect(reads).toBe(coldReads);
  expect(coverageMemory(bucket).cachedBytes).toBeLessThanOrEqual(ISOLATE_CACHE_BUDGETS.coverage);
  expect(coverageMemory(bucket).leasedBytes).toBe(0);
  let peakCold = 0;
  const concurrent = { get: async (key: string) => {
    peakCold = Math.max(peakCold, inFlightAllocationBytes());
    return r2Object(objects.get(key));
  } } as unknown as R2Bucket;
  const concurrentLeases = await Promise.all(fine.map(item => resolveSparseCoverage(concurrent, item.surface, undefined, item.descriptor.bounds)));
  for (const lease of concurrentLeases) lease.release();
  expect(peakCold).toBeLessThanOrEqual(32 * 1024 * 1024);
  expect(coverageMemory(concurrent).leasedBytes).toBe(0);
});

it('bounds rotating retained masks and coalesces leases until delayed reads settle', async () => {
  const item = await coverageFixture(INDEXED_PRODUCT), objects = new Map<string, Uint8Array>();
  const surfaces = Array.from({ length: 8 }, (_, i) => {
    const bytes = new TextEncoder().encode(JSON.stringify({ ...item.descriptor, policy: `rotation-${i}` })), hash = sha256Hex(bytes), prefix = `coverage/${hash}`;
    objects.set(`${prefix}/manifest.json`, bytes); objects.set(`${prefix}/sparse.bin`, item.sparse); objects.set(`${prefix}/tiles.bin`, item.tiles);
    return { ...item.surface, coverage: { ...item.surface.coverage, hash, maskKey: `${prefix}/manifest.json` }, samples: { ...item.surface.samples, coverageHash: hash } };
  });
  const gates: (() => void)[] = [];
  let peakReserved = 0;
  const bucket = { get: async (key: string) => {
    peakReserved = Math.max(peakReserved, inFlightAllocationBytes());
    if (key.startsWith('range-')) {
      await new Promise<void>(resolve => { gates.push(resolve); });
      return { size: 1, body: bodyOf(Uint8Array.of(0)) };
    }
    return r2Object(objects.get(key));
  } } as unknown as R2Bucket;
  const first = await resolveSparseCoverage(bucket, surfaces[0]);
  const charged = coverageMemory(bucket).leasedBytes;
  const same = await resolveSparseCoverage(bucket, surfaces[0]);
  expect(coverageMemory(bucket).leasedBytes).toBe(charged);
  same.release();
  const leases = [first];
  const requests: Promise<void>[] = [];
  const delay = (lease: typeof first) => {
    requests.push((async () => { try { await bucket.get(`range-${requests.length}`, { range: { offset: 0, length: 1 } }); } finally { lease.release(); } })());
  };
  delay(first);
  let peak = charged, rejected = false;
  try {
    for (const surface of surfaces.slice(1)) {
      try { const lease = await resolveSparseCoverage(bucket, surface); leases.push(lease); delay(lease); }
      catch (error) { expect(error).toBeInstanceOf(ResourceLimitError); rejected = true; break; }
      peak = Math.max(peak, coverageMemory(bucket).leasedBytes);
      expect(coverageMemory(bucket).cachedBytes).toBeLessThanOrEqual(ISOLATE_CACHE_BUDGETS.coverage);
      expect(coverageMemory(bucket).leasedBytes).toBeLessThanOrEqual(32 * 1024 * 1024);
    }
    expect(rejected).toBe(true);
    expect(leases.length).toBeGreaterThan(1);
    const again = await resolveSparseCoverage(bucket, surfaces[0]);
    expect(again.coverage.mask).toBe(first.coverage.mask);
    expect(coverageMemory(bucket).leasedBytes).toBe(peak);
    again.release();
  } finally { for (const gate of gates) gate(); await Promise.all(requests); }
  expect(coverageMemory(bucket).leasedBytes).toBe(0);
  expect(peakReserved).toBeLessThanOrEqual(32 * 1024 * 1024);
});
