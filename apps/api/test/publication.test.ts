import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/index';
import { admit, manifest, readProvenanceFrame } from '../src/publication';
import { bodyOf, encodeJson as encode, fetchApi, gate, limiter, narrowBounds, sha256Hex as hash, storeManifest, workerEnv } from '../../../tests/api-env';
import { NOW, attachNativeProfiles, createV5Fixture } from './v5-fixture';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

type Fixture = ReturnType<typeof createV5Fixture>;
const retained = ({ buildId, model, cycle, expiresAt }: Fixture['manifest']) => ({ buildId, manifestKey: `builds/${model}/${buildId}/manifest.json`, cycle, expiresAt });
const build = (ordinal: number) => createV5Fixture({ buildId: `20261101T000000Z-00000000-0000-0000-0000-${String(ordinal).padStart(12, '0')}` });
/** Loads `publication`'s manifest from `fixture`'s bucket against `product`. */
const load = (fixture: Fixture, publication = fixture, entry = retained(publication.manifest), product = fixture.product, signal?: AbortSignal) =>
  manifest(fixture.bucket, publication.manifest.model, publication.buildId, entry, undefined, product, signal);

describe('validated publication reuse', () => {
  it('drops a cancelled queued manifest read before it can reach R2', async () => {
    const fixture = createV5Fixture();
    const publications = Array.from({ length: 5 }, (_, index) => build(index + 2)), held = gate();
    for (const publication of publications) for (const [key, value] of publication.objects) fixture.objects.set(key, value);
    const get = fixture.get.getMockImplementation()!;
    fixture.get.mockImplementation(async (key, options) => {
      if (fixture.get.mock.calls.length === 4) held.open();
      await held.released; return get(key, options);
    });
    const active = publications.slice(0, 4).map(publication => load(fixture, publication));
    const abort = new AbortController();
    const queued = expect(load(fixture, publications[4], undefined, undefined, abort.signal)).rejects.toThrow('Request disconnected');
    try {
      await held.opened;
      expect(fixture.get).toHaveBeenCalledTimes(4);
      abort.abort(new Error('Request disconnected'));
      await queued;
    } finally { held.release(); await Promise.all(active); }
    expect(fixture.get).toHaveBeenCalledTimes(4);
    await load(fixture, publications[4]);
    expect(fixture.get).toHaveBeenCalledTimes(5);
  });

  it('rejects a build that expires during product validation', async () => {
    const fixture = createV5Fixture(), entry = retained(fixture.manifest);
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce((algorithm, data) => {
      vi.setSystemTime(Date.parse(entry.expiresAt));
      return digest(algorithm, data);
    });
    await expect(load(fixture, fixture, entry)).rejects.toMatchObject({ code: 'not-retained' });
  });

  it('shares cold static validation and reuses it while rechecking retained-entry binding', async () => {
    const fixture = createV5Fixture(), entry = await admit(fixture.bucket, fixture.manifest.model, fixture.buildId);
    const digest = vi.spyOn(crypto.subtle, 'digest');
    const [first, second] = await Promise.all([load(fixture, fixture, entry), load(fixture, fixture, entry)]);
    expect(first).toBe(second);
    expect(digest).toHaveBeenCalledTimes(fixture.manifest.surfaces.length);
    const reads = fixture.get.mock.calls.length;
    digest.mockClear();
    expect(await load(fixture, fixture, entry)).toBe(first);
    expect(digest).not.toHaveBeenCalled();
    expect(fixture.get).toHaveBeenCalledTimes(reads);
    await expect(load(fixture, fixture, { ...entry, cycle: '2026-10-31T00:00:00Z' })).rejects.toThrow('retained entry');
    await load(fixture, fixture, entry);
    expect(digest).toHaveBeenCalledTimes(fixture.manifest.surfaces.length);
  });

  it('retries failed validation for a new product identity against a warm manifest', async () => {
    const fixture = createV5Fixture();
    await load(fixture);
    const product = { ...fixture.product }, digest = vi.spyOn(crypto.subtle, 'digest').mockRejectedValueOnce(new Error('digest unavailable'));
    await expect(load(fixture, fixture, undefined, product)).rejects.toThrow('digest unavailable');
    digest.mockClear();
    await load(fixture, fixture, undefined, product);
    expect(digest).toHaveBeenCalledTimes(fixture.manifest.surfaces.length);
  });

  it('validates again after manifest eviction', async () => {
    const fixture = createV5Fixture(), entry = retained(fixture.manifest);
    await load(fixture);
    for (let i = 0; i < 65; i++) {
      const other = build(i + 2);
      for (const [key, value] of other.objects) fixture.objects.set(key, value);
      await load(fixture, other);
    }
    const digest = vi.spyOn(crypto.subtle, 'digest');
    await load(fixture);
    expect(digest).toHaveBeenCalledTimes(fixture.manifest.surfaces.length);
    expect(fixture.get.mock.calls.filter(([key]) => key === entry.manifestKey)).toHaveLength(2);
  });

  it('reuses warm tile admission, keeps retained builds through prose edits and rejects a newly incompatible product', async () => {
    const fixture = createV5Fixture();
    const cache = { match: vi.fn(async (_request: Request) => new Response(Uint8Array.of(1, 2, 3), { headers: { 'content-type': 'image/webp', 'content-length': '3' } })) };
    const responseMatches = () => cache.match.mock.calls.filter(([request]) => new URL(request.url).pathname.startsWith('/tiles/')).length;
    vi.stubGlobal('caches', { default: cache });
    const path = `/tiles/${fixture.manifest.model}/${fixture.buildId}/usable-lift-agl/h001/1/0/0.webp`;
    const first = await fixture.request(path);
    expect(first.status).toBe(200);
    await first.arrayBuffer();
    const digest = vi.spyOn(crypto.subtle, 'digest');
    const warm = await fixture.request(path);
    expect(warm.status).toBe(200);
    expect(warm.headers.get('x-av-r2-reads')).toBe('0');
    expect(warm.headers.get('cache-control')).toBe('public, max-age=86400, immutable');
    expect(warm.headers.get('cloudflare-cdn-cache-control')).toBe('public, max-age=86400, must-revalidate');
    await warm.arrayBuffer();
    expect(digest).not.toHaveBeenCalled();
    const matches = responseMatches();
    expect(matches).toBe(0);
    const reworded = createApp({ products: { [fixture.manifest.model]: { ...fixture.product, attribution: 'Changed deployment attribution', coverageDescription: 'Reworded coverage' } } });
    const kept = await fetchApi(reworded, path, workerEnv(fixture.bucket), { ip: null });
    expect(kept.status).toBe(200);
    await kept.arrayBuffer();
    const changed = createApp({ products: { [fixture.manifest.model]: narrowBounds(fixture.product) } });
    const rejected = await fetchApi(changed, path, workerEnv(fixture.bucket), { ip: null });
    expect(rejected.status).toBe(503);
    expect(rejected.headers.get('cache-control')).toBe('no-store');
    expect(responseMatches()).toBe(matches);
    await rejected.arrayBuffer();
    vi.setSystemTime(Date.parse(fixture.manifest.expiresAt));
    const expired = await fixture.request(path);
    expect(expired.status).toBe(404);
    expect(expired.headers.get('cache-control')).toBe('no-store');
    expect(responseMatches()).toBe(matches);
    await expired.arrayBuffer();
  });

  it.each([new Error('R2 backend timeout'), new TypeError('R2 transport failure')])('returns a retryable status for a storage $name', async error => {
    const fixture = createV5Fixture();
    fixture.get.mockRejectedValueOnce(error);
    const outage = await fixture.request(`/v1/models/${fixture.manifest.model}/latest`);
    expect(outage.status).toBe(503);
    expect(await outage.json()).toMatchObject({ title: 'publication-unavailable', status: 503 });
  });

  it('returns a retryable status for an incomplete R2 provenance body', async () => {
    const fixture = createV5Fixture(), get = fixture.get.getMockImplementation()!;
    fixture.get.mockImplementation(async (key, options) => {
      if (!key.endsWith('/provenance.json')) return get(key, options);
      return { size: fixture.objects.get(key)!.byteLength, body: bodyOf(Uint8Array.of(123)) };
    });
    const result = await fixture.request(`/v1/models/${fixture.manifest.model}/runs/${fixture.buildId}/provenance`);
    expect(result.status).toBe(503);
    expect(await result.json()).toMatchObject({ title: 'publication-unavailable', status: 503 });
  });
});

const edgePolicy = 'cloudflare-cdn-cache-control';
const tilePath = (fixture: ReturnType<typeof createV5Fixture>) =>
  `/tiles/${fixture.manifest.model}/${fixture.buildId}/usable-lift-agl/h001/1/0/0.webp`;

/** `fixture` whose requests share one sample limiter spy and settle their background work. */
function client(fixture = createV5Fixture()) {
  const env = workerEnv(fixture.bucket, { SAMPLE_RATE_LIMITER: limiter() });
  const request = (path: string, init?: RequestInit) => fetchApi(fixture.app, path, env, { init });
  return { ...fixture, limiter: env.SAMPLE_RATE_LIMITER as ReturnType<typeof limiter>, request };
}

describe('front-of-Worker tile caching', () => {
  it('returns expiry-bounded tile policies for GET, HEAD and conditional responses', async () => {
    const fixture = client(), path = tilePath(fixture);
    const first = await fixture.request(path);
    expect(first.status).toBe(200);
    expect(first.headers.get(edgePolicy)).toBe('public, max-age=86400, must-revalidate');
    expect(first.headers.get('cache-control')).toBe('public, max-age=86400, immutable');
    expect(first.headers.get('access-control-expose-headers')?.split(', ')).toEqual(expect.arrayContaining(['Cf-Cache-Status', 'Age']));
    await first.arrayBuffer();

    vi.setSystemTime(Date.parse(fixture.manifest.expiresAt) - 1500);
    for (const init of [{ method: 'HEAD' }, { headers: { 'if-none-match': first.headers.get('etag')! } }]) {
      const result = await fixture.request(path, init);
      expect(result.status).toBe(init.method === 'HEAD' ? 200 : 304);
      expect(result.headers.get(edgePolicy)).toBe('public, max-age=1, must-revalidate');
      expect(await result.text()).toBe('');
    }
    vi.setSystemTime(Date.parse(fixture.manifest.expiresAt));
    const expired = await fixture.request(path, { headers: { 'if-none-match': first.headers.get('etag')! } });
    expect(expired.status).toBe(404);
    expect(expired.headers.get(edgePolicy)).toBe('no-store');
    await expired.arrayBuffer();
  });

  it('never reads or writes tile responses through the in-handler Cache API', async () => {
    const cache = {
      match: vi.fn(async (request: Request) => new URL(request.url).pathname.startsWith('/tiles/')
        ? new Response('stale tile') : undefined),
      put: vi.fn(async (_request: Request, response: Response) => { await response.arrayBuffer(); })
    };
    vi.stubGlobal('caches', { default: cache });
    const fixture = client(), path = tilePath(fixture);
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await fixture.request(path);
      expect(result.status).toBe(200);
      expect(result.headers.get('x-av-response-cache')).toBe('not-applicable');
      const bytes = new Uint8Array(await result.arrayBuffer());
      expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe('RIFF');
    }
    const tileCalls = [...cache.match.mock.calls, ...cache.put.mock.calls]
      .filter(([request]) => new URL(request.url).pathname.startsWith('/tiles/'));
    expect(tileCalls).toEqual([]);
    expect(cache.put).toHaveBeenCalled();
  });

  it('refuses to populate the front cache when a tile expires during a storage read', async () => {
    const fixture = client(), get = fixture.get.getMockImplementation()!;
    fixture.get.mockImplementation(async (key, options) => {
      const result = await get(key, options);
      if (key.endsWith('/tiles.bin')) vi.setSystemTime(Date.parse(fixture.manifest.expiresAt));
      return result;
    });
    const result = await fixture.request(tilePath(fixture));
    expect(result.status).toBe(404);
    expect(result.headers.get(edgePolicy)).toBe('no-store');
    expect(result.headers.get('cache-control')).toBe('no-store');
    await result.arrayBuffer();
  });

  it('keeps discovery, point data and other successful responses outside the front cache', async () => {
    const fixture = client(attachNativeProfiles(createV5Fixture({ framePrefix: 'f' })));
    const prefix = `/v1/models/${fixture.manifest.model}/runs/${fixture.buildId}`;
    for (const path of ['/healthz', '/docs', '/openapi.json', '/v1/catalog',
      `/v1/models/${fixture.manifest.model}/latest?expand=manifest`, `/v1/models/${fixture.manifest.model}/runs`,
      prefix, `${prefix}/provenance`, `${prefix}/layers/usable-lift-agl/f001/tilejson.json`,
      `${prefix}/sample?lat=9&lon=-180&layers=precip-rate`,
      `${prefix}/samples?points=9,-180&layers=precip-rate`, `${prefix}/profile?lat=9&lon=-180`]) {
      const result = await fixture.request(path);
      expect(result.status, path).toBe(200);
      expect(result.headers.get(edgePolicy), path).toBe('no-store');
      await result.arrayBuffer();
    }
    expect(fixture.limiter.limit).toHaveBeenCalledTimes(3);
  });

  it('keeps repeated point requests subject to rate limits', async () => {
    const fixture = client(), path = `/v1/models/${fixture.manifest.model}/runs/${fixture.buildId}/sample?lat=9&lon=-180&layers=precip-rate`;
    const first = await fixture.request(path);
    expect(first.status).toBe(200);
    expect(first.headers.get(edgePolicy)).toBe('no-store');
    await first.arrayBuffer();
    const reads = fixture.get.mock.calls.length;
    fixture.limiter.limit.mockResolvedValue({ success: false });
    const rejected = await fixture.request(path);
    expect(rejected.status).toBe(429);
    expect(rejected.headers.get(edgePolicy)).toBe('no-store');
    expect(fixture.limiter.limit).toHaveBeenCalledTimes(2);
    expect(fixture.get).toHaveBeenCalledTimes(reads);
    await rejected.arrayBuffer();
  });

  it('keeps early rejections, tile failures and preflight outside the front cache', async () => {
    const fixture = client(createV5Fixture({ coveredTile: true })), path = tilePath(fixture);
    for (const [url, init, status] of [
      [path, { method: 'POST' }, 405], [path, { method: 'OPTIONS' }, 204],
      [path.replace('/1/0/0.webp', '/0/0/0.webp'), undefined, 503],
      [path.replace('/h001/', '/h999/'), undefined, 404],
      [path + '?unknown=1', undefined, 400], [path.replace('/tiles/', '/%74iles/'), undefined, 400],
      ['/docs?unknown=1', undefined, 400], ['/openapi.json?unknown=1', undefined, 400],
      ['/unknown', undefined, 404], [path + '?' + 'x'.repeat(16 * 1024), undefined, 400]
    ] satisfies [string, RequestInit | undefined, number][]) {
      const result = await fixture.request(url, init);
      expect(result.status, url).toBe(status);
      expect(result.headers.get(edgePolicy), url).toBe('no-store');
      await result.arrayBuffer();
    }
  });
});

function provenanceFixture(count = 2, padding = 0) {
  const f = createV5Fixture({ framePrefix: 'f', frameHours: Array.from({ length: count }, (_, index) => index + 1) });
  const m = f.manifest, prefix = `builds/${m.model}/${m.buildId}`;
  const frames = m.frames.map((frame, index) => {
    const value = { version: 1, model: m.model, buildId: m.buildId, cycle: m.cycle, frame, hour: index + 1,
      intervals: { profileTime: frame.validTime, fluxWindow: { start: frame.intervalStart, end: frame.intervalEnd },
        precipitationWindow: { start: frame.intervalStart, end: frame.intervalEnd } }, receipt: { source: 'x'.repeat(padding) } };
    const bytes = encode(value), key = `${prefix}/provenance/${frame.id}.json`;
    f.objects.set(key, bytes);
    return { frame: frame.id, hour: index + 1, key, bytes: bytes.length, sha256: hash(bytes) };
  });
  const index = { version: 2, model: m.model, buildId: m.buildId, cycle: m.cycle, frames };
  const commit = () => {
    const bytes = encode(index); f.objects.set(m.source.provenanceKey, bytes); m.source.provenanceSha256 = hash(bytes);
    storeManifest(f);
  };
  commit();
  const request = (query = '') => f.request(`/v1/models/${m.model}/runs/${m.buildId}/provenance${query}`);
  return { ...f, index, commit, request };
}

it('serves a verified run index and exact selected frame receipt through the route', async () => {
  const f = provenanceFixture(), response = await f.request();
  expect(response.status).toBe(200); expect(await response.json()).toEqual(f.index);
  const frame = await f.request('?frame=f002');
  expect(frame.status).toBe(200); expect(frame.headers.get('etag')).toBe(`"${f.index.frames[1]!.sha256}"`);
  const value = await frame.json() as { frame: { id: string }; hour: number };
  expect(value.frame.id).toBe('f002'); expect(value.hour).toBe(2);
});

it('rejects unknown frames without loading provenance', async () => {
  const f = provenanceFixture(), unknown = await f.request('?frame=f003');
  expect(unknown.status).toBe(404); await unknown.arrayBuffer();
  expect(f.get.mock.calls.some(([key]) => key.includes('/provenance'))).toBe(false);
});

it('rejects missing, short, corrupt and scientifically mismatched frame files', async () => {
  for (const kind of ['missing', 'short', 'hash', 'identity'] as const) {
    const f = provenanceFixture(), reference = f.index.frames[0]!, bytes = f.objects.get(reference.key)!;
    if (kind === 'missing') f.objects.delete(reference.key);
    if (kind === 'short') f.objects.set(reference.key, bytes.subarray(0, bytes.length - 1));
    if (kind === 'hash') f.objects.set(reference.key, new Uint8Array(bytes.length));
    if (kind === 'identity') {
      const value = JSON.parse(new TextDecoder().decode(bytes)); value.intervals.fluxWindow.start = value.intervals.fluxWindow.end;
      const changed = encode(value); f.objects.set(reference.key, changed); reference.bytes = changed.length; reference.sha256 = hash(changed); f.commit();
    }
    const result = await f.request('?frame=f001');
    expect(result.status, kind).toBe(503); expect(result.headers.get('cache-control')).toBe('no-store'); await result.arrayBuffer();
  }
});

it('shares an index read and admits eight small frame files using their actual byte reservations', async () => {
  const f = provenanceFixture(8, 200_000), ctx = { waitUntil() {} };
  const receipts = await Promise.all(f.manifest.frames.map(frame => readProvenanceFrame(f.bucket, f.manifest, frame.id, ctx)));
  expect(receipts).toHaveLength(8);
  expect(f.get.mock.calls.filter(([key]) => key === f.manifest.source.provenanceKey)).toHaveLength(1);
  expect(f.get.mock.calls.filter(([key]) => key.includes('/provenance/'))).toHaveLength(8);
});

it('cancels an individual waiter without interrupting its shared index and frame survivor', async () => {
  const f = provenanceFixture(), original = f.get.getMockImplementation()!;
  const held = gate();
  f.get.mockImplementation(async (key, options) => { if (key === f.manifest.source.provenanceKey) await held.released; return original(key, options); });
  const stopped = new AbortController(), ctx = { waitUntil() {} };
  const first = readProvenanceFrame(f.bucket, f.manifest, 'f001', ctx, stopped.signal);
  const rejected = expect(first).rejects.toThrow('cancelled');
  const second = readProvenanceFrame(f.bucket, f.manifest, 'f001', ctx);
  stopped.abort(new Error('cancelled')); await rejected; held.release();
  expect((await second).sha256).toBe(f.index.frames[0]!.sha256);
  expect(f.get.mock.calls.filter(([key]) => key === f.manifest.source.provenanceKey)).toHaveLength(1);
  expect(f.get.mock.calls.filter(([key]) => key.includes('/provenance/'))).toHaveLength(1);
});
