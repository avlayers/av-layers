import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PRODUCT, PRODUCTS } from '@av/contracts/models';
import { createWholeDomainDescriptors, estimateProfileResponseBytes, layerSurface, MAX_POINT_RESPONSE_BYTES, type ManifestV5, type ProfileResponse } from '@av/contracts';
import { ApiClient, type PinnedBuild } from '@av/client';
import { fixtureBuild, fixtureManifestV5, rasterFreeManifest } from '~tests/forecast-fixture.js';
import { apiHealth, availableModels, ServingSlow, verifyApiDeployment, verifyMcpDeployment, verifyPublishedForecast, probeApi, probeWeatherScalars, readResponseBytes, validateHealthContract, verifyWorkerReadiness } from './smoke-api';
import { UNREADABLE_MAP_DATA } from '../apps/api/src/problem.js';

afterEach(() => { vi.useRealTimers(); });

const deploymentId = `${'a'.repeat(40)}-12345-2`;

function inlineProvenance(manifest: ManifestV5, input?: RequestInfo | URL): Response {
  const frameId = input ? new URL(String(input)).searchParams.get('frame') : null;
  if (frameId) {
    const frame = manifest.frames.find(item => item.id === frameId) ?? manifest.frames[0]!;
    const hour = Math.max(1, Math.round((Date.parse(frame.validTime) - Date.parse(manifest.cycle)) / 3_600_000));
    const window = { start: frame.intervalStart, end: frame.intervalEnd };
    return Response.json({
      version: 1, model: manifest.model, buildId: manifest.buildId, cycle: manifest.cycle,
      frame, hour,
      intervals: { profileTime: frame.validTime, fluxWindow: window, ...(manifest.layers.includes('precip-rate') ? { precipitationWindow: window } : {}) },
      receipt: {}
    });
  }
  return Response.json({
    version: 2, model: manifest.model, buildId: manifest.buildId, cycle: manifest.cycle,
    frames: manifest.frames.map(frame => ({
      frame: frame.id, hour: Math.max(1, Math.round((Date.parse(frame.validTime) - Date.parse(manifest.cycle)) / 3_600_000)),
      key: `builds/${manifest.model}/${manifest.buildId}/provenance/${frame.id}.json`, bytes: 4096, sha256: 'a'.repeat(64)
    }))
  });
}

const webp = (body = 'RIFF1234WEBP0000000000000000', headers: Record<string, string> = {}) =>
  new Response(body, { headers: { 'content-type': 'image/webp', 'access-control-allow-origin': '*', 'cache-control': 'public,max-age=60', ...headers } });
/** A fake API serving `manifest`: health, catalog, retained runs and provenance, with `tile(path)` answering the rest. */
const servedApi = (manifest: ManifestV5, tile: (path: string) => Response = () => webp(), marker: { deploymentId?: string } = {}) => vi.fn<typeof fetch>(async input => {
  const path = new URL(String(input)).pathname;
  if (path === '/healthz') return Response.json({ ok: true, ...marker });
  if (path === '/v1/catalog') return Response.json({ models: [{ model: manifest.model, available: true }], ...marker });
  if (path.endsWith('/runs')) return Response.json({ retained: [{ buildId: manifest.buildId }] });
  if (path.endsWith('/provenance')) return inlineProvenance(manifest, input);
  return tile(path);
});
/** Pins `manifest` as the latest build every `ApiClient` returns. */
function latestBuild(manifest: ManifestV5) {
  const build: PinnedBuild = { manifest, expiresAtMs: Date.parse(manifest.expiresAt), templates: {} as PinnedBuild['templates'] };
  vi.spyOn(ApiClient.prototype, 'latest').mockResolvedValue(build);
  return build;
}

describe('Worker deployment identity smoke check', () => {
  it('requires the exact current deployment when CI supplies a marker', () => {
    expect(() => validateHealthContract({ ok: true, deploymentId }, deploymentId)).not.toThrow();
    for (const actual of [undefined, `${'b'.repeat(40)}-12345-2`, `${'a'.repeat(40)}-12344-2`, `${'a'.repeat(40)}-12345-1`]) {
      expect(() => validateHealthContract({ ok: true, deploymentId: actual }, deploymentId)).toThrow(/expected Worker deployment marker/);
    }
    expect(() => validateHealthContract({ ok: true, deploymentId: '' }, '')).toThrow(/expected Worker deployment marker/);
  });

  it('allows unmarked local development while still requiring healthy responses', () => {
    expect(() => validateHealthContract({ ok: true })).not.toThrow();
    expect(() => validateHealthContract({ ok: false })).toThrow(/ok:true/);
  });
});


describe('Worker readiness after deployment', () => {
  const url = 'https://api.example/healthz';

  it.each([404, 503])('retries HTTP %s while the deployment propagates', async status => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response('not ready', { status }))
      .mockResolvedValueOnce(Response.json({ ok: true, deploymentId }));
    await expect(verifyWorkerReadiness({ url, expectedDeploymentId: deploymentId, fetchImpl, retries: 1, delayMs: 0 })).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl).toHaveBeenCalledWith(url, expect.objectContaining({ headers: { accept: 'application/json' } }));
  });

  it.each([undefined, `${'a'.repeat(40)}-12344-2`])('waits for the exact deployment after marker %s', async actual => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(Response.json({ ok: true, deploymentId: actual }))
      .mockResolvedValueOnce(Response.json({ ok: true, deploymentId }));
    await expect(verifyWorkerReadiness({ url, expectedDeploymentId: deploymentId, fetchImpl, retries: 1, delayMs: 0 })).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('waits through a rollout that keeps serving the previous version for 25 seconds', async () => {
    vi.useFakeTimers();
    const startedAt = Date.now();
    const fetchImpl = vi.fn(async () => Response.json({
      ok: true, deploymentId: Date.now() - startedAt >= 25_000 ? deploymentId : 'previous'
    }));
    const ready = expect(verifyWorkerReadiness({ url, expectedDeploymentId: deploymentId, fetchImpl })).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(25_000);
    await ready;
    expect(fetchImpl).toHaveBeenCalledTimes(6);
  });

  it('fails after the default bounded retries if the URL keeps serving a different deployment', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ ok: true, deploymentId: `${'b'.repeat(40)}-12345-2` }));
    await expect(verifyWorkerReadiness({ url, expectedDeploymentId: deploymentId, fetchImpl, delayMs: 0 })).rejects.toThrow(/Worker readiness verification failed:.*expected Worker deployment marker/);
    expect(fetchImpl).toHaveBeenCalledTimes(13);
  });

  it('reports the final HTTP failure when readiness never succeeds', async () => {
    const fetchImpl = vi.fn(async () => new Response('not ready', { status: 404 }));
    await expect(verifyWorkerReadiness({ url, expectedDeploymentId: deploymentId, fetchImpl, retries: 1, delayMs: 0 })).rejects.toThrow(/Worker readiness verification failed: status 404/);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('retries connection failures and reports them after exhaustion', async () => {
    const fetchImpl = vi.fn()
      .mockRejectedValueOnce(new TypeError('connection reset'))
      .mockResolvedValueOnce(Response.json({ ok: true, deploymentId }));
    await expect(verifyWorkerReadiness({ url, expectedDeploymentId: deploymentId, fetchImpl, retries: 1, delayMs: 0 })).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const failing = vi.fn().mockRejectedValue(new TypeError('connection reset'));
    await expect(verifyWorkerReadiness({ url, expectedDeploymentId: deploymentId, fetchImpl: failing, retries: 1, delayMs: 0 })).rejects.toThrow(/Worker readiness verification failed: connection reset/);
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it.each(['headers', 'body'])('aborts stalled %s and retries with a fresh deadline', async stage => {
    let stalledSignal: AbortSignal;
    const fetchImpl = vi.fn<typeof fetch>().mockImplementationOnce(async (_url, init) => {
      stalledSignal = init!.signal!;
      if (stage === 'headers') {
        return new Promise<Response>((_resolve, reject) => {
          stalledSignal.addEventListener('abort', () => reject(stalledSignal.reason), { once: true });
        });
      }
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"ok":'));
          stalledSignal.addEventListener('abort', () => controller.error(stalledSignal.reason), { once: true });
        }
      }));
    }).mockImplementationOnce(async (_url, init) => {
      expect(stalledSignal.aborted).toBe(true);
      expect(init!.signal).not.toBe(stalledSignal);
      expect(init!.signal!.aborted).toBe(false);
      return Response.json({ ok: true, deploymentId });
    });
    await expect(verifyWorkerReadiness({ url, expectedDeploymentId: deploymentId, fetchImpl, retries: 1, delayMs: 0, timeoutMs: 20 })).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});


it('bounds the complete publication check even when nested readiness retries keep failing', async () => {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(milliseconds => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error('Probe deadline reached')), milliseconds);
    return controller.signal;
  });
  const manifest = fixtureManifestV5({ layers: ['usable-lift-msl'] });
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response('offline', { status: 503 }));
  const result = expect(verifyPublishedForecast({ baseUrl: 'https://api.example', manifest, fetchImpl })).rejects.toThrow('Published forecast verification timed out; last try: Error: Worker readiness verification failed: status 503');
  await vi.advanceTimersByTimeAsync(60_000);
  await result;
  const calls = fetchImpl.mock.calls.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetchImpl).toHaveBeenCalledTimes(calls);
});

const refused = () => new TypeError('fetch failed', { cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) });
const problem = (status: number, title: string) => Response.json({ type: 'about:blank', title, status }, { status, headers: { 'content-type': 'application/problem+json' } });
it.each([
  ['a connection that never opens', true, () => { throw refused(); }],
  ['a catalog behind a lost route', true, (path: string) => { if (path === '/healthz') return Response.json({ ok: true }); throw refused(); }],
  ['the rate limit', true, (path: string) => path === '/healthz' ? Response.json({ ok: true }) : problem(429, 'rate-limit-exceeded')],
  ['a bad certificate', false, () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('certificate has expired'), { code: 'CERT_HAS_EXPIRED' }) }); }],
  ['a /healthz 404', false, (path: string) => new Response('missing', { status: path === '/healthz' ? 404 : 200 })],
  ['a 429 sample-limit', false, (path: string) => path === '/healthz' ? Response.json({ ok: true }) : problem(429, 'sample-limit')],
  ['a 503 publication-invalid', false, (path: string) => path === '/healthz' ? Response.json({ ok: true }) : problem(503, 'publication-invalid')]
] as const)('reports a serving check that ran out of time on %s as slow: %s', async (_name, slow, answer) => {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(milliseconds => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), milliseconds);
    return controller.signal;
  });
  const manifest = fixtureManifestV5({ layers: ['usable-lift-msl'] });
  const fetchImpl = vi.fn<typeof fetch>(async input => answer(new URL(String(input)).pathname));
  const result = expect(verifyPublishedForecast({ baseUrl: 'https://api.example', manifest, fetchImpl }))
    .rejects.toSatisfy(error => error instanceof ServingSlow === slow && /^Error: Published forecast verification timed out; last try: (?!.*aborted due to timeout)\S/.test(String(error)));
  await vi.advanceTimersByTimeAsync(60_000);
  await result;
  expect(fetchImpl.mock.calls.length).toBeGreaterThan(2);
});

it('names the try before the one the deadline cut short', async () => {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(milliseconds => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), milliseconds);
    return controller.signal;
  });
  const started = Date.now();
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    if (new URL(String(input)).pathname === '/healthz') return Response.json({ ok: true });
    // Tries fail at once until the last few seconds, when one hangs until the 60 s deadline cuts it.
    if (Date.now() - started < 56_000) throw refused();
    return new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)));
  });
  const result = expect(verifyPublishedForecast({ baseUrl: 'https://api.example', manifest: fixtureManifestV5({ layers: ['usable-lift-msl'] }), fetchImpl }))
    .rejects.toSatisfy(error => error instanceof ServingSlow && /last try: \S*Error: fetch failed$/.test(String(error)));
  await vi.advanceTimersByTimeAsync(60_000);
  await result;
});

it('rejects an oversized probe body', async () => {
  await expect(readResponseBytes(new Response(new Uint8Array(17)), 16)).rejects.toThrow('oversized');
});

it('uses one pinned build for the shared sample/tile probe and propagates serving failures', async () => {
  const manifest = fixtureManifestV5({ layers: ['usable-lift-msl'] });
  const build: PinnedBuild = { manifest, expiresAtMs: Date.parse(manifest.expiresAt), templates: Object.fromEntries(manifest.layers.map(layer => [layer, 'unused'])) as PinnedBuild['templates'] };
  const latest = vi.spyOn(ApiClient.prototype, 'latest').mockResolvedValue(build);
  const sampleLayer = () => ({ value: 1, surfaceId: manifest.surfaces[0]!.id, status: 'valid' as const, support: 0, interpolated: false });
  const sample = vi.spyOn(ApiClient.prototype, 'sample').mockResolvedValue({ version: 5, model: manifest.model, buildId: manifest.buildId, lat: 32.9, lon: -117.25, method: manifest.method, source: manifest.source, surfaces: [], expiresAt: manifest.expiresAt,
    frames: [{ ...manifest.frames[0]!, layers: Object.fromEntries(manifest.layers.map(layer => [layer, sampleLayer()])) }] });
  let corruptTile = false;
  const fetchImpl = servedApi(manifest, path => {
    expect(path).toBe(`/tiles/${manifest.model}/${manifest.buildId}/${manifest.layers[0]}/${manifest.frames[0].id}/0/0/0.webp`);
    return webp(corruptTile ? 'corrupt' : undefined);
  }, { deploymentId });
  const options = { baseUrl: 'https://api.example', model: manifest.model, expectedDeploymentId: deploymentId, fetchImpl };
  expect(await probeApi(options)).toBe(manifest);
  await expect(probeApi({ ...options, expectedBuild: { ...manifest, buildId: 'newer-build' } })).rejects.toThrow('Latest API build');
  await expect(probeApi({ ...options, expectedBuild: { ...manifest, frames: manifest.frames.slice(1) } })).rejects.toThrow('frame or layer');
  await expect(probeApi({ ...options, expectedBuild: { ...manifest, layers: ['usable-lift-agl'] } })).rejects.toThrow('frame or layer');
  latest.mockResolvedValueOnce({ ...build, manifest: { ...manifest, buildId: 'previous-build' } });
  await expect(verifyPublishedForecast({ ...options, manifest, retries: 1, delayMs: 0 })).resolves.toBeUndefined();
  const cancelled = AbortSignal.abort(new Error('Publication interrupted'));
  const calls = fetchImpl.mock.calls.length;
  await expect(verifyPublishedForecast({ ...options, manifest, signal: cancelled })).rejects.toThrow('Publication interrupted');
  expect(fetchImpl.mock.calls.length).toBe(calls);
  expect(latest).toHaveBeenCalledWith(manifest.model, { requireLive: true });
  expect(sample).toHaveBeenCalledWith(build, { lat: (manifest.descriptors.bounds[1] + manifest.descriptors.bounds[3]) / 2, lon: (manifest.descriptors.bounds[0] + manifest.descriptors.bounds[2]) / 2, frames: [manifest.frames[0].id], layers: manifest.layers, signal: undefined });
  corruptTile = true;
  const observeManifest = vi.fn();
  await expect(probeApi({ ...options, requireLive: false, observeManifest })).rejects.toThrow('not WebP');
  expect(observeManifest).toHaveBeenCalledWith(manifest);
  expect(latest).toHaveBeenLastCalledWith(manifest.model, { requireLive: false, signal: undefined });
  sample.mockRejectedValueOnce(new Error('sample unavailable'));
  await expect(probeApi(options)).rejects.toThrow('sample unavailable');
});

describe('deployment publication readiness', () => {
  const eventModel = PRODUCTS.find(product => product.upstream.protocol === 'wrf-zarr-v3')!.modelId;
  const scheduledModel = PRODUCTS.find(product => product.upstream.protocol !== 'wrf-zarr-v3')!.modelId;
  const catalog = () => PRODUCTS.map(({ modelId }) => ({ model: modelId, available: modelId !== eventModel,
    ...(modelId === eventModel ? { error: 'publication-unavailable' } : {}) }));
  function fixture(models: unknown = catalog()) {
    const builds = new Map(PRODUCTS.map(({ modelId }) => [modelId, fixtureBuild({ model: modelId, layers: ['usable-lift-msl'] })]));
    const latest = vi.spyOn(ApiClient.prototype, 'latest').mockImplementation(async model => builds.get(model)!);
    const sample = vi.spyOn(ApiClient.prototype, 'sample').mockImplementation(async ({ manifest }, request) => ({
      version: 5, model: manifest.model, buildId: manifest.buildId, lat: request.lat, lon: request.lon,
      method: manifest.method, source: manifest.source, surfaces: [], expiresAt: manifest.expiresAt,
      frames: manifest.frames.map(frame => ({ ...frame, layers: { 'usable-lift-msl': {
        value: 1, surfaceId: manifest.surfaces[0]!.id, status: 'valid', support: 0, interpolated: false
      } } }))
    }));
    const fetchImpl = vi.fn<typeof fetch>(async input => {
      const path = new URL(String(input)).pathname;
      if (path === '/healthz') return Response.json({ ok: true, deploymentId });
      if (path === '/v1/catalog') return Response.json({ models, deploymentId });
      const model = path.startsWith('/tiles/') ? path.split('/')[2]! : path.split('/')[3]!;
      const { manifest } = builds.get(model)!;
      if (path.endsWith('/runs')) return Response.json({ retained: [{ buildId: manifest.buildId }] });
      if (path.endsWith('/provenance')) return inlineProvenance(manifest, input);
      expect(path).toMatch(/^\/tiles\//);
      return webp(undefined, { 'cf-cache-status': 'HIT', age: '0', 'x-av-response-cache': 'not-applicable' });
    });
    return { latest, sample, options: { baseUrl: 'https://api.example', expectedDeploymentId: deploymentId, availableBefore: new Map<string, string | undefined>(), fetchImpl } };
  }
  /** Routes each front-cache tile GET (one without a `cache` option) through `change` and runs the deployment check on fake timers. */
  async function verifyCachedTiles(change: (response: Response, init?: RequestInit) => Response | void, ms: number) {
    vi.useFakeTimers();
    const { options } = fixture(), original = options.fetchImpl.getMockImplementation()!;
    options.fetchImpl.mockImplementation(async (input, init) => {
      const response = await original(input, init);
      return String(input).includes('/tiles/') && init?.cache === undefined ? change(response, init) ?? response : response;
    });
    const result = verifyApiDeployment(options);
    result.catch(() => {});
    await vi.advanceTimersByTimeAsync(ms);
    return result;
  }

  it.each(['publication-unavailable', 'not-retained', true] as const)('probes published models when the event-driven model status is %s', async state => {
    const models = catalog().map(entry => entry.model === eventModel
      ? (state === true ? { model: eventModel, available: true } : { model: eventModel, available: false, error: state })
      : entry);
    const { latest, options } = fixture(models);
    await expect(verifyApiDeployment(options)).resolves.toBeUndefined();
    expect(latest.mock.calls.map(([model]) => model)).toEqual(models.filter(entry => entry.available).map(entry => entry.model));
    expect(String(options.fetchImpl.mock.calls[0]![0])).toBe('https://api.example/healthz');
  });

  it('fills the front cache with ordinary GETs and waits for its hit', async () => {
    let cacheRequests = 0;
    await expect(verifyCachedTiles((response, init) => {
      expect(init?.headers).toEqual({ accept: 'image/webp' });
      if (++cacheRequests === 1) response.headers.set('cf-cache-status', 'MISS');
    }, 1000)).resolves.toBeUndefined();
    expect(cacheRequests).toBe(PRODUCTS.filter(product => product.modelId !== eventModel).length + 1);
  });

  it.each([
    { edge: 'HIT', application: 'hit', age: '0' },
    { edge: 'MISS', application: 'not-applicable', age: '0' },
    { edge: 'HIT', application: 'not-applicable', age: 'invalid' },
    { edge: 'HIT', application: 'not-applicable', age: '9007199254740992' }
  ])('rejects an unproven front-cache hit: $edge/$application/$age', async ({ edge, application, age }) => {
    let cacheRequests = 0;
    await expect(verifyCachedTiles(response => {
      cacheRequests++;
      for (const [name, value] of [['cf-cache-status', edge], ['x-av-response-cache', application], ['age', age]] as const) response.headers.set(name, value);
    }, 2000)).rejects.toThrow('Tile was not served by the front cache');
    expect(cacheRequests).toBe(3);
  });

  it.each([206, 503, 200])('rejects a partial, failing or corrupt cached tile: HTTP %s', async status => {
    await expect(verifyCachedTiles(response => new Response(status === 200 ? 'invalid'.repeat(5) : response.body, { status, headers: response.headers }), 2000))
      .rejects.toThrow('Tile edge cache returned an invalid tile');
  });

  it.each([
    [UNREADABLE_MAP_DATA.frame, 'resolves'],
    [UNREADABLE_MAP_DATA.root, 'resolves'],
    ['Wind data digest mismatch', 'rejects'],
    ['Wind descriptor identity mismatch', 'rejects'],
    ['Wind grid missing', 'rejects']
  ] as const)('a deploy meeting map data the Worker answers "%s" %s', async (detail, outcome) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { options } = fixture(catalog().map(entry => ({ model: entry.model, available: entry.model === scheduledModel })));
    // The probe reads only `mapData` here; the schema's wind-surface rule is not under test.
    vi.spyOn(ApiClient.prototype, 'latest').mockImplementation(async model => {
      const build = fixtureBuild({ model, layers: ['usable-lift-msl'] });
      return { ...build, manifest: { ...build.manifest, mapData: { sha256: 'c'.repeat(64), bytes: 1024 } } };
    });
    const original = options.fetchImpl.getMockImplementation()!;
    options.fetchImpl.mockImplementation(async (input, init) => new URL(String(input)).pathname.includes('/data/')
      ? Response.json({ title: 'publication-invalid', status: 503, detail }, { status: 503 })
      : original(input, init));
    if (outcome === 'resolves') {
      await expect(verifyApiDeployment(options)).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('map data this Worker cannot read'));
    } else {
      await expect(verifyApiDeployment(options)).rejects.toThrow('503');
    }
  });

  it.each(['publication-invalid', 'publication-incomplete', undefined])('warns and skips an event-driven model with publication error %s', async error => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { latest, options } = fixture(catalog().map(entry => entry.model === eventModel ? { ...entry, error } : entry));
    await expect(verifyApiDeployment(options)).resolves.toBeUndefined();
    expect(latest.mock.calls.map(([model]) => model)).not.toContain(eventModel);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`no publication for ${eventModel} (${error ?? 'unknown error'})`));
  });

  it.each(['publication-unavailable', 'not-retained'] as const)('warns and skips an unpublished scheduled model (%s) but keeps explicit forecast probes strict', async error => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { latest, options } = fixture(catalog().map(entry => entry.model === scheduledModel ? { ...entry, available: false, error } : entry));
    await expect(verifyApiDeployment(options)).resolves.toBeUndefined();
    expect(latest.mock.calls.map(([model]) => model)).not.toContain(scheduledModel);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`no publication for ${scheduledModel} (${error})`));
    await expect(probeApi({ ...options, model: eventModel })).rejects.toThrow(`Catalog reports no publication for ${eventModel}`);
  });

  it('deploys an environment with no publication yet, and fails a deploy that loses one', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { latest, options } = fixture(catalog().map(entry => ({ model: entry.model, available: false, error: 'publication-invalid' })));
    await expect(verifyApiDeployment(options)).resolves.toBeUndefined();
    expect(latest).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('no model has a publication yet'));
    const future = new Date(Date.now() + 3_600_000).toISOString();
    for (const expiresAt of [undefined, future]) {
      await expect(verifyApiDeployment({ ...options, availableBefore: new Map([[scheduledModel, expiresAt]]) })).rejects.toThrow(`lost the publication of ${scheduledModel}`);
    }
    // A build that expired while the deploy ran was not lost by it.
    await expect(verifyApiDeployment({ ...options, availableBefore: new Map([[scheduledModel, new Date(Date.now() - 1000).toISOString()]]) })).resolves.toBeUndefined();
  });

  it('takes the models available before a deploy from the catalog, or none when it cannot answer', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const expiresAt = '2026-12-04T00:00:00Z';
    const { options } = fixture(catalog().map(entry => entry.model === eventModel ? { ...entry, available: false, error: 'not-retained' } : { ...entry, expiresAt }));
    await expect(availableModels(options)).resolves.toEqual(new Map(catalog().map(entry => entry.model).filter(model => model !== eventModel).map(model => [model, expiresAt])));
    const down = vi.fn(async () => new Response('busy', { status: 503 })) as unknown as typeof fetch;
    await expect(availableModels({ ...options, fetchImpl: down, retries: 2, delayMs: 0 })).resolves.toEqual(new Map());
    expect(vi.mocked(down).mock.calls.length).toBeGreaterThanOrEqual(3);
    // Where the catalog must answer, a read that keeps failing stops the deploy; one that recovers is used.
    await expect(availableModels({ ...options, fetchImpl: down, retries: 1, delayMs: 0, required: true })).rejects.toThrow('the catalog before the deploy did not answer');
    const recovering = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => recovering.mock.calls.length <= 2 ? new Response('busy', { status: 503 }) : options.fetchImpl!(input, init));
    await expect(availableModels({ ...options, fetchImpl: recovering as unknown as typeof fetch, retries: 1, delayMs: 0, required: true })).resolves.toHaveProperty('size', catalog().length - 1);
  });

  it.each([
    { models: [...catalog(), { model: eventModel, available: true }], error: 'Catalog repeats' },
    { models: catalog().map(entry => entry.model === eventModel ? { ...entry, available: 'false' } : entry), error: 'catalog response does not match' }
  ])('rejects duplicate or malformed catalog entries: $error', async ({ models, error }) => {
    const { latest, options } = fixture(models);
    await expect(verifyApiDeployment(options)).rejects.toThrow(error);
    expect(latest).not.toHaveBeenCalled();
  });

  it('retries a catalog built by the previous Worker version, then checks every registered model', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { latest, options } = fixture(), original = options.fetchImpl.getMockImplementation()!;
    let catalogRequests = 0;
    options.fetchImpl.mockImplementation(async (input, init) => {
      if (new URL(String(input)).pathname === '/v1/catalog' && ++catalogRequests === 1) {
        return Response.json({ models: catalog().filter(entry => entry.model !== scheduledModel), deploymentId: 'previous' });
      }
      return original(input, init);
    });
    await expect(verifyApiDeployment({ ...options, catalogRetryDelayMs: 0 })).resolves.toBeUndefined();
    expect(log.mock.calls.filter(([line]) => String(line).includes('catalog served by previous'))).toHaveLength(1);
    expect(latest.mock.calls.map(([model]) => model)).toContain(scheduledModel);
  });

  it('fails when the old version keeps answering the catalog', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { options } = fixture(), original = options.fetchImpl.getMockImplementation()!;
    options.fetchImpl.mockImplementation(async (input, init) => new URL(String(input)).pathname === '/v1/catalog'
      ? Response.json({ models: catalog() }) : original(input, init));
    await expect(verifyApiDeployment({ ...options, catalogRetries: 2, catalogRetryDelayMs: 0 })).rejects.toThrow(/still served by deployment \(unmarked\)/);
  });

  it('fails when the expected deployment omits a registered model', async () => {
    const { latest, options } = fixture(catalog().filter(entry => entry.model !== scheduledModel));
    await expect(verifyApiDeployment({ ...options, catalogRetryDelayMs: 0 })).rejects.toThrow(`omits registered forecast model ${scheduledModel}`);
    expect(latest).not.toHaveBeenCalled();
  });

  it('propagates serving failures for published models', async () => {
    const { sample, options } = fixture();
    sample.mockRejectedValueOnce(new Error('sample unavailable'));
    await expect(verifyApiDeployment(options)).rejects.toThrow('sample unavailable');
  });
});

it('samples every v5 surface through one, listed and all frame selections', async () => {
  const manifest = fixtureManifestV5({ layers: ['precip-rate', 'usable-lift-msl', 'usable-lift-agl'] });
  const { surfaces } = manifest;
  latestBuild(manifest);
  const sample = vi.spyOn(ApiClient.prototype, 'sample').mockImplementation(async (_build, request) => {
    const ids = Array.isArray(request.frames) ? request.frames : manifest.frames.map(frame => frame.id), value = (layer: string, surfaceId: string) => ({ value: 1, status: 'valid' as const, support: 0, interpolated: false, surfaceId });
    return { version: 5 as const, model: manifest.model, buildId: manifest.buildId, lat: request.lat, lon: request.lon, method: manifest.method, source: manifest.source, expiresAt: manifest.expiresAt, surfaces: [],
      frames: ids.map(id => ({ ...manifest.frames.find(frame => frame.id === id)!, layers: Object.fromEntries(request.layers!.map(layer => [layer, value(layer, surfaces.find(surface => surface.layers.includes(layer))!.id)])) })) };
  });
  const fetchImpl = servedApi(manifest);
  await probeApi({ baseUrl: 'https://api.example', model: manifest.model, fetchImpl });
  const frames = manifest.frames.map(frame => frame.id);
  expect(sample.mock.calls.map(([, request]) => [request.layers, request.frames])).toEqual([
    [['precip-rate'], [frames[0]]], [['precip-rate'], frames], [['precip-rate'], 'all'],
    [['usable-lift-msl', 'usable-lift-agl'], [frames[0]]], [['usable-lift-msl', 'usable-lift-agl'], frames], [['usable-lift-msl', 'usable-lift-agl'], 'all']
  ]);
});

it('uses a bounded covered land candidate when the descriptor center is outside coverage', async () => {
  const manifest = fixtureManifestV5({ layers: ['usable-lift-msl'] });
  manifest.descriptors.bounds = [-180, -55, 180, 65];
  latestBuild(manifest);
  const sample = vi.spyOn(ApiClient.prototype, 'sample').mockImplementation(async (_build, request) => {
    const covered = request.lat === 40.5 && request.lon === 44.5;
    return { version: 5, model: manifest.model, buildId: manifest.buildId, lat: request.lat, lon: request.lon, method: manifest.method, source: manifest.source, surfaces: [], expiresAt: manifest.expiresAt,
      frames: [{ ...manifest.frames[0]!, layers: Object.fromEntries(manifest.layers.map(layer => [layer, {
        surfaceId: manifest.surfaces[0]!.id, value: covered ? 1 : null, status: covered ? 'valid' : 'outside-domain', support: 0, interpolated: false }])) }] };
  });
  const fetchImpl = servedApi(manifest);
  await probeApi({ baseUrl: 'https://api.example', model: manifest.model, fetchImpl });
  expect(sample.mock.calls.slice(0, 2).map(([, request]) => [request.lat, request.lon])).toEqual([[5, 0], [40.5, 44.5]]);
});

it('fails clearly when every bounded candidate is outside coverage', async () => {
  const manifest = fixtureManifestV5({ layers: ['usable-lift-msl'] });
  manifest.descriptors.bounds = [-180, -55, 180, 65];
  latestBuild(manifest);
  vi.spyOn(ApiClient.prototype, 'sample').mockImplementation(async (_build, request) => ({
    version: 5, model: manifest.model, buildId: manifest.buildId, lat: request.lat, lon: request.lon, method: manifest.method, source: manifest.source, surfaces: [], expiresAt: manifest.expiresAt,
    frames: [{ ...manifest.frames[0]!, layers: Object.fromEntries(manifest.layers.map(layer => [layer, { value: null, surfaceId: manifest.surfaces[0]!.id, status: 'outside-domain', support: 0, interpolated: false }])) }]
  }));
  const tileRequests: string[] = [];
  const fetchImpl = servedApi(manifest, path => { tileRequests.push(path); return webp(); });
  await expect(probeApi({ baseUrl: 'https://api.example', model: manifest.model, fetchImpl })).rejects.toThrow('did not reach output coverage');
  expect(tileRequests).toEqual([]);
});

it.each([false, true])('pages native profiles and records tile metrics with front-cache hit=%s', async frontHit => {
  const legacy = fixtureManifestV5({ layers: ['usable-lift-msl'] });
  const product = DEFAULT_PRODUCT, nativeLayers = product.layers.filter(layer => layerSurface(layer) === 'native');
  const frames = product.frameHours.map(hour => ({ ...legacy.frames[0]!, id: `f${String(hour).padStart(3, '0')}`, validTime: new Date(Date.parse(legacy.cycle) + hour * 3_600_000).toISOString() }));
  const manifest = { ...legacy, version: 5, layers: product.layers, descriptors: createWholeDomainDescriptors(product, { legacyLiftDelivery: true }), frames, mapFrameCount: 24,
    surfaces: [{ id: 'native', kind: 'native', layers: nativeLayers, profiles: { levelCount: 21 } },
      { id: 'fine', kind: 'fine', layers: ['usable-lift-msl', 'usable-lift-agl'] }] } as unknown as ManifestV5;
  const build = latestBuild(manifest);
  const sample = vi.spyOn(ApiClient.prototype, 'sample').mockImplementation(async (_build, request) => ({ version: 5, model: manifest.model, buildId: manifest.buildId,
    lat: request.lat, lon: request.lon, method: manifest.method, source: manifest.source, expiresAt: manifest.expiresAt, surfaces: [],
    frames: [{ ...frames[0]!, layers: Object.fromEntries(request.layers!.map(layer => [layer, { value: 1, status: 'valid' as const, support: 0, interpolated: false, surfaceId: layerSurface(layer) }])) }] }));
  const profile = vi.spyOn(ApiClient.prototype, 'profile').mockImplementation(async (_build, request) => ({ cell: {},
    frames: (request.frames as string[]).map(id => ({ id, profile: { status: 'valid', levels: [{}] } })) } as unknown as ProfileResponse));
  const samples = vi.spyOn(ApiClient.prototype, 'samples').mockResolvedValue({ version: 1, model: manifest.model, buildId: manifest.buildId, expiresAt: manifest.expiresAt, points: [] });
  const observeProbe = vi.fn();
  await probeApi({ baseUrl: 'https://api.example', model: manifest.model, observeProbe, fetchImpl: servedApi(manifest, () => webp(undefined, {
    'server-timing': 'worker;dur=18.25, admit;dur=2.00, r2;dur=7.50', 'x-av-r2-reads': '2',
    'x-av-response-cache': frontHit ? 'not-applicable' : 'miss', 'cf-cache-status': frontHit ? 'HIT' : 'MISS', age: '4' })) });
  if (frontHit) {
    const reading = observeProbe.mock.calls.find(([route]) => route === 'tile')![1];
    expect(reading).toMatchObject({ responseCache: 'not-applicable', edgeCache: 'HIT', ageSeconds: 4 });
    expect(reading.r2Reads).toBeUndefined();
    expect(reading.serverTimingMs).toBeUndefined();
  } else {
    expect(observeProbe).toHaveBeenCalledWith('tile', expect.objectContaining({ responseCache: 'miss', edgeCache: 'MISS', r2Reads: 2,
      serverTimingMs: { worker: 18.25, admit: 2, r2: 7.5 } }));
  }
  for (const [, request] of sample.mock.calls) {
    expect(request.frames).not.toBe('all');
    expect(request.frames!.length * request.layers!.length).toBeLessThanOrEqual(manifest.descriptors.maxSampleValues);
    if (request.layers!.includes('usable-lift-msl')) expect((request.frames as string[]).every(id => frames.slice(0, 24).some(frame => frame.id === id))).toBe(true);
  }
  expect(profile.mock.calls.flatMap(([, request]) => request.frames)).toEqual(frames.map(frame => frame.id));
  for (const [, request] of profile.mock.calls) expect(estimateProfileResponseBytes(request.frames!.length, 21, request.layers!.length)).toBeLessThanOrEqual(MAX_POINT_RESPONSE_BYTES);
  expect(samples).toHaveBeenCalledWith(build, expect.objectContaining({ frames: [frames.at(-1)!.id], points: [expect.any(Object), expect.any(Object)] }));
});

it('accepts zero and missing weather samples from one pinned build', async () => {
  const manifest = fixtureManifestV5({ layers: ['usable-lift-msl', 'precip-rate', 'cloud-cover-total', 'cloud-cover-low', 'cape-jkg'] });
  const build: PinnedBuild = { manifest, templates: {}, expiresAtMs: Date.parse(manifest.expiresAt) };
  type WeatherSample = { frames: Array<{ layers: Record<string, { status: string; value: number | null }> }> };
  const sample = vi.fn(async (): Promise<WeatherSample> => ({ frames: [{ layers: Object.fromEntries(['precip-rate', 'cloud-cover-total', 'cloud-cover-low', 'cape-jkg'].map(layer => [layer, { status: 'valid', value: 0 }])) }] }));
  const fieldSeries = vi.fn(async (): Promise<WeatherSample> => ({ frames: [{ layers: {
    'precip-rate': { status: 'valid', value: 0 },
    'cloud-cover-total': { status: 'unavailable', value: null },
    'cloud-cover-low': { status: 'valid', value: 100 },
    'cape-jkg': { status: 'unavailable', value: null }
  } }] }));
  const client = { sample, fieldSeries } as unknown as ApiClient;
  await probeWeatherScalars(client, build);
  for (const layer of ['precip-rate', 'cloud-cover-total', 'cloud-cover-low', 'cape-jkg'] as const) delete manifest.descriptors.layers[layer].definition;
  await probeWeatherScalars(client, build);
  fieldSeries.mockResolvedValueOnce({ frames: [{ layers: { 'precip-rate': { status: 'valid', value: null }, 'cloud-cover-total': { status: 'valid', value: 1 }, 'cloud-cover-low': { status: 'valid', value: 1 }, 'cape-jkg': { status: 'valid', value: 1 } } }] });
  await expect(probeWeatherScalars(client, build)).rejects.toThrow('valid sample has no number');
  const broken = structuredClone(manifest);
  broken.descriptors.layers['cape-jkg'].definition = { version: 1, id: '', kind: 'cape', parcel: 'surface-based', sourceParameter: 'CAPE', instantaneous: true };
  await expect(probeWeatherScalars(client, { ...build, manifest: broken })).rejects.toThrow('incomplete');
});

describe('API health read', () => {
  const base = new URL('https://api.example/');
  const respond = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  it('parses /healthz loosely and keeps fields it does not know', async () => {
    const served = respond({ ok: true, capabilities: ['artifact-max-zoom'], readers: { gfs: 'a'.repeat(64) }, extra: 1 });
    await expect(apiHealth(base, { fetchImpl: served })).resolves.toEqual({ ok: true, capabilities: ['artifact-max-zoom'], readers: { gfs: 'a'.repeat(64) } });
    expect(served).toHaveBeenCalledWith(new URL('https://api.example/healthz'), expect.objectContaining({ cache: 'no-store' }));
  });
  it('retries an unreadable or malformed /healthz, then names it', async () => {
    for (const fetchImpl of [respond({}, 503), respond(null), respond({ ok: 'true' }), respond({ ok: true, readers: { gfs: 1 } }),
      vi.fn(async () => { throw new TypeError('offline'); }) as unknown as typeof fetch]) {
      await expect(apiHealth(base, { fetchImpl, retries: 1, delayMs: 0 })).rejects.toThrow('/healthz verification failed');
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    }
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue(Response.json({ ok: true }));
    await expect(apiHealth(base, { fetchImpl: flaky, retries: 1, delayMs: 0 })).resolves.toEqual({ ok: true });
  });
  it('propagates the caller abort', async () => {
    const controller = new AbortController(); controller.abort(new Error('stop'));
    await expect(apiHealth(base, { signal: controller.signal, fetchImpl: vi.fn(async () => { throw controller.signal.reason; }) as unknown as typeof fetch })).rejects.toThrow('stop');
  });
});

describe('raster-free publication smoke checks', () => {
  const validWindFrame = (frame: string) => {
    const shard = { bytes: 4, count: 1, sha256: 'a'.repeat(64), indexSha256: 'b'.repeat(64) };
    return JSON.stringify({
      version: 5, frame, levels: 3, tileSize: 16, fineTileSize: 64,
      windMask: 'AQ==', fineMask: 'AQ==',
      wind: [shard], fine: [shard],
      lift: [{ stride: 4, mask: 'AQ==', shards: [shard] }],
      overview: [{ stride: 4, shards: [shard] }]
    });
  };

  it('probes map-data instead of /tiles/ when renderedLayers is empty', async () => {
    const manifest = rasterFreeManifest();
    latestBuild(manifest);
    vi.spyOn(ApiClient.prototype, 'sample').mockImplementation(async (_build, request) => ({
      version: 5, model: manifest.model, buildId: manifest.buildId, lat: request.lat, lon: request.lon, method: manifest.method, source: manifest.source, surfaces: [], expiresAt: manifest.expiresAt,
      frames: [{ ...manifest.frames[0]!, layers: Object.fromEntries(request.layers!.map(layer => [layer, { surfaceId: layerSurface(layer) === 'fine' ? manifest.surfaces[1]!.id : manifest.surfaces[0]!.id, value: 1, status: 'valid' as const, support: 0, interpolated: false }])) }]
    }));
    const paths: string[] = [];
    const fetchImpl = servedApi(manifest, path => {
      paths.push(path);
      if (path.endsWith(`/data/${manifest.frames[0]!.id}`)) return new Response(validWindFrame(manifest.frames[0]!.id), { headers: { 'content-type': 'application/json' } });
      if (path.endsWith('/overview-4/0')) return new Response(Uint8Array.of(1, 2, 3, 4), { headers: { 'content-type': 'application/octet-stream' } });
      return new Response('unexpected', { status: 404 });
    });
    await expect(probeApi({ baseUrl: 'https://api.example', model: manifest.model, fetchImpl })).resolves.toMatchObject({ buildId: manifest.buildId });
    expect(paths.some(path => path.startsWith('/tiles/'))).toBe(false);
    expect(paths).toContain(`/v1/models/${manifest.model}/runs/${manifest.buildId}/data/${manifest.frames[0]!.id}`);
    expect(paths).toContain(`/v1/models/${manifest.model}/runs/${manifest.buildId}/data/${manifest.frames[0]!.id}/overview-4/0`);
  });

  it('fails when neither rendered raster layers nor map-data is present', async () => {
    const manifest = rasterFreeManifest();
    delete manifest.mapData;
    latestBuild(manifest);
    vi.spyOn(ApiClient.prototype, 'sample').mockImplementation(async (_build, request) => ({
      version: 5, model: manifest.model, buildId: manifest.buildId, lat: request.lat, lon: request.lon, method: manifest.method, source: manifest.source, surfaces: [], expiresAt: manifest.expiresAt,
      frames: [{ ...manifest.frames[0]!, layers: Object.fromEntries(request.layers!.map(layer => [layer, { surfaceId: layerSurface(layer) === 'fine' ? manifest.surfaces[1]!.id : manifest.surfaces[0]!.id, value: 1, status: 'valid' as const, support: 0, interpolated: false }])) }]
    }));
    await expect(probeApi({ baseUrl: 'https://api.example', model: manifest.model, fetchImpl: servedApi(manifest) })).rejects.toThrow('Publication has no rendered layer or map-data');
  });
});

describe('MCP deployment', () => {
  const town = { content: [], structuredContent: { candidates: [{ name: 'Queenstown', kind: 'town' }] } };
  const fake = (point: object, deploymentId = 'rev', lookup: object = town) => vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith('/healthz')) return Response.json({ ok: true, deploymentId });
    const { method, params } = JSON.parse(String(init?.body)) as { method: string; params: { name: string } };
    const result = method === 'tools/list' ? { tools: [{ name: 'catalog' }, { name: 'point' }, { name: 'column' }, { name: 'resolve' }] }
      : params.name === 'resolve' ? lookup : point;
    return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  });
  const check = (fetchImpl: typeof fetch) => verifyMcpDeployment({ origin: 'https://mcp.test', expectedDeploymentId: 'rev', fetchImpl, retries: 0 });

  it('passes a deploy that lists its tools and reads a forecast, or has spent its allowance', async () => {
    await check(fake({ content: [{ type: 'text', text: '{}' }] }));
    await check(fake({ isError: true, content: [{ type: 'text', text: "Today's free AV Layers assistant allowance is used up" }] }));
  });

  it('rejects a listed resolver that cannot read the catalogue or misses the town', async () => {
    const probe = (lookup: object) => check(fake({ content: [] }, 'rev', lookup));
    await expect(probe({ isError: true, content: [{ text: 'catalogue unavailable' }] })).rejects.toThrow('resolve failed');
    await expect(probe({ content: [], structuredContent: { candidates: [] } })).rejects.toThrow('resolve missed Queenstown');
  });

  it('fails a stale deploy or a forecast read error', async () => {
    await expect(check(fake({ content: [] }, 'old'))).rejects.toThrow('health does not name deployment rev');
    await expect(check(fake({ isError: true, content: [{ type: 'text', text: 'ApiError: Sample rate limit unavailable' }] }))).rejects.toThrow('point failed');
  });
});
