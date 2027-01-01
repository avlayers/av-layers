import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PRODUCTS } from '@av/contracts/models';
import { createApp } from '../src/index';
import { reserveAllocation } from '../src/resources';
import { MemoryCache, apiRequest, encodeJson, narrowBounds, waitContext, workerEnv } from './api-env';
import { NOW, createV5Fixture } from './v5-fixture';

type Fixture = ReturnType<typeof createV5Fixture>;
let cache: MemoryCache;
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); cache = new MemoryCache(); vi.stubGlobal('caches', { default: cache }); });
afterEach(() => { vi.useRealTimers(); });

async function call(fixture: Fixture, path: string, options: { app?: ReturnType<typeof createApp>; cache?: 'off'; method?: string; headers?: HeadersInit; deploymentId?: string; signal?: AbortSignal } = {}): Promise<Response> {
  const owners = waitContext(), env = workerEnv(fixture.bucket, { AV_RESPONSE_CACHE: options.cache, AV_DEPLOYMENT_ID: options.deploymentId });
  const response = await (options.app ?? fixture.app).fetch(apiRequest(path, { method: options.method, headers: options.headers, signal: options.signal }), env, owners.ctx);
  const bytes = await response.arrayBuffer();
  await Promise.all(owners.owners);
  return new Response(response.status === 304 ? null : bytes, { status: response.status, headers: response.headers });
}
const metadata = ['/v1/catalog', '/v1/models/gfs/latest', '/v1/models/gfs/latest?expand=manifest', '/v1/models/gfs/runs'];
const pointer = (fixture: Fixture) => JSON.parse(new TextDecoder().decode(fixture.objects.get('catalog/gfs/latest.json')!));
const writePointer = (fixture: Fixture, value: unknown) => fixture.objects.set('catalog/gfs/latest.json', encodeJson(value));

it.each(metadata)('reuses bounded edge responses while browsers revalidate: %s', async path => {
  const fixture = createV5Fixture();
  const first = await call(fixture, path);
  expect(first.status).toBe(200);
  expect(first.headers.get('cache-control')).toBe('public, max-age=0, s-maxage=15, must-revalidate');
  expect(first.headers.get('x-av-response-cache')).toBe('miss');
  const body = await first.text(), reads = fixture.get.mock.calls.length;
  vi.setSystemTime(NOW + 1000);
  const hit = await call(fixture, path);
  expect(hit.status).toBe(200);
  expect(hit.headers.get('x-av-response-cache')).toBe('hit');
  expect(hit.headers.get('cache-control')).toBe('public, max-age=0, s-maxage=14, must-revalidate');
  expect(await hit.text()).toBe(body);
  expect(fixture.get).toHaveBeenCalledTimes(reads);
  expect(cache.puts).toBe(1);
});

it.each(metadata)('keeps one ETag for a run after the edge entry lapses, so browsers get 304: %s', async path => {
  const fixture = createV5Fixture();
  const first = await call(fixture, path);
  const etag = first.headers.get('etag')!;
  expect(await first.text()).not.toMatch(/ageSeconds|cycleAgeSeconds|horizonRemainingSeconds/);
  vi.setSystemTime(NOW + 20_000);
  const rebuilt = await call(fixture, path, { headers: { 'if-none-match': etag } });
  expect(rebuilt.headers.get('x-av-response-cache')).toBe('miss');
  expect(rebuilt.status).toBe(304);
  expect(rebuilt.headers.get('etag')).toBe(etag);
  expect(await rebuilt.text()).toBe('');
});

it('keeps expansion variants separate and caps edge freshness by pointer age', async () => {
  const fixture = createV5Fixture();
  await call(fixture, '/v1/models/gfs/latest');
  vi.setSystemTime(NOW + 10_000);
  const expanded = await call(fixture, '/v1/models/gfs/latest?expand=manifest');
  expect(expanded.headers.get('cache-control')).toBe('public, max-age=0, s-maxage=5, must-revalidate');
  expect(await expanded.json()).toHaveProperty('manifest');
  expect(cache.entries.size).toBe(2);
  expect([...cache.entries.values()].every(entry => entry.until === NOW + 15_000)).toBe(true);
  vi.setSystemTime(NOW + 14_000);
  const hit = await call(fixture, '/v1/models/gfs/latest');
  expect(hit.headers.get('cache-control')).toContain('s-maxage=1,');
  expect(hit.headers.get('x-av-response-cache')).toBe('hit');
  vi.setSystemTime(NOW + 15_000);
  const refreshed = await call(fixture, '/v1/models/gfs/latest');
  expect(refreshed.headers.get('x-av-response-cache')).toBe('miss');
  expect(refreshed.headers.get('cache-control')).toContain('s-maxage=15,');
});

it('changes cached discovery when latest or retained membership changes after refresh', async () => {
  const fixture = createV5Fixture(), original = pointer(fixture);
  const next = createV5Fixture({ buildId: '20261101T000000Z-00000000-0000-0000-0000-000000000002' });
  for (const [key, bytes] of next.objects) fixture.objects.set(key, bytes);
  const newer = pointer(fixture);
  writePointer(fixture, { ...newer, retained: [...original.retained, ...newer.retained] });
  expect(await (await call(fixture, '/v1/models/gfs/latest')).json()).toMatchObject({ pointer: { latestBuildId: next.buildId } });
  const firstKeys = new Set(cache.entries.keys());
  writePointer(fixture, { ...newer, latestBuildId: fixture.buildId, retained: [...original.retained, ...newer.retained] });
  vi.setSystemTime(NOW + 15_000);
  const rollback = await call(fixture, '/v1/models/gfs/latest');
  expect(rollback.headers.get('x-av-response-cache')).toBe('miss');
  expect(await rollback.json()).toMatchObject({ pointer: { latestBuildId: fixture.buildId } });
  expect([...cache.entries.keys()].some(key => !firstKeys.has(key))).toBe(true);
  const before = await call(fixture, '/v1/models/gfs/runs');
  expect((await before.json() as { retained: unknown[] }).retained).toHaveLength(2);
  writePointer(fixture, original);
  vi.setSystemTime(NOW + 30_000);
  const pruned = await call(fixture, '/v1/models/gfs/runs');
  expect(pruned.headers.get('x-av-response-cache')).toBe('miss');
  expect((await pruned.json() as { retained: unknown[] }).retained).toHaveLength(1);
});

it('bounds unavailable catalog caching by the remaining negative-pointer deadline', async () => {
  const fixture = createV5Fixture();
  fixture.objects.delete('catalog/gfs/latest.json');
  const first = await call(fixture, '/v1/catalog');
  expect(first.status).toBe(200);
  expect(first.headers.get('cache-control')).toContain('s-maxage=5,');
  expect(await first.json()).toMatchObject({ models: [{ available: false }] });
  vi.setSystemTime(NOW + 4000);
  const hit = await call(fixture, '/v1/catalog');
  expect(hit.headers.get('x-av-response-cache')).toBe('hit');
  expect(hit.headers.get('cache-control')).toContain('s-maxage=1,');
  const installed = createV5Fixture();
  fixture.objects.set('catalog/gfs/latest.json', installed.objects.get('catalog/gfs/latest.json')!);
  vi.setSystemTime(NOW + 5000);
  const ready = await call(fixture, '/v1/catalog');
  expect(ready.headers.get('x-av-response-cache')).toBe('miss');
  expect(await ready.json()).toMatchObject({ models: [{ available: true }] });
});

it('validates deployed products before hits and separates compatible configuration changes', async () => {
  const fixture = createV5Fixture();
  await call(fixture, '/v1/models/gfs/latest?expand=manifest');
  const matches = cache.matches;
  const invalid = createApp({ products: { gfs: narrowBounds(fixture.product) } });
  const rejected = await call(fixture, '/v1/models/gfs/latest?expand=manifest', { app: invalid });
  expect(rejected.status).toBe(503);
  expect(rejected.headers.get('cache-control')).toBe('no-store');
  expect(cache.matches).toBe(matches);
  const changed = createApp({ products: { gfs: { ...fixture.product, label: 'Updated model label' } } });
  await call(fixture, '/v1/catalog');
  const updated = await call(fixture, '/v1/catalog', { app: changed });
  expect(updated.headers.get('x-av-response-cache')).toBe('miss');
  expect(await updated.json()).toMatchObject({ models: [{ label: 'Updated model label' }] });
});

it('caps runs at retained expiry and re-filters when cache lookup crosses that deadline', async () => {
  const fixture = createV5Fixture(), current = pointer(fixture);
  current.retained.push({ ...current.retained[0], buildId: '20261101T000000Z-00000000-0000-0000-0000-000000000003', manifestKey: 'builds/gfs/20261101T000000Z-00000000-0000-0000-0000-000000000003/manifest.json', expiresAt: new Date(NOW + 2000).toISOString() });
  writePointer(fixture, current);
  const first = await call(fixture, '/v1/models/gfs/runs');
  expect(first.headers.get('cache-control')).toContain('s-maxage=2,');
  const match = cache.match.bind(cache);
  vi.spyOn(cache, 'match').mockImplementation(async request => { const response = await match(request); vi.setSystemTime(NOW + 2000); return response; });
  const crossed = await call(fixture, '/v1/models/gfs/runs');
  expect(crossed.headers.get('cache-control')).toContain('s-maxage=0,');
  expect((await crossed.json() as { retained: unknown[] }).retained).toHaveLength(1);
});

it('rejects a pinned latest build expiring during edge lookup', async () => {
  const path = '/v1/models/gfs/latest';
  const fixture = createV5Fixture();
  await call(fixture, path);
  const match = cache.match.bind(cache);
  vi.spyOn(cache, 'match').mockImplementation(async request => { const response = await match(request); vi.setSystemTime(Date.parse(fixture.manifest.expiresAt)); return response; });
  const expired = await call(fixture, path);
  expect(expired.status).toBe(404);
  expect(expired.headers.get('cache-control')).toBe('no-store');
});

it.each(['publication-invalid', 'publication-incomplete', 'not-retained'] as const)('isolates and recovers a catalog model with %s without retrying', async error => {
  const fixture = createV5Fixture(), other = createV5Fixture({ product: { ...fixture.product, modelId: 'rrfs' } });
  for (const [key, value] of other.objects) fixture.objects.set(key, value);
  const app = createApp({ products: { gfs: fixture.product, rrfs: other.product } });
  const pointerKey = 'catalog/rrfs/latest.json', manifestKey = `builds/rrfs/${other.buildId}/manifest.json`;
  if (error === 'publication-invalid') fixture.objects.set(pointerKey, new TextEncoder().encode('{}'));
  else if (error === 'publication-incomplete') fixture.objects.delete(manifestKey);
  else {
    const current = JSON.parse(new TextDecoder().decode(other.objects.get(pointerKey)!));
    current.retained[0].expiresAt = new Date(NOW).toISOString();
    fixture.objects.set(pointerKey, encodeJson(current));
  }
  const first = await call(fixture, '/v1/catalog', { app });
  expect(first.status).toBe(200);
  expect(first.headers.get('x-av-response-cache')).toBe('bypass');
  expect(first.headers.get('cache-control')).toBe('no-store');
  expect(await first.json()).toMatchObject({ models: [{ model: 'gfs', available: true }, { model: 'rrfs', available: false, error }] });
  expect(fixture.get.mock.calls.filter(([key]) => key === pointerKey)).toHaveLength(1);
  expect(fixture.get.mock.calls.filter(([key]) => key === manifestKey)).toHaveLength(error === 'publication-incomplete' ? 1 : 0);
  expect(cache.puts).toBe(0);
  const latest = await call(fixture, '/v1/models/rrfs/latest', { app });
  expect(latest.status).toBe(error === 'not-retained' ? 404 : 503);
  expect(await latest.json()).toMatchObject({ title: error });

  for (const key of [pointerKey, manifestKey]) fixture.objects.set(key, other.objects.get(key)!);
  if (error === 'not-retained') vi.setSystemTime(NOW + 15_000);
  const recovered = await call(fixture, '/v1/catalog', { app });
  expect(recovered.headers.get('x-av-response-cache')).toBe('miss');
  expect(await recovered.json()).toMatchObject({ models: [{ model: 'gfs', available: true }, { model: 'rrfs', available: true }] });
});

it.each(['pointer', 'manifest'] as const)('retries one failed %s storage read per model and lists the model available', async target => {
  const fixture = createV5Fixture(), other = createV5Fixture({ product: { ...fixture.product, modelId: 'rrfs' } });
  for (const [key, value] of other.objects) fixture.objects.set(key, value);
  const app = createApp({ products: { gfs: fixture.product, rrfs: other.product } }), read = fixture.get.getMockImplementation()!;
  const pointerKey = 'catalog/rrfs/latest.json', manifestKey = `builds/rrfs/${other.buildId}/manifest.json`;
  const failKey = target === 'pointer' ? pointerKey : manifestKey;
  let failedOnce = false;
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  fixture.get.mockImplementation(async (key, options) => {
    if (key === failKey && !failedOnce) { failedOnce = true; throw new Error('R2 transient error'); }
    return read(key, options);
  });
  const response = await call(fixture, '/v1/catalog', { app });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('s-maxage=15,');
  expect(await response.json()).toMatchObject({ models: [{ model: 'gfs', available: true }, { model: 'rrfs', available: true }] });
  expect(fixture.get.mock.calls.filter(([key]) => key === pointerKey)).toHaveLength(target === 'pointer' ? 2 : 1);
  expect(fixture.get.mock.calls.filter(([key]) => key === manifestKey)).toHaveLength(target === 'manifest' ? 2 : 1);
  expect(logged).not.toHaveBeenCalled();
  logged.mockRestore();
});

it('limits catalog storage retries to at most one per model and request', async () => {
  const fixture = createV5Fixture(), other = createV5Fixture({ product: { ...fixture.product, modelId: 'rrfs' } });
  for (const [key, value] of other.objects) fixture.objects.set(key, value);
  const app = createApp({ products: { gfs: fixture.product, rrfs: other.product } }), read = fixture.get.getMockImplementation()!;
  const pointerKey = 'catalog/rrfs/latest.json', manifestKey = `builds/rrfs/${other.buildId}/manifest.json`;
  let pointerFailed = false, manifestFailed = false;
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  fixture.get.mockImplementation(async (key, options) => {
    if (key === pointerKey && !pointerFailed) { pointerFailed = true; throw new Error('R2 pointer blip'); }
    if (key === manifestKey && !manifestFailed) { manifestFailed = true; throw new Error('R2 manifest blip'); }
    return read(key, options);
  });
  const response = await call(fixture, '/v1/catalog', { app });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toMatchObject({ models: [{ model: 'gfs', available: true }, { model: 'rrfs', available: false, error: 'storage-unavailable' }] });
  expect(fixture.get.mock.calls.filter(([key]) => key === pointerKey)).toHaveLength(2);
  expect(fixture.get.mock.calls.filter(([key]) => key === manifestKey)).toHaveLength(1);
  logged.mockRestore();
});

it('lists a model whose storage read failed twice as storage-unavailable, uncached, beside the others', async () => {
  const fixture = createV5Fixture(), other = createV5Fixture({ product: { ...fixture.product, modelId: 'rrfs' } });
  for (const [key, value] of other.objects) fixture.objects.set(key, value);
  const app = createApp({ products: { gfs: fixture.product, rrfs: other.product } }), read = fixture.get.getMockImplementation()!;
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  fixture.get.mockImplementation(async (key, options) => { if (key === 'catalog/rrfs/latest.json') throw new Error('R2 internal error'); return read(key, options); });
  const failed = await call(fixture, '/v1/catalog', { app });
  expect(failed.status).toBe(200);
  expect(failed.headers.get('x-av-response-cache')).toBe('bypass');
  expect(failed.headers.get('cache-control')).toBe('no-store');
  expect(await failed.json()).toMatchObject({ models: [{ model: 'gfs', available: true }, { model: 'rrfs', available: false, error: 'storage-unavailable' }] });
  expect(fixture.get.mock.calls.filter(([key]) => key === 'catalog/rrfs/latest.json')).toHaveLength(2);
  expect(cache.puts).toBe(0);
  fixture.get.mockImplementation(read);
  const recovered = await call(fixture, '/v1/catalog', { app });
  expect(await recovered.json()).toMatchObject({ models: [{ model: 'gfs', available: true }, { model: 'rrfs', available: true }] });
  expect(logged).toHaveBeenCalledWith('Storage read failed', expect.any(Error));
  logged.mockRestore();
});

it('does not retry a missing pointer or a canceled or past-deadline catalog storage read', async () => {
  const missing = createV5Fixture();
  missing.objects.delete('catalog/gfs/latest.json');
  const unpublished = await call(missing, '/v1/catalog');
  expect(unpublished.status).toBe(200);
  expect(await unpublished.json()).toMatchObject({ models: [{ model: 'gfs', available: false, error: 'publication-unavailable' }] });
  expect(missing.get.mock.calls.filter(([key]) => key === 'catalog/gfs/latest.json')).toHaveLength(1);

  const pastDeadline = createV5Fixture();
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  pastDeadline.get.mockImplementation(async () => { vi.setSystemTime(NOW + 15_000); throw new Error('R2 slow error'); });
  const timedOut = await call(pastDeadline, '/v1/catalog');
  expect(timedOut.status).toBe(200);
  expect(timedOut.headers.get('cache-control')).toBe('no-store');
  expect(await timedOut.json()).toMatchObject({ models: [{ model: 'gfs', available: false, error: 'storage-unavailable' }] });
  expect(pastDeadline.get).toHaveBeenCalledTimes(1);
  logged.mockRestore();

  const aborted = createV5Fixture(), controller = new AbortController();
  aborted.get.mockImplementation(async () => { controller.abort(new Error('gone')); throw new Error('R2 error'); });
  const canceled = await call(aborted, '/v1/catalog', { signal: controller.signal });
  expect(canceled.status).toBe(499);
  expect(aborted.get).toHaveBeenCalledTimes(1);
});

it('keeps healthy catalog models listed when one model hits the catalog request deadline on retry', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(NOW);
  const fixture = createV5Fixture(), other = createV5Fixture({ product: { ...fixture.product, modelId: 'rrfs' } });
  for (const [key, value] of other.objects) fixture.objects.set(key, value);
  const app = createApp({ products: { gfs: fixture.product, rrfs: other.product } }), read = fixture.get.getMockImplementation()!;
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  let rrfsCalls = 0, releaseHang!: () => void;
  const hang = new Promise<null>(resolve => { releaseHang = () => resolve(null); });
  fixture.get.mockImplementation(async (key, options) => {
    if (key === 'catalog/rrfs/latest.json') {
      rrfsCalls++;
      if (rrfsCalls === 1) throw new Error('R2 transient error');
      return hang;
    }
    return read(key, options);
  });
  const pending = call(fixture, '/v1/catalog', { app });
  while (cache.internal.size < 1 || rrfsCalls < 2) await new Promise(resolve => setImmediate(resolve));
  await vi.advanceTimersByTimeAsync(15_000);
  releaseHang();
  const response = await pending;
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('x-av-response-cache')).toBe('bypass');
  expect(await response.json()).toMatchObject({
    models: [{ model: 'gfs', available: true }, { model: 'rrfs', available: false, error: 'storage-unavailable' }]
  });
  expect(rrfsCalls).toBe(2);
  expect(cache.puts).toBe(0);
  expect(logged).toHaveBeenCalledWith('Storage read failed', expect.anything());
  logged.mockRestore();
});

it('marks only the catalog build expiring during edge lookup unavailable', async () => {
  const fixture = createV5Fixture(), other = createV5Fixture({ product: { ...fixture.product, modelId: 'rrfs' } });
  const expiry = new Date(NOW + 2000).toISOString();
  writePointer(fixture, { ...pointer(fixture), retained: [{ ...pointer(fixture).retained[0], expiresAt: expiry }] });
  fixture.objects.set(`builds/gfs/${fixture.buildId}/manifest.json`, encodeJson({ ...fixture.manifest, expiresAt: expiry }));
  for (const [key, value] of other.objects) fixture.objects.set(key, value);
  const app = createApp({ products: { gfs: fixture.product, rrfs: other.product } });
  expect((await call(fixture, '/v1/catalog', { app })).status).toBe(200);
  const match = cache.match.bind(cache);
  vi.spyOn(cache, 'match').mockImplementation(async request => { const response = await match(request); vi.setSystemTime(Date.parse(expiry)); return response; });
  const expired = await call(fixture, '/v1/catalog', { app });
  expect(expired.status).toBe(200);
  expect(expired.headers.get('cache-control')).toBe('no-store');
  expect(await expired.json()).toMatchObject({ models: [{ model: 'gfs', available: false, error: 'not-retained' }, { model: 'rrfs', available: true }] });
});

it('keeps Worker allocation exhaustion a whole-catalog error', async () => {
  const fixture = createV5Fixture(), release = reserveAllocation(32 * 1024 * 1024);
  try {
    const result = await call(fixture, '/v1/catalog');
    expect(result.status).toBe(503);
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(await result.json()).toMatchObject({ title: 'resource-limit', detail: 'Serving resource budget exceeded' });
    expect(cache.puts).toBe(0);
  } finally { release(); }
});

it('bypasses response cache when disabled and keeps health and errors uncached', async () => {
  const fixture = createV5Fixture();
  const bypass = await call(fixture, '/v1/models/gfs/latest', { cache: 'off' });
  expect(bypass.status).toBe(200);
  expect(bypass.headers.get('x-av-response-cache')).toBe('bypass');
  expect(cache.matches).toBe(0); expect(cache.puts).toBe(0);
  expect(cache.internal.size).toBe(0);
  for (const path of ['/healthz', '/v1/models/unknown/latest', '/v1/models/gfs/latest?invalid=true']) {
    const response = await call(fixture, path);
    expect(response.headers.get('cache-control')).toBe('no-store');
  }
  expect(cache.matches).toBe(0); expect(cache.puts).toBe(0);
});

it('stamps the catalog with the deployment that built it and never serves it to another deployment', async () => {
  const fixture = createV5Fixture();
  const first = await call(fixture, '/v1/catalog', { deploymentId: 'one' });
  expect(await first.json()).toMatchObject({ deploymentId: 'one' });
  vi.setSystemTime(NOW + 1000);
  const next = await call(fixture, '/v1/catalog', { deploymentId: 'two' });
  expect(next.headers.get('x-av-response-cache')).toBe('miss');
  expect(await next.json()).toMatchObject({ deploymentId: 'two' });
  expect(await (await call(fixture, '/v1/catalog')).json()).not.toHaveProperty('deploymentId');
});

it('revalidates discovery when a rollback returns to the same target with the same intent time', async () => {
  const f = createV5Fixture(), original = pointer(f);
  const head = { kind: 'rollback', buildId: original.latestBuildId, previousBuildId: '20261031T000000Z-00000000-0000-0000-0000-000000000002',
    cycle: f.manifest.cycle, intentAt: new Date(NOW).toISOString() };
  const paths = metadata.slice(0, 3);
  const prior = new Map<string, string>();
  let step = 0;
  for (const [epoch, seq] of [[1, 3], [1, 5], [2, 1], [undefined, 1]] as const) {
    writePointer(f, { ...original, epoch, activations: [{ ...head, seq }] });
    vi.setSystemTime(NOW + step++ * 16_000);
    for (const path of paths) {
      const response = await call(f, path);
      const etag = response.headers.get('etag')!;
      expect(etag).toBeTruthy();
      expect(etag).not.toBe(prior.get(path));
      prior.set(path, etag);
      const body = await response.json() as { pointer?: Record<string, unknown>; models?: Record<string, unknown>[] };
      const row = body.pointer ?? body.models![0]!;
      expect(row.rolledBackFrom).toEqual([head.previousBuildId]);
      expect(row.activation).toEqual(epoch ? [epoch, seq] : undefined);
      expect(row).not.toHaveProperty('activations');
    }
  }
});

it('exposes rolledBackFrom on /v1/catalog and /v1/models/:model/latest until a newer publish supersedes the rollback', async () => {
  const buildA = '20261030T000000Z-00000000-0000-0000-0000-000000000001';
  const buildB = '20261031T000000Z-00000000-0000-0000-0000-000000000002';
  const buildC = '20261101T000000Z-00000000-0000-0000-0000-000000000003';
  const buildD = '20261102T000000Z-00000000-0000-0000-0000-000000000004';
  const fixture = createV5Fixture({ buildId: buildA });
  const fxB = createV5Fixture({ buildId: buildB });
  const fxC = createV5Fixture({ buildId: buildC });
  const fxD = createV5Fixture({ buildId: buildD });
  for (const other of [fxB, fxC, fxD]) {
    for (const [key, bytes] of other.objects) if (key !== 'catalog/gfs/latest.json') fixture.objects.set(key, bytes);
  }
  const retained = [pointer(fixture).retained[0], pointer(fxB).retained[0], pointer(fxC).retained[0], pointer(fxD).retained[0]];
  const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

  // Rollback from C to B: both /v1/catalog and /v1/models/gfs/latest expose rolledBackFrom: [C].
  writePointer(fixture, {
    version: 1, model: 'gfs', latestBuildId: buildB, retained, epoch: 1, nextSeq: 4,
    activations: [
      { seq: 3, kind: 'rollback', buildId: buildB, cycle: fxB.manifest.cycle, intentAt: at(2000), previousBuildId: buildC },
      { seq: 2, kind: 'publish', buildId: buildC, cycle: fxC.manifest.cycle, intentAt: at(1000), previousBuildId: buildB },
      { seq: 1, kind: 'publish', buildId: buildB, cycle: fxB.manifest.cycle, intentAt: at(0) }
    ]
  });
  const catRollback = await (await call(fixture, '/v1/catalog')).json() as { models: Array<Record<string, unknown>> };
  expect(catRollback.models[0]).toMatchObject({ model: 'gfs', latestBuildId: buildB, rolledBackFrom: [buildC], activation: [1, 3] });
  const latestRollback = await (await call(fixture, '/v1/models/gfs/latest')).json() as { pointer: Record<string, unknown> };
  expect(latestRollback.pointer).toMatchObject({ latestBuildId: buildB, rolledBackFrom: [buildC], activation: [1, 3] });

  // Chained rollback from B to A (and a duplicate/self entry): lists [B, C], deduplicated and excluding latestBuildId.
  writePointer(fixture, {
    version: 1, model: 'gfs', latestBuildId: buildA, retained, epoch: 1, nextSeq: 7,
    activations: [
      { seq: 6, kind: 'rollback', buildId: buildA, cycle: fixture.manifest.cycle, intentAt: at(5000), previousBuildId: buildB },
      { seq: 5, kind: 'rollback', buildId: buildB, cycle: fxB.manifest.cycle, intentAt: at(4000), previousBuildId: buildA },
      { seq: 4, kind: 'rollback', buildId: buildA, cycle: fixture.manifest.cycle, intentAt: at(3000), previousBuildId: buildC },
      { seq: 3, kind: 'rollback', buildId: buildB, cycle: fxB.manifest.cycle, intentAt: at(2000), previousBuildId: buildC },
      { seq: 2, kind: 'publish', buildId: buildC, cycle: fxC.manifest.cycle, intentAt: at(1000), previousBuildId: buildB }
    ]
  });
  vi.setSystemTime(NOW + 15_000);
  const catChained = await (await call(fixture, '/v1/catalog')).json() as { models: Array<Record<string, unknown>> };
  expect(catChained.models[0]).toMatchObject({ model: 'gfs', latestBuildId: buildA, rolledBackFrom: [buildB, buildC], activation: [1, 6] });
  const latestChained = await (await call(fixture, '/v1/models/gfs/latest')).json() as { pointer: Record<string, unknown> };
  expect(latestChained.pointer).toMatchObject({ latestBuildId: buildA, rolledBackFrom: [buildB, buildC], activation: [1, 6] });

  // Multi-publish skip rollback (publish A -> publish B -> publish C -> rollback A): lists both [C, B] while excluding older Z.
  const buildZ = '20261029T000000Z-00000000-0000-0000-0000-000000000000';
  writePointer(fixture, {
    version: 1, model: 'gfs', latestBuildId: buildA, retained, epoch: 1, nextSeq: 6,
    activations: [
      { seq: 5, kind: 'rollback', buildId: buildA, cycle: fixture.manifest.cycle, intentAt: at(4500), previousBuildId: buildC },
      { seq: 4, kind: 'publish', buildId: buildC, cycle: fxC.manifest.cycle, intentAt: at(3500), previousBuildId: buildB },
      { seq: 3, kind: 'publish', buildId: buildB, cycle: fxB.manifest.cycle, intentAt: at(2500), previousBuildId: buildA },
      { seq: 2, kind: 'publish', buildId: buildA, cycle: fixture.manifest.cycle, intentAt: at(1500), previousBuildId: buildZ },
      { seq: 1, kind: 'publish', buildId: buildZ, cycle: fixture.manifest.cycle, intentAt: at(500) }
    ]
  });
  vi.setSystemTime(NOW + 31_000);
  const catMultiSkip = await (await call(fixture, '/v1/catalog')).json() as { models: Array<Record<string, unknown>> };
  expect(catMultiSkip.models[0]).toMatchObject({ model: 'gfs', latestBuildId: buildA, rolledBackFrom: [buildC, buildB] });

  // Newer publish D over A: rolledBackFrom is omitted on both endpoints.
  writePointer(fixture, {
    version: 1, model: 'gfs', latestBuildId: buildD, retained, epoch: 1, nextSeq: 8,
    activations: [
      { seq: 7, kind: 'publish', buildId: buildD, cycle: fxD.manifest.cycle, intentAt: at(6000), previousBuildId: buildA },
      { seq: 6, kind: 'rollback', buildId: buildA, cycle: fixture.manifest.cycle, intentAt: at(5000), previousBuildId: buildB }
    ]
  });
  vi.setSystemTime(NOW + 47_000);
  const catPublished = await (await call(fixture, '/v1/catalog')).json() as { models: Array<Record<string, unknown>> };
  expect(catPublished.models[0]).toMatchObject({ model: 'gfs', latestBuildId: buildD });
  expect(catPublished.models[0]).not.toHaveProperty('rolledBackFrom');
  expect(catPublished.models[0]).not.toHaveProperty('activation');
  const latestPublished = await (await call(fixture, '/v1/models/gfs/latest')).json() as { pointer: Record<string, unknown> };
  expect(latestPublished.pointer).toMatchObject({ latestBuildId: buildD });
  expect(latestPublished.pointer).not.toHaveProperty('rolledBackFrom');
  expect(latestPublished.pointer).not.toHaveProperty('activation');
});

/** Every configured model published in one bucket no request has read yet. */
function allModels(options?: Parameters<typeof createV5Fixture>[0]) {
  const fixture = createV5Fixture(), models = PRODUCTS.map(product => product.modelId);
  const products = Object.fromEntries(models.map(modelId => {
    const model = createV5Fixture({ ...options, product: { ...fixture.product, modelId } });
    for (const [key, value] of model.objects) fixture.objects.set(key, value);
    return [modelId, model.product];
  }));
  return { fixture, models, app: createApp({ products }) };
}
const pointerReads = (fixture: Fixture, model: string) => fixture.get.mock.calls.filter(([key]) => key === `catalog/${model}/latest.json`).length;

it('keeps all configured live-sized manifests in memory across catalog requests without storage or Cache API reads', async () => {
  const { fixture, models, app } = allModels({ frameHours: Array.from({ length: 120 }, (_, i) => i + 1), sampleGroupFrames: 1 });
  const first = await call(fixture, '/v1/catalog', { app });
  expect(first.status).toBe(200);
  expect((await first.json() as { models: { available: boolean }[] }).models.map(row => row.available)).toEqual(models.map(() => true));

  const readsAfterFirst = fixture.get.mock.calls.length;
  const matchSpy = vi.spyOn(cache, 'match');
  vi.setSystemTime(NOW + 1000);
  const second = await call(fixture, '/v1/catalog', { app });
  expect(second.status).toBe(200);
  expect(second.headers.get('x-av-response-cache')).toBe('hit');
  expect(fixture.get.mock.calls.slice(readsAfterFirst)).toEqual([]);
  expect(matchSpy.mock.calls.map(([request]) => new URL(request.url).pathname).filter(pathname => pathname.startsWith('/__av-storage/'))).toEqual([]);
});

it('answers a burst of catalogs on a new isolate from one read of each pointer and manifest', async () => {
  const { fixture, models, app } = allModels();
  const burst = await Promise.all(Array.from({ length: 60 }, () => call(fixture, '/v1/catalog', { app })));
  expect(burst.map(response => response.status)).toEqual(Array(60).fill(200));
  expect((await burst[59]!.json() as { models: { available: boolean }[] }).models.map(row => row.available)).toEqual(models.map(() => true));
  expect(fixture.get).toHaveBeenCalledTimes(models.length * 2);
});

it('keeps catalog and latest reads apart from requests waiting on a membership refresh', async () => {
  const { fixture, app } = allModels(), gone = '/v1/models/gfs/runs/20261031T000000Z-00000000-0000-0000-0000-000000000009';
  expect((await call(fixture, '/v1/catalog', { app })).status).toBe(200);
  vi.setSystemTime(NOW + 14_500);
  expect((await call(fixture, gone, { app })).status).toBe(404);
  const reads = pointerReads(fixture, 'gfs');
  // Every pointer but the refreshed one has expired, and its next refresh waits another 500 ms.
  vi.setSystemTime(NOW + 15_000);
  const waiting = Array.from({ length: 1100 }, () => call(fixture, gone, { app }));
  await new Promise(resolve => setTimeout(resolve, 100));
  expect(pointerReads(fixture, 'gfs')).toBe(reads);
  const [catalog, latest] = await Promise.all([call(fixture, '/v1/catalog', { app }), call(fixture, '/v1/models/icon-eu/latest', { app })]);
  expect([catalog.status, latest.status]).toEqual([200, 200]);
  expect(pointerReads(fixture, 'gfs')).toBe(reads);
  const statuses = (await Promise.all(waiting)).map(response => response.status);
  expect(statuses.filter(status => status === 404)).toHaveLength(1024);
  expect(pointerReads(fixture, 'gfs')).toBe(reads + 1);
});
