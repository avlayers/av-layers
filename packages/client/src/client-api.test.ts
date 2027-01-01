import { launchBytes } from '~tests/launch-tile-fixture';
import { waitFor } from '~tests/wait-for.js';
import { describe, expect, it, vi } from 'vitest';
import { createWholeDomainDescriptors, createRecipeIdentity, manifestV5Schema, sampleResponseV5Schema, LIFT_METHOD, profileResponseSchema,
  estimateProfileResponseBytes, MAX_POINT_RESPONSE_BYTES, type latestV5Schema, type ManifestV5, type ProfileResponse } from '@av/contracts';
import { encodeRoutePack, routePackCells, routePackLayout, type RoutePack } from '@av/contracts/route-pack';
import { deriveSoaringViews } from '@av/soaring';
import { profileRecordBytes } from '@av/records/profile-pack';
import { ApiClient, ExpiredBuildError, failureKind, ForecastCapacityError, InvalidApiResponseError, isGoneRun, launchTileHours, launchTileIndex, readLaunchTile } from './index';
import { RouteForecast } from './route/forecast';
import { FIXTURE_BUILD_ID, fixtureManifestV5, fixtureLatest, rasterFreeManifest } from '~tests/forecast-fixture';
import { fixturePointBuild, retainedProfileBuild } from '~tests/client-point-fixture';
import { INDEXED_PRODUCT } from '~tests/model-fixtures';
import { createPreparationBudget } from './client-preparation-budget';
import { createForecastRequestScheduler } from './client-request-scheduler';
import { fetchInOrder, jsonResponse, slowCancelResponse, untilAbort } from '~tests/client-fetch';

type LatestPayload = ReturnType<typeof latestV5Schema.parse>;

const expiresAt = '2026-10-31T00:00:00.000Z';
const created = '2026-10-30T00:00:00.000Z';
const frames = fixtureManifestV5().frames;
const layerIds = fixtureManifestV5().layers;
function manifest() { return fixtureManifestV5({ createdAt: created, expiresAt }); }
function latestPayload(): LatestPayload & { manifest: ReturnType<typeof manifest> } { return fixtureLatest(manifest()) as LatestPayload & { manifest: ReturnType<typeof manifest> }; }

type Options = Partial<ConstructorParameters<typeof ApiClient>[0]>;
const apiWith = (fetchImpl: typeof fetch, options: Options = {}) => new ApiClient({ baseUrl: 'https://api.test', fetchImpl, now: () => Date.parse(created), ...options });
/** A client pinned to `latest`, whose next fetches answer `bodies` in order. */
async function pinned(bodies: unknown[], latest: unknown = latestPayload()) {
  const fetchImpl = fetchInOrder([latest, ...bodies].map(body => jsonResponse(body))), client = apiWith(fetchImpl);
  return { fetchImpl, client, build: await client.latest('gfs') };
}

it('finds exact E5 launch rows per decoded tile and keeps their frame and build checks', async () => {
  const build = retainedProfileBuild();
  const place = { lat: 0, lon: -1.23456 };
  const decode = (at = place) => readLaunchTile(new Response(launchBytes(build, at)), new AbortController().signal);
  const tile = await decode();
  expect(launchTileIndex(tile, place, 'first')).toBe(0);
  expect(launchTileIndex(tile, { lat: -0.000004, lon: -1.234564 }, 'last')).toBe(2);
  expect(launchTileIndex(tile, { ...place, lon: -1.23455 }, 'last')).toBe(1);
  expect(launchTileIndex(tile, { ...place, lon: -1.23457 }, 'last')).toBeUndefined();
  expect(launchTileIndex(await decode({ lat: 0, lon: 0 }), place, 'last')).toBeUndefined();
  expect([tile.pge, tile.osm]).toEqual([2, 1]);
  for (const [index, interpolated] of [[0, false], [2, true]] as const) {
    const [hour] = launchTileHours(tile, index, build);
    expect(hour!.frame.layers['wind-gust-10m']).toMatchObject({ value: 5 + index, interpolated });
  }
  expect(() => launchTileHours({ ...tile, frames: [...tile.frames].reverse() }, 0, build)).toThrow('another build');
  expect(() => launchTileHours({ ...tile, buildId: 'other' }, 0, build)).toThrow('another build');
});

describe('ApiClient.latest', () => {
  it('fetches one expanded manifest and pins the returned build', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(latestPayload()));
    const client = new ApiClient({ baseUrl: 'https://api.test/', fetchImpl, now: () => Date.parse(created) });
    const build = await client.latest('gfs');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe('https://api.test/v1/models/gfs/latest?expand=manifest');
    expect(build.manifest.buildId).toBe(FIXTURE_BUILD_ID);
    expect(build.templates).toEqual({});
    expect(build.manifest.surfaces).toEqual(manifest().surfaces);
    expect(build.expiresAtMs).toBe(Date.parse(expiresAt));
    expect(build.retained).toEqual(latestPayload().pointer.retained);
  });

  it('preserves forecast-horizon metadata without rejecting retained historical forecasts', async () => {
    const payload = latestPayload();
    payload.manifest!.expiresAt = '2026-11-06T00:00:00.000Z';
    payload.pointer.retained[0]!.expiresAt = payload.manifest!.expiresAt;
    payload.freshness = { expiresAt: payload.manifest!.expiresAt, cycle: created, latestValidTime: frames.at(-1)!.validTime, horizonExhausted: true };
    const client = new ApiClient({ baseUrl: 'https://api.test', fetchImpl: async () => jsonResponse(payload),
      now: () => Date.parse('2026-10-31T06:00:00Z') });
    const build = await client.latest('gfs');
    expect(build.manifest.frames).toEqual(frames);
  });

  it('reads a latest response whose freshness carries no per-second ages', async () => {
    const payload = latestPayload();
    payload.freshness = { expiresAt: payload.manifest!.expiresAt, cycle: created, latestValidTime: frames.at(-1)!.validTime, horizonExhausted: false };
    const build = await apiWith(async () => jsonResponse(payload)).latest('gfs');
    expect(build.manifest.buildId).toBe(FIXTURE_BUILD_ID);
  });

  it.each([
    ['missing freshness', () => ({ ...latestPayload(), freshness: undefined })],
    ['invalid manifest without freshness', () => ({ ...latestPayload(), freshness: undefined, manifest: { ...manifest(), method: null } })],
    ['invalid method', () => ({ ...latestPayload(), manifest: { ...manifest(), method: null } })],
    ['invalid frame time', () => ({ ...latestPayload(), manifest: { ...manifest(), frames: [{ ...frames[0], validTime: 'not-a-time' }] } })],
    ['incomplete pointer', () => ({ ...latestPayload(), pointer: { model: 'gfs', latestBuildId: manifest().buildId } })],
    ['missing expanded manifest', () => ({ ...latestPayload(), manifest: undefined })]
  ])('rejects %s at the response boundary', async (_name, payload) => {
    const client = apiWith(async () => jsonResponse(payload()));
    await expect(client.latest('gfs')).rejects.toBeInstanceOf(InvalidApiResponseError);
  });

  it('rejects a manifest that does not match the pinned pointer build', async () => {
    const payload = latestPayload();
    payload.manifest = { ...payload.manifest!, buildId: 'other' };
    const client = new ApiClient({ baseUrl: 'https://api.test', fetchImpl: (async () => jsonResponse(payload)) as typeof fetch });
    await expect(client.latest('gfs')).rejects.toBeInstanceOf(InvalidApiResponseError);
  });

  it('rejects an expired build before returning a viewable model', async () => {
    const client = new ApiClient({
      baseUrl: 'https://api.test',
      fetchImpl: (async () => jsonResponse(latestPayload())) as typeof fetch,
      now: () => Date.parse(expiresAt) + 1
    });
    await expect(client.latest('gfs')).rejects.toBeInstanceOf(ExpiredBuildError);
  });

  it('propagates structured problem details', async () => {
    const client = new ApiClient({
      baseUrl: 'https://api.test',
      fetchImpl: (async () => jsonResponse({ type: 'urn:windy-av:not-retained', title: 'not-retained', detail: 'expired', status: 404 }, { status: 404, headers: { 'Retry-After': '3' } })) as typeof fetch
    });
    await expect(client.latest('gfs')).rejects.toMatchObject({ status: 404, code: 'not-retained', message: 'expired', retryAfterMs: 3000 });
  });
});

describe('ApiClient.sample', () => {
  function samplePayload(selected = frames) {
    const published = manifest();
    return {
      version: 5,
      model: 'gfs',
      buildId: FIXTURE_BUILD_ID,
      lat: -32.9,
      lon: -68.9,
      method: published.method,
      source: published.source,
      surfaces: published.surfaces.map(({ id, kind, layers, coverage }) => ({ id, kind, layers, coverage })),
      expiresAt,
      frames: selected.map(frame => ({
        ...frame,
        layers: Object.fromEntries(layerIds.map(layer => [layer, {
          value: 310, status: 'valid', support: layer === 'precip-rate' ? 0 : 4, interpolated: false,
          surfaceId: published.surfaces.find(surface => surface.layers.includes(layer))!.id
        }]))
      }))
    };
  }

  const malformed: Array<[string, (p: ReturnType<typeof samplePayload>) => void]> = [
    ['empty frames', p => { p.frames = []; }],
    ['missing frame', p => { p.frames.pop(); }],
    ['duplicate frame', p => { p.frames[1] = p.frames[0]; }],
    ['wrong time', p => { p.frames[0].validTime = created; }],
    ['missing latitude', p => { Object.assign(p, { lat: undefined }); }],
    ['missing expiry', p => { Object.assign(p, { expiresAt: undefined }); }],
    ['wrong method hash', p => { p.method.hash = 'f'.repeat(64); }],
    ['wrong coverage hash', p => { p.surfaces[0].coverage.hash = 'f'.repeat(64); }],
    ['wrong source', p => { p.source.provenanceSha256 = 'f'.repeat(64); }],
    ['missing layer', p => { delete p.frames[0].layers['precip-rate']; }],
    ['extra layer', p => { p.frames[0].layers.extra = p.frames[0].layers['precip-rate']; }],
    ['wrong surface owner', p => { p.frames[0].layers['precip-rate'].surfaceId = 'gfs-fine'; }],
    ['invalid rain support', p => { p.frames[0].layers['precip-rate'].support = 4; }],
    ['unknown support bit', p => { p.frames[0].layers['usable-lift-agl'].support = 256; }],
    ['support integer overflow', p => { p.frames[0].layers['usable-lift-agl'].support = 2 ** 32; }],
    ['valid null', p => { Object.assign(p.frames[0].layers['precip-rate'], { value: null }); }],
    ['outside with value', p => { p.frames[0].layers['precip-rate'].status = 'outside-domain'; }],
    ['no lift rain', p => { p.frames[0].layers['precip-rate'].status = 'no-usable-lift'; }],
    ['not evaluated lift', p => { Object.assign(p.frames[0].layers['usable-lift-agl'], { value: 0, status: 'not-evaluated' }); }]
  ];
  it.each(malformed)('rejects %s in the complete sample contract', async (_name, edit) => {
    const payload = samplePayload(); edit(payload);
    const { client, build } = await pinned([payload]);
    await expect(client.sample(build, { lat: -32.9, lon: -68.9, frames: 'all' })).rejects.toBeInstanceOf(InvalidApiResponseError);
  });
  it('validates a legitimate partial selection and refuses absent identifiers before fetching', async () => {
    const payload = samplePayload(); payload.frames = [{ ...payload.frames[2], layers: { 'precip-rate': payload.frames[2].layers['precip-rate'] } }];
    const { fetchImpl, client, build } = await pinned([payload]);
    expect((await client.sample(build, { lat: -32.9, lon: -68.9, frames: ['f009'], layers: ['precip-rate'] })).frames).toHaveLength(1);
    await expect(client.sample(build, { lat: 0, lon: 0, frames: ['not-in-build'] })).rejects.toBeInstanceOf(RangeError);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('uses the pinned no-lift descriptor for a fine-surface value', async () => {
    const published = manifest();
    published.descriptors.layers['usable-lift-agl'].noLiftSampleValue = null;
    const payload = samplePayload([frames[0]]);
    Object.assign(payload.frames[0].layers['usable-lift-agl'], { value: null, status: 'no-usable-lift' });
    const { client, build } = await pinned([payload], fixtureLatest(published));
    const result = await client.sample(build, { lat: payload.lat, lon: payload.lon });
    expect(result.frames[0].layers['usable-lift-agl']).toMatchObject({ value: null, status: 'no-usable-lift', surfaceId: 'gfs-fine' });
  });

  it('supports more than eight frames within the admitted result budget', async () => {
    const selected = [...frames, { ...frames[7], id: 'f027' }];
    const latest = fixtureLatest(fixtureManifestV5({ createdAt: created, expiresAt, frames: selected }));
    const payload = samplePayload(selected);
    const { client, build } = await pinned([payload], latest);
    expect((await client.sample(build, { lat: -32.9, lon: -68.9, frames: 'all' })).frames).toHaveLength(9);
  });

  it('requests the explicit all-8-frame × all-3-layer series in one call', async () => {
    const { fetchImpl, client, build } = await pinned([samplePayload()]);
    const series = await client.sample(build, { lat: -32.9, lon: -68.9, frames: 'all', layers: [...layerIds] });
    const url = new URL(String(fetchImpl.mock.calls[1][0]));
    expect(url.pathname).toBe(`/v1/models/gfs/runs/${FIXTURE_BUILD_ID}/sample`);
    expect(url.searchParams.get('frame')).toBe('all');
    expect(url.searchParams.get('layers')).toBe('usable-lift-msl,usable-lift-agl,precip-rate');
    expect(series.frames).toHaveLength(8);
    expect(Object.keys(series.frames[0].layers)).toHaveLength(3);
  });

  it('fails before issuing a request when the pinned build has expired', async () => {
    const { fetchImpl, client, build } = await pinned([]);
    await expect(client.sample(build, { lat: 0, lon: 0, now: Date.parse(expiresAt) })).rejects.toBeInstanceOf(ExpiredBuildError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('rejects responses that cross the pinned expiry while in flight', async () => {
    let now = Date.parse(created);
    let resolveResponse!: (response: Response) => void;
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(latestPayload()))
      .mockImplementationOnce(() => new Promise(resolve => { resolveResponse = resolve; }));
    const client = new ApiClient({ baseUrl: 'https://api.test', fetchImpl, now: () => now });
    const build = await client.latest('gfs');
    const pending = client.sample(build, { lat: 0, lon: 0 });
    now = Date.parse(expiresAt);
    resolveResponse(jsonResponse(samplePayload()));
    await expect(pending).rejects.toBeInstanceOf(ExpiredBuildError);
  });

  it('rejects a sample for a different model or mismatched coordinates or malformed layer status', async () => {
    const { client, build } = await pinned([{ ...samplePayload(), model: 'hrrr' }, { ...samplePayload(), lat: 12, lon: 34 }, {
      ...samplePayload(), frames: [{ ...frames[0], layers: Object.fromEntries(layerIds.map(layer => [layer, { value: 310, status: 'bogus', support: 0, interpolated: false }])) }]
    }]);
    await expect(client.sample(build, { lat: -32.9, lon: -68.9 })).rejects.toBeInstanceOf(InvalidApiResponseError);
    await expect(client.sample(build, { lat: -32.9, lon: -68.9 })).rejects.toBeInstanceOf(InvalidApiResponseError);
    await expect(client.sample(build, { lat: -32.9, lon: -68.9 })).rejects.toBeInstanceOf(InvalidApiResponseError);
  });

  it('rejects out-of-range coordinates and oversized requests', async () => {
    const { client, build } = await pinned([]);
    await expect(client.sample(build, { lat: 91, lon: 0 })).rejects.toBeInstanceOf(RangeError);
    await expect(client.sample(build, { lat: 0, lon: 0, layers: [...layerIds, ...layerIds] })).rejects.toBeInstanceOf(RangeError);
  });

  it('cancels in-flight requests through AbortSignal', async () => {
    const client = new ApiClient({ baseUrl: 'https://api.test', fetchImpl: async (_url, init) => untilAbort(init) });
    const controller = new AbortController(), request = client.latest('gfs', { signal: controller.signal });
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('bounded request lifecycle', () => {
  it('retries a transient read once and never retries invalid JSON or not-retained responses', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('busy', { status: 503 })).mockResolvedValueOnce(jsonResponse(latestPayload()));
    const onMetric = vi.fn().mockImplementationOnce(() => { throw new Error('Observer failed'); });
    const client = new ApiClient({ baseUrl: 'https://api.test', fetchImpl, now: () => Date.parse(created), retryDelayMs: 0, onMetric });
    expect((await client.latest('gfs')).manifest.buildId).toBe(latestPayload().pointer.latestBuildId);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    for (const response of [new Response('invalid'), new Response('{}', { status: 404 })]) {
      fetchImpl.mockReset().mockResolvedValue(response); await expect(client.latest('gfs')).rejects.toThrow(); expect(fetchImpl).toHaveBeenCalledTimes(1);
    }
    expect(onMetric.mock.calls.map(([metric]) => [metric.route, metric.attempts, metric.outcome])).toEqual([
      ['latest', 2, 'success'], ['latest', 1, 'failure'], ['latest', 1, 'failure']
    ]);
  });
  it.each([
    'Load failed',
    'FetchEvent.respondWith received an error: TypeError: Load failed'
  ])('retries a dropped Safari request (%s) once and rethrows the original TypeError after two failures', async message => {
    const first = new TypeError(message);
    expect(first.stack).toBeTruthy();
    const fetchImpl = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(first)
      .mockResolvedValueOnce(jsonResponse(latestPayload()));
    const client = apiWith(fetchImpl, { retryDelayMs: 0 });
    expect((await client.latest('gfs')).manifest.buildId).toBe(FIXTURE_BUILD_ID);
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    const last = new TypeError(message);
    fetchImpl.mockReset().mockRejectedValueOnce(new TypeError(message)).mockRejectedValueOnce(last);
    await expect(client.latest('gfs')).rejects.toBe(last);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it('does not retry an aborted request or a programming TypeError while parsing the answer', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      controller.abort(new DOMException('Aborted', 'AbortError'));
      throw new TypeError('Load failed');
    });
    const client = apiWith(fetchImpl, { retryDelayMs: 0 });
    await expect(client.latest('gfs', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const parseBug = new TypeError('Cannot read properties of undefined');
    const parseFetch = vi.fn<typeof fetch>(async () => jsonResponse(latestPayload()));
    class BrokenParserClient extends ApiClient {
      readBroken() { return this.getJson('latest', '/v1/models/gfs/latest?expand=manifest', undefined, () => { throw parseBug; }); }
    }
    const broken = new BrokenParserClient({ baseUrl: 'https://api.test', fetchImpl: parseFetch, now: () => Date.parse(created), retryDelayMs: 0 });
    await expect(broken.readBroken()).rejects.toBe(parseBug);
    expect(parseFetch).toHaveBeenCalledTimes(1);
  });
  it('preserves rolledBackFrom on latest builds when the pointer reports a rollback', async () => {
    const displaced = '20261101T120000Z-00000000-0000-4000-8000-000000000099';
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ ...latestPayload(), pointer: { ...latestPayload().pointer, rolledBackFrom: [displaced] } }))
      .mockResolvedValueOnce(jsonResponse(latestPayload()));
    const client = new ApiClient({ baseUrl: 'https://api.test', fetchImpl, now: () => Date.parse(created), retryDelayMs: 0 });
    const onWithdrawal = vi.fn();
    const stop = client.onWithdrawal(onWithdrawal);
    expect((await client.latest('gfs')).rolledBackFrom).toEqual([displaced]);
    expect((await client.latest('gfs')).rolledBackFrom).toBeUndefined();
    expect(client.isWithdrawn('gfs', displaced)).toBe(true);
    expect(client.isWithdrawn('rrfs', displaced)).toBe(false);
    expect(onWithdrawal).toHaveBeenCalledExactlyOnceWith('gfs');
    stop();
  });
  it('only observes new withdrawals from available network catalog entries', async () => {
    const row = { model: 'gfs', available: true, latestBuildId: 'new', rolledBackFrom: ['old'] };
    const client = apiWith(fetchInOrder([
      jsonResponse({ models: [row] }, { headers: { 'x-av-device': '1' } }),
      jsonResponse({ models: [{ ...row, available: false }, { ...row, latestBuildId: 'old' }] }),
      jsonResponse({ models: [row] }), jsonResponse({ models: [row] }),
      jsonResponse({ models: [{ ...row, rolledBackFrom: ['another'] }] })
    ]));
    const onWithdrawal = vi.fn();
    const stop = client.onWithdrawal(onWithdrawal);
    await client.catalog();
    await client.catalog();
    expect(client.isWithdrawn('gfs', 'old')).toBe(false);
    await client.catalog();
    await client.catalog();
    expect(client.isWithdrawn('gfs', 'old')).toBe(true);
    stop();
    await client.catalog();
    expect(onWithdrawal).toHaveBeenCalledExactlyOnceWith('gfs');
  });
  it('keeps an existing available catalog entry on storage-unavailable and replaces it on other errors', async () => {
    const now = Date.parse(created);
    const gfs = { model: 'gfs', available: true, latestBuildId: 'gfs-1', expiresAt };
    const rrfs = { model: 'rrfs', available: true, latestBuildId: 'rrfs-1', expiresAt };
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ models: [gfs, rrfs] }))
      .mockResolvedValueOnce(jsonResponse({ models: [gfs, { model: 'rrfs', available: false, error: 'storage-unavailable' }] }))
      .mockResolvedValueOnce(jsonResponse({ models: [gfs, { model: 'rrfs', available: false, error: 'publication-unavailable' }] }));
    const client = apiWith(fetchImpl, { now: () => now, retryDelayMs: 0 });
    expect(await client.catalog()).toEqual([gfs, rrfs]);
    expect(await client.catalog()).toEqual([gfs, rrfs]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(await client.catalog()).toEqual([gfs, { model: 'rrfs', available: false, error: 'publication-unavailable' }]);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });
  it('retries an unread storage-unavailable catalog entry once after 1 s and respects cancellation', async () => {
    vi.useFakeTimers();
    try {
      let now = Date.parse(created);
      const gfs = { model: 'gfs', available: true, latestBuildId: 'gfs-1', expiresAt };
      const rrfs = { model: 'rrfs', available: true, latestBuildId: 'rrfs-1', expiresAt };
      const unread = { model: 'rrfs', available: false, error: 'storage-unavailable' as const };
      const fetchImpl = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse({ models: [gfs, unread] }))
        .mockResolvedValueOnce(jsonResponse({ models: [gfs, rrfs] }));
      const client = apiWith(fetchImpl, { now: () => now, retryDelayMs: 0 });
      const first = client.catalog();
      await vi.advanceTimersByTimeAsync(999);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(first).resolves.toEqual([gfs, rrfs]);
      expect(fetchImpl).toHaveBeenCalledTimes(2);

      // Once the prior entry has expired, storage-unavailable triggers one 1 s retry and stops if it still fails.
      now = Date.parse(expiresAt);
      fetchImpl.mockReset()
        .mockResolvedValueOnce(jsonResponse({ models: [gfs, unread] }))
        .mockResolvedValueOnce(jsonResponse({ models: [gfs, unread] }));
      const expiredRetry = client.catalog();
      await vi.advanceTimersByTimeAsync(1000);
      await expect(expiredRetry).resolves.toEqual([gfs, unread]);
      expect(fetchImpl).toHaveBeenCalledTimes(2);

      // Canceling during the 1 s retry wait aborts without issuing a second request.
      fetchImpl.mockReset().mockResolvedValueOnce(jsonResponse({ models: [gfs, unread] }));
      const controller = new AbortController();
      const canceled = expect(client.catalog({ signal: controller.signal })).rejects.toThrow('navigated');
      await vi.advanceTimersByTimeAsync(500);
      controller.abort(new Error('navigated'));
      await canceled;
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
  it('accepts unknown future catalog error strings without rejecting /v1/catalog', async () => {
    const gfs = { model: 'gfs', available: true, latestBuildId: 'gfs-1', expiresAt };
    const future = { model: 'rrfs', available: false, error: 'future-error' };
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse({ models: [gfs, future] }));
    const client = apiWith(fetchImpl, { now: () => Date.parse(created), retryDelayMs: 0 });
    await expect(client.catalog()).resolves.toEqual([gfs, future]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it('never seeds or overwrites cached live catalog entries with device responses', async () => {
    vi.useFakeTimers();
    try {
      const now = Date.parse(created);
      const device = { headers: { 'x-av-device': '1' } };
      const gfs = { model: 'gfs', available: true, latestBuildId: 'gfs-1', expiresAt };
      const rrfsDevice = { model: 'rrfs', available: true, latestBuildId: 'rrfs-old', expiresAt };
      const rrfsLive = { model: 'rrfs', available: true, latestBuildId: 'rrfs-new', expiresAt };
      const rrfsUnread = { model: 'rrfs', available: false, error: 'storage-unavailable' as const };
      const fetchImpl = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse({ models: [gfs, rrfsDevice] }, device))
        .mockResolvedValueOnce(jsonResponse({ models: [gfs, rrfsUnread] }))
        .mockResolvedValueOnce(jsonResponse({ models: [gfs, rrfsLive] }))
        .mockResolvedValueOnce(jsonResponse({ models: [gfs, rrfsDevice] }, device))
        .mockResolvedValueOnce(jsonResponse({ models: [gfs, rrfsUnread] }));
      const client = apiWith(fetchImpl, { now: () => now, retryDelayMs: 0 });

      // Device response does not seed the live cache, so a subsequent live storage-unavailable retries after 1 s.
      expect(await client.catalog()).toEqual([gfs, rrfsDevice]);
      const retried = client.catalog();
      await vi.advanceTimersByTimeAsync(999);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      await expect(retried).resolves.toEqual([gfs, rrfsLive]);
      expect(fetchImpl).toHaveBeenCalledTimes(3);

      // A later device response does not overwrite the newer live cached entry.
      expect(await client.catalog()).toEqual([gfs, rrfsDevice]);
      expect(await client.catalog()).toEqual([gfs, rrfsLive]);
      expect(fetchImpl).toHaveBeenCalledTimes(5);
    } finally { vi.useRealTimers(); }
  });
  it.each([true, false])('retains an overlapping block when the legacy decision expires first: %s', legacyFirst => {
    const { rollbacks } = apiWith(vi.fn());
    rollbacks.merge([['b', legacyFirst ? 5000 : 1000, 'rrfs', [1, 2], 'a'], ['b', legacyFirst ? 1000 : 5000]], 100);
    rollbacks.merge([], 1200);
    expect(rollbacks.isWithdrawn('rrfs', 'b')).toBe(true);
    expect(rollbacks.withdrawn.has('b')).toBe(true);
    rollbacks.merge([], 5000);
    expect(rollbacks.withdrawn.has('b')).toBe(false);
  });

  it('uses the newer network rollback for each build and strips old worker provenance', async () => {
    const latest = latestPayload(), b = latest.pointer.latestBuildId;
    const row = { model: 'gfs', latestBuildId: 'a', rolledBackFrom: [b], available: true, activation: [1, 10] };
    const pointer = { ...latest.pointer, rolledBackFrom: ['a'], activation: [2, 1] };
    const device = { headers: { 'x-av-device': '1' } };
    const client = apiWith(fetchInOrder([
      jsonResponse({ models: [row] }),
      jsonResponse({ ...latest, pointer }, device),
      jsonResponse({ models: [{ ...row, ...pointer }] }, device),
      jsonResponse({ ...latest, pointer }),
      jsonResponse({ models: [{ ...row, rolledBackFrom: [b, 'older'] }] }),
      jsonResponse({ models: [{ ...row, activation: [2, 1] }] }),
      jsonResponse({ ...latest, pointer })
    ]));
    await client.catalog();
    const saved = await client.latest('gfs');
    expect(saved.fromDevice).toBe(true);
    expect(saved.activation).toBeUndefined();
    expect(saved.rolledBackFrom).toBeUndefined();
    expect((await client.catalog())[0]?.activation).toBeUndefined();
    expect(client.isWithdrawn('gfs', b)).toBe(true);
    expect((await client.latest('gfs')).activation).toEqual([2, 1]);
    await client.catalog();
    expect(client.isWithdrawn('gfs', b)).toBe(false);
    expect(client.isWithdrawn('gfs', 'older')).toBe(true);
    expect(client.isWithdrawn('gfs', 'a')).toBe(true);
    // A conflicting target at equal order can only add exclusions.
    await client.catalog();
    await client.latest('gfs');
    expect(client.isWithdrawn('gfs', b)).toBe(true);
    expect(client.isWithdrawn('gfs', 'a')).toBe(true);
  });
  it('aborts on its deadline and preserves caller cancellation', async () => {
    let signal: AbortSignal | undefined;
    const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => { signal = init?.signal ?? undefined; return new Promise(() => {}); });
    const client = new ApiClient({ baseUrl: 'https://api.test', fetchImpl, requestTimeoutMs: 5 });
    await expect(client.latest('gfs')).rejects.toThrow('Request deadline exceeded'); expect(signal?.aborted).toBe(true);
    const abort = new AbortController(); abort.abort(new Error('changed selection'));
    await expect(client.latest('gfs', { signal: abort.signal })).rejects.toThrow('changed selection'); expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it('cancels oversized response streams before parsing', async () => {
    const cancel = vi.fn();
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(
      new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(1024 * 1024 + 1)); }, cancel }),
      { headers: { 'content-length': '12' } }
    ));
    const client = new ApiClient({ baseUrl: 'https://api.test', fetchImpl });
    await expect(client.latest('gfs')).rejects.toThrow('Response exceeds byte budget'); expect(cancel).toHaveBeenCalledTimes(1); expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('shared JSON preparation budget', () => {
  it('makes selected JSON progress when foreground responses compete for the processing floor', async () => {
    const MiB = 1024 * 1024, budget = createPreparationBudget(28 * MiB, { foregroundReserveBytes: 24 * MiB });
    const background = budget.reserve('background', 4 * MiB, 'background')!;
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const headers: Array<(response: Response) => void> = [];
    const fetchImpl = vi.fn<typeof fetch>((_input, init) => new Promise((resolve, reject) => {
      headers.push(resolve); init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
    }));
    const scheduler = createForecastRequestScheduler({ budget, fetchImpl });
    const client = apiWith(scheduler.fetch, { budget });
    const controllers = Array.from({ length: 24 }, () => new AbortController());
    const requests = controllers.map(controller => client.latest('gfs', { signal: controller.signal }));
    const outcomes = Promise.allSettled(requests);
    try {
      await waitFor(() => expect(scheduler.stats().active + scheduler.stats().queued).toBe(24));
      await waitFor(() => expect(headers.length).toBeGreaterThan(0));
      headers[0](new Response(new ReadableStream<Uint8Array>({ start(controller) { streams.push(controller); } })));
      streams[0].enqueue(new TextEncoder().encode(JSON.stringify(latestPayload()))); streams[0].close();
      expect((await requests[0]).manifest.buildId).toBe(FIXTURE_BUILD_ID);
    } finally {
      controllers.forEach(controller => controller.abort()); scheduler.dispose(); await outcomes; background.release();
    }
    expect(budget.used).toBe(0);
  });
  it('charges buffer, decoded text and parsed schema work, then releases transient leases', async () => {
    const encoded = new TextEncoder().encode(JSON.stringify(latestPayload()));
    const budget = createPreparationBudget(4 * 1024 * 1024);
    const snapshots: Readonly<Record<string, number>>[] = [];
    const reserve = budget.reserve.bind(budget);
    vi.spyOn(budget, 'reserve').mockImplementation((category, bytes) => {
      const lease = reserve(category, bytes); snapshots.push(budget.snapshot()); return lease;
    });
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(encoded, { headers: { 'content-length': String(encoded.length) } }));
    const scheduler = createForecastRequestScheduler({ fetchImpl, budget });
    const client = apiWith(scheduler.fetch, { budget });
    try {
      const build = await client.latest('gfs');
      expect(build.manifest.buildId).toBe(FIXTURE_BUILD_ID);
      expect(snapshots.some(snapshot => snapshot['json-buffer'] === encoded.length && snapshot.response === 1024)).toBe(true);
      expect(snapshots.some(snapshot => snapshot['json-buffer'] === encoded.length && snapshot['json-parsed'] === encoded.length * 16 && snapshot['json-text'] === encoded.length * 2)).toBe(true);
      expect(budget.used).toBe(0);
    } finally { scheduler.dispose(); }
  });

  it('fails under parse pressure without leaks and recovers after budget release', async () => {
    const encoded = new TextEncoder().encode(JSON.stringify(latestPayload()));
    const budget = createPreparationBudget(1024 * 1024 + encoded.length * 19), blocker = budget.reserve('other', 1)!;
    let response!: Response;
    const fetchImpl = vi.fn<typeof fetch>(async () => { response = new Response(encoded, { headers: { 'content-length': String(encoded.length) } }); return response; });
    const client = apiWith(fetchImpl, { budget });
    try {
      await expect(client.latest('gfs')).rejects.toThrow('JSON preparation budget exhausted');
      expect(response.body?.locked).toBe(false);
      expect(budget.snapshot()).toEqual({ other: 1 });
      blocker.release();
      expect((await client.latest('gfs')).manifest.buildId).toBe(FIXTURE_BUILD_ID);
      expect(budget.used).toBe(0);
    } finally { blocker.release(); }
  });

  it('releases growth and parse allocations on malformed data and schema rejection', async () => {
    const budget = createPreparationBudget(2 * 1024 * 1024);
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(`${' '.repeat(2000)}invalid`))
      .mockResolvedValueOnce(jsonResponse({ missing: true }));
    const client = new ApiClient({ baseUrl: 'https://api.test', fetchImpl, budget });
    await expect(client.latest('gfs')).rejects.toThrow('Response is not valid JSON');
    expect(budget.used).toBe(0);
    await expect(client.latest('gfs')).rejects.toThrow('does not match contract schema');
    expect(budget.used).toBe(0);
  });

  it('holds the reader allocation until asynchronous cancellation settles', async () => {
    const budget = createPreparationBudget(2 * 1024 * 1024);
    const { response, release } = slowCancelResponse(), controller = new AbortController();
    const client = new ApiClient({ baseUrl: 'https://api.test', fetchImpl: async () => response, budget });
    const pending = client.latest('gfs', { signal: controller.signal });
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    try {
      await waitFor(() => expect(budget.snapshot()).toEqual({ response: 1024 * 1024, 'json-buffer': 1024 }));
      controller.abort(); await rejected;
      expect(budget.snapshot()).toEqual({ response: 1024 * 1024, 'json-buffer': 1024 });
      release();
      await waitFor(() => expect(budget.used).toBe(0));
      expect(response.body?.locked).toBe(false);
    } finally { release(); }
  });

  it('bounds concurrent JSON buffers with shared transport reservations and recovers after cancellation', async () => {
    const budget = createPreparationBudget(4096);
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(new ReadableStream<Uint8Array>({ cancel() {} })));
    const scheduler = createForecastRequestScheduler({ budget, fetchImpl });
    const client = new ApiClient({ baseUrl: 'https://api.test', fetchImpl: scheduler.fetch, budget });
    const controllers = Array.from({ length: 3 }, () => new AbortController());
    const requests = controllers.slice(0, 2).map(controller => client.latest('gfs', { signal: controller.signal }));
    requests.forEach(request => void request.catch(() => {}));
    try {
      await waitFor(() => expect(budget.snapshot()).toEqual({ response: 2048, 'json-buffer': 2048 }));
      requests.push(client.latest('gfs', { signal: controllers[2].signal }));
      void requests[2].catch(() => {});
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(scheduler.stats()).toEqual({ active: 2, queued: 1 });
      controllers[0].abort();
      await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(budget.snapshot()).toEqual({ response: 2048, 'json-buffer': 2048 }));
    } finally {
      controllers.forEach(controller => controller.abort());
      await Promise.allSettled(requests); scheduler.dispose();
      await waitFor(() => expect(budget.used).toBe(0));
    }
  });
});

describe('request priority', () => {
  it('carries background priority to the scheduler and every JSON budget reservation', async () => {
    const budget = createPreparationBudget(4 * 1024 * 1024), priorities: string[] = [], inits: Array<RequestInit & { priority?: string }> = [];
    const reserve = budget.reserve.bind(budget);
    vi.spyOn(budget, 'reserve').mockImplementation((category, bytes, priority) => { priorities.push(priority ?? 'foreground'); return reserve(category, bytes, priority); });
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input).includes('/latest')) return jsonResponse(latestPayload());
      inits.push(init as RequestInit & { priority?: string });
      return jsonResponse({ type: 'urn:windy-av:not-found', title: 'missing' }, { status: 404 });
    });
    const client = apiWith(fetchImpl, { budget });
    const build = await client.latest('gfs');
    priorities.length = 0;
    await expect(client.samples(build, { points: [{ lat: 1, lon: 1 }], frames: [frames[0]!.id], layers: [layerIds[0]!], priority: 'background', now: Date.parse(created) })).rejects.toThrow('missing');
    expect(inits.map(init => init.priority)).toEqual(['low']);
    expect(priorities.length).toBeGreaterThan(0);
    expect(new Set(priorities)).toEqual(new Set(['background']));
  });

  it('lets foreground JSON proceed while background JSON waits on the foreground floor', async () => {
    const MiB = 1024 * 1024, budget = createPreparationBudget(4 * MiB, { foregroundReserveBytes: 3 * MiB });
    const started: string[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async input => { started.push(String(input)); return jsonResponse(latestPayload()); });
    const scheduler = createForecastRequestScheduler({ budget, fetchImpl });
    const held = budget.reserve('other', MiB, 'background')!;
    const client = apiWith(scheduler.fetch, { budget });
    const background = new AbortController();
    const waiting = client.catalog({ priority: 'background', signal: background.signal }).catch(() => 'aborted');
    await client.latest('gfs');
    expect(started.some(url => url.includes('/latest'))).toBe(true);
    expect(started.some(url => url.includes('/catalog'))).toBe(false);
    background.abort(); await waiting; held.release(); scheduler.dispose();
  });
  it('refuses a background body it could not parse before downloading it', async () => {
    const KiB = 1024, budget = createPreparationBudget(4096 * KiB, { foregroundReserveBytes: 3584 * KiB });
    let pulled = 0;
    const fetchImpl = vi.fn<typeof fetch>(async input => {
      if (String(input).includes('/latest')) return jsonResponse(latestPayload());
      const body = new ReadableStream<Uint8Array>({ pull(controller) { pulled++; controller.enqueue(new Uint8Array(1024)); } });
      return new Response(body, { headers: { 'content-type': 'application/json', 'content-length': String(64 * KiB) } });
    });
    const client = apiWith(fetchImpl, { budget });
    const build = await client.latest('gfs');
    pulled = 0;
    const request = { points: [{ lat: 1, lon: 1 }], frames: [frames[0]!.id], layers: [layerIds[0]!], now: Date.parse(created) };
    await expect(client.samples(build, { ...request, priority: 'background' })).rejects.toBeInstanceOf(ForecastCapacityError);
    expect(pulled).toBeLessThanOrEqual(1);
  });
});

it.each([429, 503])('honors Retry-After on %s including delays past requestTimeoutMs while retaining caller cancellation', async status => {
  vi.useFakeTimers();
  try {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('busy', { status, headers: { 'retry-after': '20' } })).mockResolvedValueOnce(jsonResponse(latestPayload()));
    const client = apiWith(fetchImpl, { retryDelayMs: 0, requestTimeoutMs: 5_000 });
    const result = client.latest('gfs');
    await vi.advanceTimersByTimeAsync(19_999);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toHaveProperty('manifest.buildId', FIXTURE_BUILD_ID);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    fetchImpl.mockReset().mockResolvedValue(new Response('busy', { status, headers: { 'retry-after': '3600' } }));
    const controller = new AbortController();
    const canceled = expect(client.latest('gfs', { signal: controller.signal })).rejects.toThrow('new hour');
    await vi.advanceTimersByTimeAsync(100);
    controller.abort(new Error('new hour'));
    await canceled;
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

describe('ApiClient.run', () => {
  it('pins the requested retained manifest without tile paths', async () => {
    const m = manifest(), fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(m)), api = apiWith(fetchImpl);
    const build = await api.run('gfs', m.buildId);
    expect(build.manifest.buildId).toBe(m.buildId);
    expect(build.retained).toBeUndefined();
    expect(build.templates).toEqual({});
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]![0]).toBe(`https://api.test/v1/models/gfs/runs/${m.buildId}`);
    await expect(apiWith(async () => jsonResponse({ ...m, method: null })).run('gfs', m.buildId)).rejects.toBeInstanceOf(InvalidApiResponseError);
    await expect(api.run('icon-eu', m.buildId)).rejects.toBeInstanceOf(InvalidApiResponseError);
    await expect(api.run('gfs', `${m.buildId}-other`)).rejects.toBeInstanceOf(InvalidApiResponseError);
  });

  it('keeps expired and unavailable linked runs unavailable', async () => {
    const m = manifest();
    await expect(apiWith(async () => jsonResponse(m), { now: () => Date.parse(m.expiresAt) }).run('gfs', m.buildId)).rejects.toBeInstanceOf(ExpiredBuildError);
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ title: 'not-found', detail: 'Run unavailable' }, { status: 404 }));
    await expect(apiWith(fetchImpl).run('gfs', m.buildId)).rejects.toThrow('Run unavailable');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('tells a gone run from a device without it', async () => {
    const m = manifest(), gone = (body: object) => apiWith(async () => Response.json(body, { status: 404 })).run('gfs', m.buildId).catch(isGoneRun);
    expect(await apiWith(async () => jsonResponse(m), { now: () => Date.parse(m.expiresAt) }).run('gfs', m.buildId).catch(isGoneRun)).toBe(true);
    expect(await gone({ type: 'urn:windy-av:not-retained', title: 'not-retained', detail: 'Build is expired or not retained', status: 404 })).toBe(true);
    // The service worker's offline answer keeps the link's run.
    expect(await gone({ type: 'urn:windy-av:unknown-resource', title: 'unknown-resource', detail: 'Not held on this device', status: 404 })).toBe(false);
  });
});

it.each([0.1, 0.9])('keeps jitter above the server recovery minimum (%s)', async random => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(random);
  try {
    const fetched: number[] = [], fetchImpl = vi.fn<typeof fetch>(async () => {
      fetched.push(Date.now());
      return fetched.length === 1 ? new Response(null, { status: 429, headers: { 'retry-after': '10' } }) : jsonResponse(latestPayload());
    });
    const result = apiWith(fetchImpl, { retryDelayMs: 1000 }).latest('gfs');
    await vi.advanceTimersByTimeAsync(11_000);
    await result;
    expect(fetched[1]! - fetched[0]!).toBe(10_000 + 1000 * random);
  } finally { vi.useRealTimers(); }
});

it.each([
  [404, 'missing'], [410, 'missing'], [408, 'unreachable'], [429, 'unreachable'], [500, 'unreachable'], [503, 'unreachable'], [400, null]
] as const)('reads HTTP %i as %s', async (status, kind) => {
  const client = apiWith(async () => new Response(null, { status }), { retryDelayMs: 0 });
  expect(failureKind(await client.latest('gfs').catch((error: unknown) => error))).toBe(kind);
});

it('reads a network failure as unreachable and an expired build as expired', () => {
  expect(failureKind(new TypeError('Failed to fetch'))).toBe('unreachable');
  expect(failureKind(new DOMException('Download stalled', 'TimeoutError'))).toBe('unreachable');
  expect(failureKind(new ExpiredBuildError('2026-01-01T00:00:00Z'))).toBe('expired');
  expect(failureKind(new Error('bad payload'))).toBeNull();
});

// Point routes against one hour on two 2×2 surfaces.
const buildId = FIXTURE_BUILD_ID;
const prefix = `builds/gfs/${buildId}`;
const hash = (char: string) => char.repeat(64);
const gridHash = hash('1');
const descriptors = createWholeDomainDescriptors(INDEXED_PRODUCT);

// One hour on two 2×2 surfaces, so a point's cells and profile records are known exactly.
const pointManifest: ManifestV5 = fixtureManifestV5({
  buildId, cycle: created, createdAt: created, expiresAt, descriptors, recipe: createRecipeIdentity(INDEXED_PRODUCT, hash('a')),
  frames: [{ id: 'h001', validTime: created, intervalStart: '2026-10-29T23:00:00.000Z', intervalEnd: created }],
  surfaces: [
    {
      id: 'fine', kind: 'fine', grid: { kind: 'regular-latlon', width: 2, height: 2, lon0: 0, lat0: 1, dx: 1, dy: -1, wrapLongitude: false, earthRadiusM: 6371229 }, gridHash,
      coverage: { id: 'fine-mask', hash: hash('c'), maskKey: `coverage/${hash('c')}/manifest.json`, maxZoom: 0, gridHash },
      layers: ['usable-lift-msl', 'usable-lift-agl'],
      samples: { format: 'frame-group-block-shards-v1', blockSize: 16, channelOrder: 'frame-then-layer', channelCount: 2, coverageHash: hash('c'), blockCount: 1, storedCells: 1, shards: [{ group: 0, firstFrame: 0, frameCount: 1, blockShard: 0, firstBlock: 0, blockCount: 1, storedCells: 1, bytes: 10, key: `${prefix}/surfaces/fine/samples/g0-b0.bin`, sha256: hash('d') }] },
      terrain: { dataId: hash('d'), key: `terrain/prepared/${hash('d')}/manifest.json`, sha256: hash('d'), verticalDatum: 'EGM2008', surface: 'DSM', gridHash, coverageHash: hash('c'), layoutVersion: 1 }
    },
    {
      id: 'native', kind: 'native', grid: { kind: 'regular-latlon', width: 2, height: 2, lon0: 0, lat0: 1, dx: 1, dy: -1, wrapLongitude: false, earthRadiusM: 6371229 }, gridHash,
      coverage: { id: 'native-mask', hash: hash('e'), maskKey: `coverage/${hash('e')}/manifest.json`, maxZoom: 0, gridHash },
      layers: ['precip-rate'],
      samples: { format: 'frame-group-block-shards-v1', blockSize: 16, channelOrder: 'frame-then-layer', channelCount: 1, coverageHash: hash('e'), blockCount: 1, storedCells: 1, shards: [{ group: 0, firstFrame: 0, frameCount: 1, blockShard: 0, firstBlock: 0, blockCount: 1, storedCells: 1, bytes: 5, key: `${prefix}/surfaces/native/samples/g0-b0.bin`, sha256: hash('f') }] }
    }
  ]
});
const pointLatest = () => fixtureLatest(pointManifest);

function nativeLatestPayload(includeTemplate = false) {
  const payload = pointLatest(), extended = structuredClone(pointManifest);
  const product = { ...INDEXED_PRODUCT, layers: [...INDEXED_PRODUCT.layers, 'thermal-velocity' as const] };
  extended.descriptors = createWholeDomainDescriptors(product);
  extended.layers.push('thermal-velocity');
  extended.method.id = [...new Set(extended.layers.map(layer => extended.descriptors.layers[layer].methodId))].join('+');
  const native = extended.surfaces.find(surface => surface.kind === 'native')!;
  native.layers.push('thermal-velocity'); native.samples.channelCount++;
  native.samples.shards[0].bytes *= 2;
  payload.manifest = manifestV5Schema.parse(extended);
  if (includeTemplate) payload.templates!['thermal-velocity'] = 'https://api.test/should-not-render/{frame}/{z}/{x}/{y}.webp';
  return payload;
}

function profileLatestPayload(frameCount = 1, levelCount = 3) {
  const payload = nativeLatestPayload(), extended = payload.manifest!;
  if (extended.version !== 5) throw new Error('Expected a v5 fixture');
  const first = extended.frames[0]!, archives = extended.artifacts, start = Date.parse(first.validTime);
  extended.frames = Array.from({ length: frameCount }, (_, index) => {
    const validTime = new Date(start + index * 3_600_000).toISOString();
    return { ...first, id: `h${String(index + 1).padStart(3, '0')}`, validTime, intervalStart: new Date(start + (index - 1) * 3_600_000).toISOString(), intervalEnd: validTime };
  });
  extended.mapFrameCount = Math.min(24, frameCount);
  extended.artifacts = extended.frames.slice(0, extended.mapFrameCount).flatMap(frame => archives.map(artifact => ({ ...artifact, frame: frame.id, tilesKey: `${prefix}/${artifact.layer}/${frame.id}.pmtiles` })));
  for (const surface of extended.surfaces) {
    const count = surface.kind === 'fine' ? extended.mapFrameCount : frameCount;
    surface.samples.channelCount *= count; surface.samples.shards[0].frameCount = count; surface.samples.shards[0].bytes *= count;
  }
  const native = extended.surfaces.find(surface => surface.kind === 'native')!;
  const recordBytes = profileRecordBytes(levelCount);
  native.profiles = {
    format: 'native-column-profile-v1', blockSize: 16, levelCount, recordBytes,
    coverageHash: native.coverage.hash, blockCount: 1, storedCells: 1,
    groups: Array.from({ length: Math.ceil(frameCount / 16) }, (_, group) => {
      const count = Math.min(16, frameCount - group * 16);
      return { firstFrame: group * 16, frameCount: count, shards: [{ firstBlock: 0, blockCount: 1, storedCells: 1, bytes: count * recordBytes, key: `${prefix}/surfaces/native/profiles/g${group}-b0.bin`, sha256: hash('a') }] };
    })
  };
  extended.tool = { ...extended.tool, profileDewpointReference: 'liquid-vapor-pressure' };
  payload.manifest = manifestV5Schema.parse(extended);
  return payload;
}

function profilePayload(): ProfileResponse {
  const pinned = profileLatestPayload().manifest!;
  return profileResponseSchema.parse({
    version: 1, model: 'gfs', buildId, cycle: created, createdAt: created, expiresAt, lat: 0.5, lon: 0.5,
    method: pinned.method, source: pinned.source, cell: { index: 2, lat: 0, lon: 0, surfaceId: 'native' },
    frames: pinned.frames.map(frame => ({ ...frame, layers: {
      'precip-rate': { value: 0, status: 'valid', support: 0, interpolated: false, surfaceId: 'native' },
      'thermal-velocity': { value: 0.5, status: 'valid', support: 0, interpolated: false, surfaceId: 'native' }
    }, profile: { modelTerrainM: 100, surfacePressureHpa: 990, status: 'valid', levels: [
      { pressureHpa: 975, heightM: 200, temperatureC: 20, dewPointC: 10, uWindMps: 2, vWindMps: -3, omegaPaS: null },
      { pressureHpa: 925, heightM: 700, temperatureC: 16, dewPointC: null, uWindMps: null, vWindMps: null, omegaPaS: -0.2 }
    ] }, derived: { ...deriveSoaringViews({}), mixedLayerLclM: null, effectiveCloudLimitM: null } }))
  });
}

function samplePayload() {
  return sampleResponseV5Schema.parse({
    version: 5, model: 'gfs', buildId, lat: 0.5, lon: 0.5, method: pointManifest.method, source: pointManifest.source, expiresAt,
    surfaces: pointManifest.surfaces.map(({ id, kind, layers, coverage }) => ({ id, kind, layers, coverage })),
    frames: pointManifest.frames.map(frame => ({ ...frame, layers: {
      'usable-lift-msl': { value: 310, status: 'valid', support: 4, interpolated: false, surfaceId: 'fine' },
      'usable-lift-agl': { value: 610, status: 'valid', support: 8, interpolated: false, surfaceId: 'fine' },
      'precip-rate': { value: 7, status: 'valid', support: 0, interpolated: false, surfaceId: 'native' }
    } }))
  });
}


interface ExtendedManifest {
  frames: Array<Record<string, unknown> & { id: string }>;
  layers: string[];
  method: { id: string; hash: string };
  source: ManifestV5['source'];
  descriptors: {
    layers: Record<string, { methodId: string } & Record<string, unknown>>;
    methods: Record<string, { id?: string; outputs: string[] } & Record<string, unknown>>;
  };
  surfaces: Array<{
    id: string; kind: string; layers: string[];
    coverage: { id: string; hash: string; maskKey: string; maxZoom: number; gridHash?: string };
    samples: { channelCount: number; storedCells: number; shards: Array<{ bytes: number }> };
  }>;
}

function appendScalar(source: { manifest?: unknown }, mode: 'shared' | 'own') {
  const payload = structuredClone(source) as { manifest: ExtendedManifest };
  const manifest = payload.manifest, id = 'visibility-m';
  const precipMethod = manifest.descriptors.layers['precip-rate']!.methodId;
  const methodId = mode === 'own' ? 'native-middle-cloud-v1' : precipMethod;
  if (mode === 'own') manifest.descriptors.methods[methodId] = { ...structuredClone(manifest.descriptors.methods[precipMethod]!), id: methodId, outputs: [id] };
  else manifest.descriptors.methods[precipMethod]!.outputs.push(id);
  manifest.descriptors.layers[id] = {
    ...structuredClone(manifest.descriptors.layers['precip-rate']!), id, label: 'Middle cloud', quantity: 'cloud-cover-middle', units: '%',
    methodId, delivery: 'samples-only', palette: undefined, definition: { version: 1, id: 'sample-middle-cloud-v1', kind: 'cloud-cover' }
  };
  manifest.layers.push(id);
  const native = manifest.surfaces.find(surface => surface.kind === 'native')!;
  native.layers.push(id);
  const channels = manifest.frames.length * native.layers.length;
  native.samples.channelCount = channels;
  native.samples.shards[0]!.bytes = native.samples.storedCells * channels * 5;
  manifest.method.id = [...new Set(manifest.layers.map(layer => manifest.descriptors.layers[layer]!.methodId))].join('+');
  return payload;
}

function extendedSample(manifest: ExtendedManifest, layers: readonly string[], point = { lat: 0.5, lon: 0.5 }, frames?: readonly string[]) {
  const selected = frames ? manifest.frames.filter(frame => frames.includes(frame.id)) : manifest.frames;
  return {
    version: 5 as const, model: 'gfs' as const, buildId, lat: point.lat, lon: point.lon, expiresAt,
    method: { ...manifest.method }, source: manifest.source,
    surfaces: manifest.surfaces.map(({ id, kind, layers: surfaceLayers, coverage }) => ({ id, kind, layers: [...surfaceLayers], coverage: { ...coverage } })),
    frames: selected.map(frame => ({ ...frame, layers: Object.fromEntries(layers.map(layer => [layer, {
      value: layer === 'precip-rate' ? 7 : 1, status: 'valid' as const, support: 0, interpolated: false,
      surfaceId: manifest.surfaces.find(surface => surface.layers.includes(layer))?.id ?? 'native'
    }])) }))
  };
}

function extendedProfile(manifest: ExtendedManifest) {
  const body = profilePayload();
  body.method = { ...manifest.method };
  for (const frame of body.frames) delete frame.layers['thermal-velocity'];
  return body;
}

function extendedFetch(payload: { manifest: ExtendedManifest }, profile?: ReturnType<typeof profilePayload>) {
  return vi.fn<typeof fetch>(async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/catalog')) return jsonResponse({ models: [{ model: 'gfs', available: true, surfaces: payload.manifest.surfaces.map(({ id, kind, layers, coverage }) => ({ id, kind, layers, coverage })) }] });
    if (url.pathname.endsWith('/latest')) return jsonResponse(payload);
    const layers = url.searchParams.get('layers')?.split(',') ?? [];
    const frame = url.searchParams.get('frame')?.split(',') ?? [];
    if (url.pathname.endsWith('/profile')) return jsonResponse(profile);
    const points = url.searchParams.get('points')?.split(';').map(pair => {
      const [lat, lon] = pair.split(',').map(Number);
      return { lat: lat!, lon: lon! };
    });
    if (points) return jsonResponse({ version: 1, model: 'gfs', buildId, expiresAt, points: points.map((point, index) => ({ index, sample: extendedSample(payload.manifest, layers, point, frame) })) });
    return jsonResponse(extendedSample(payload.manifest, layers, { lat: Number(url.searchParams.get('lat')), lon: Number(url.searchParams.get('lon')) }, frame));
  });
}

/** Answers `/latest` with `payload` and every other request with `body()`. */
const latestOr = (payload: unknown, body: () => unknown) => vi.fn<typeof fetch>(async input => jsonResponse(String(input).includes('/latest') ? payload : body()));
const request = { lat: 0.5, lon: 0.5, frames: ['h001'] as const, layers: ['precip-rate'] as const };
function client(payload: () => unknown = pointLatest) {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse(payload()));
  return { fetchImpl, client: apiWith(fetchImpl) };
}

describe('ApiClient v5 pinning', () => {
  it.each([false, true])('pins sample-only native channels without exposing their raster templates (%s)', async includeTemplate => {
    const { client: api } = client(() => nativeLatestPayload(includeTemplate));
    const build = await api.latest('gfs');
    expect(build.manifest.layers).toContain('thermal-velocity');
    expect(build.templates).not.toHaveProperty('thermal-velocity');
    expect(build.templates).toEqual({});
  });

  it.each(['shared', 'own'] as const)('samples a known field from a publication that appends a sample-only scalar (%s)', async mode => {
    const payload = appendScalar(mode === 'own' ? profileLatestPayload() : pointLatest(), mode);
    const profile = mode === 'own' ? extendedProfile(payload.manifest) : undefined;
    const fetchImpl = extendedFetch(payload, profile);
    const api = apiWith(fetchImpl);
    const catalog = await api.catalog();
    expect(JSON.stringify(catalog)).not.toContain('visibility-m');
    const build = await api.latest('gfs');
    expect(build.manifest.layers).toContain('precip-rate');
    expect(build.manifest.layers).not.toContain('visibility-m');
    expect(build.extraScalars?.[0]).toMatchObject({ id: 'visibility-m', surfaceId: 'native' });
    if (mode === 'own') {
      expect(build.publication?.method.id).toContain('native-middle-cloud-v1');
      expect(build.manifest.method.id).not.toContain('native-middle-cloud-v1');
    } else expect(build.publication?.method.id).toBe(build.manifest.method.id);
    expect((await api.sample(build, request)).frames[0]?.layers['precip-rate']).toMatchObject({ value: 7, surfaceId: 'native' });
    expect((await api.samples(build, { points: [{ lat: 0.5, lon: 0.5 }], frames: ['h001'], layers: ['precip-rate'] })).points[0]?.sample.frames[0]?.layers['precip-rate']?.value).toBe(7);
    expect((await api.fieldSeries(build, request)).frames.map(frame => frame.id)).toEqual(['h001']);
    if (mode === 'own') expect((await api.profile(build, request)).method.id).toBe(build.publication?.method.id);
    else expect((await api.pointSeries(build, { lat: 0.5, lon: 0.5 }).load('day')).frames[0]?.layers['precip-rate']?.status).toBe('valid');
    expect(fetchImpl.mock.calls.some(([input]) => String(input).includes('/sample'))).toBe(true);
  });

  it('rejects an extended sample whose published method, surfaces, or build differ', async () => {
    const payload = appendScalar(pointLatest(), 'own');
    let body = extendedSample(payload.manifest, ['precip-rate']);
    const api = apiWith(latestOr(payload, () => body)), build = await api.latest('gfs');
    const edits: [(sample: typeof body) => void, RegExp][] = [
      [sample => { sample.method = build.manifest.method; }, /method/], [sample => { sample.method = { ...sample.method, hash: hash('9') }; }, /method/],
      [sample => { sample.surfaces[0]!.coverage.maxZoom = 1; }, /surfaces/], [sample => { sample.buildId = 'other-build'; }, /pinned build/]
    ];
    for (const [edit, error] of edits) {
      body = extendedSample(payload.manifest, ['precip-rate']); edit(body);
      await expect(api.sample(build, request)).rejects.toThrow(error);
    }
    body = extendedSample(payload.manifest, ['precip-rate']);
    expect((await api.sample(build, request)).frames[0]?.layers['precip-rate']?.value).toBe(7);
  });

  it('rejects an extended publication whose original dimensions or method identity are wrong', async () => {
    const payload = appendScalar(pointLatest(), 'own');
    const api = apiWith(vi.fn(async () => jsonResponse(payload)));
    expect((await api.latest('gfs')).publication?.surfaces.find(surface => surface.kind === 'native')?.layers).toContain('visibility-m');
    const fine = payload.manifest.surfaces.find(surface => surface.kind === 'fine')!;
    fine.samples.channelCount = 999999;
    await expect(api.latest('gfs')).rejects.toBeInstanceOf(InvalidApiResponseError);
    fine.samples.channelCount = payload.manifest.frames.length * fine.layers.length;
    fine.samples.shards[0]!.bytes = -1;
    await expect(api.latest('gfs')).rejects.toBeInstanceOf(InvalidApiResponseError);
    fine.samples.shards[0]!.bytes = fine.samples.storedCells * fine.samples.channelCount * 5;
    const native = payload.manifest.surfaces.find(surface => surface.kind === 'native')!;
    native.samples.channelCount = 1;
    await expect(api.latest('gfs')).rejects.toBeInstanceOf(InvalidApiResponseError);
    native.samples.channelCount = payload.manifest.frames.length * native.layers.length;
    native.samples.shards[0]!.bytes = -1;
    await expect(api.latest('gfs')).rejects.toBeInstanceOf(InvalidApiResponseError);
  });

  it('rejects an extra descriptor or method that does not match its key', async () => {
    const cases = [
      (manifest: ExtendedManifest) => { manifest.descriptors.layers['visibility-m']!.id = 'visibility-km'; },
      (manifest: ExtendedManifest) => { manifest.descriptors.methods['native-middle-cloud-v1']!.outputs = []; },
      (manifest: ExtendedManifest) => { manifest.descriptors.methods['native-middle-cloud-v1']!.id = 'other-method'; },
      (manifest: ExtendedManifest) => { manifest.descriptors.methods['native-middle-cloud-v1'] = { outputs: ['visibility-m'] }; },
      (manifest: ExtendedManifest) => { manifest.descriptors.methods['native-middle-cloud-v1']!.outputs = ['precip-rate']; },
      (manifest: ExtendedManifest) => { manifest.method.id = `${manifest.method.id}+not-published`; }
    ];
    const shared = appendScalar(pointLatest(), 'shared');
    shared.manifest.method.id = `${shared.manifest.method.id}+bogus`;
    await expect(apiWith(vi.fn(async () => jsonResponse(shared))).latest('gfs')).rejects.toBeInstanceOf(InvalidApiResponseError);
    for (const mutate of cases) {
      const payload = appendScalar(pointLatest(), 'own');
      mutate(payload.manifest);
      await expect(apiWith(vi.fn(async () => jsonResponse(payload))).latest('gfs')).rejects.toBeInstanceOf(InvalidApiResponseError);
    }
  });

  it('rejects a sample whose extra-field layout differs from the pinned publication', async () => {
    const payload = appendScalar(pointLatest(), 'shared');
    let body = extendedSample(payload.manifest, ['precip-rate']);
    const api = apiWith(latestOr(payload, () => body)), build = await api.latest('gfs');
    const native = () => body.surfaces.find(surface => surface.kind === 'native')!;
    const fine = () => body.surfaces.find(surface => surface.kind === 'fine')!;
    native().layers.push('totally-unpublished-field');
    await expect(api.sample(build, request)).rejects.toThrow(/surfaces/);
    body = extendedSample(payload.manifest, ['precip-rate']);
    native().layers = native().layers.filter(id => id !== 'visibility-m');
    fine().layers.push('visibility-m');
    await expect(api.sample(build, request)).rejects.toThrow(/surfaces/);
    body = extendedSample(payload.manifest, ['precip-rate']);
    native().layers = native().layers.filter(id => id !== 'visibility-m');
    await expect(api.sample(build, request)).rejects.toThrow(/surfaces/);
    body = extendedSample(payload.manifest, ['precip-rate']);
    native().layers.push('visibility-m');
    await expect(api.sample(build, request)).rejects.toThrow(/surfaces/);
  });

  it('reports a malformed catalog or batch container without retrying', async () => {
    const catalogFetch = vi.fn<typeof fetch>(async () => jsonResponse({ models: [{ model: 'gfs', available: true, surfaces: { layers: ['precip-rate'] } }] }));
    await expect(apiWith(catalogFetch, { retryDelayMs: 0 }).catalog()).rejects.toBeInstanceOf(InvalidApiResponseError);
    expect(catalogFetch).toHaveBeenCalledTimes(1);
    const payload = appendScalar(pointLatest(), 'shared');
    const batchFetch = latestOr(payload, () => ({ points: [null] })), api = apiWith(batchFetch, { retryDelayMs: 0 });
    const build = await api.latest('gfs');
    await expect(api.samples(build, { points: [{ lat: 0.5, lon: 0.5 }], frames: ['h001'], layers: ['precip-rate'] })).rejects.toBeInstanceOf(InvalidApiResponseError);
    expect(batchFetch).toHaveBeenCalledTimes(2);
  });

  it('keeps the whole forecast of a build with no raster artifacts and no templates', async () => {
    const free = rasterFreeManifest(), { templates: _templates, ...latest } = fixtureLatest(free);
    const stored = JSON.parse(JSON.stringify(free)) as unknown;
    const fetchImpl = vi.fn<typeof fetch>(async input => jsonResponse(String(input).includes('/latest') ? latest : stored));
    const api = new ApiClient({ baseUrl: 'https://api.test', fetchImpl, now: () => Date.parse(free.createdAt) });
    for (const build of [await api.latest('gfs'), await api.run('gfs', free.buildId)]) {
      expect(build.manifest.artifacts).toEqual([]);
      expect(build.templates).toEqual({});
      expect(build.manifest.layers).toEqual(free.layers);
      expect(build.manifest.mapData).toEqual(free.mapData);
      expect(build.manifest.frames).toHaveLength(free.frames.length);
    }
  });

  it('pins native precipitation and fine lift in frame-group-block-shards-v1', async () => {
    const payload = pointLatest();
    const { client: api, fetchImpl } = client(() => payload);
    const build = await api.latest('gfs');
    expect(fetchImpl).toHaveBeenCalledWith('https://api.test/v1/models/gfs/latest?expand=manifest', expect.anything());
    expect(build.manifest.surfaces.every(surface => surface.samples.format === 'frame-group-block-shards-v1')).toBe(true);
    expect(build.templates).toEqual({});
    expect(build.templates).not.toHaveProperty('precip-rate');
    expect(build.expiresAtMs).toBe(Date.parse(expiresAt));
  });

  it('accepts a matching v5 sample and preserves surface ownership', async () => {
    const { fetchImpl, client: api } = client();
    fetchImpl.mockResolvedValueOnce(jsonResponse(samplePayload()));
    const build = await api.latest('gfs');
    const result = await api.sample(build, { lat: 0.5, lon: 0.5, frames: ['h001'], layers: ['usable-lift-msl', 'usable-lift-agl', 'precip-rate'] });
    expect(result.frames[0]!.layers['usable-lift-msl']).toMatchObject({ surfaceId: 'fine', value: 310 });
    expect(result.frames[0]!.layers['precip-rate']).toMatchObject({ surfaceId: 'native', value: 7 });
  });

  it('rejects a sample whose declared surfaces differ from the pinned build', async () => {
    const payload = samplePayload();
    if (payload.version !== 5) throw new Error('Expected a v5 sample payload');
    payload.surfaces[0]!.coverage.maxZoom = 1;
    const { fetchImpl, client: api } = client();
    fetchImpl.mockResolvedValueOnce(jsonResponse(payload));
    const build = await api.latest('gfs');
    await expect(api.sample(build, { lat: 0.5, lon: 0.5 })).rejects.toBeInstanceOf(InvalidApiResponseError);
  });

  it('rejects a sample using the native lift method instead of the pinned terrain-column method', async () => {
    const payload = samplePayload();
    payload.method.id = `${LIFT_METHOD.id}+${descriptors.layers['precip-rate'].methodId}`;
    const { fetchImpl, client: api } = client();
    fetchImpl.mockResolvedValueOnce(jsonResponse(payload));
    const build = await api.latest('gfs');
    await expect(api.sample(build, { lat: 0.5, lon: 0.5 })).rejects.toBeInstanceOf(InvalidApiResponseError);
  });

  it('rejects a legacy expanded manifest at the cutover boundary', async () => {
    const payload = pointLatest();
    const { client: api } = client(() => ({ ...payload, manifest: { ...pointManifest, version: 3 } }));
    await expect(api.latest('gfs')).rejects.toBeInstanceOf(InvalidApiResponseError);
  });
});

describe('ApiClient multi-point samples', () => {
  const points = [{ lat: 0.123456789, lon: 0.456789123 }, { lat: 0.5, lon: 0.5 }];
  function batch() {
    return { version: 1, model: 'gfs', buildId, expiresAt, points: points.map((point, index) => ({ index, sample: { ...samplePayload(), ...point } })) };
  }
  it('pins all point responses and preserves full coordinates and request order', async () => {
    const { fetchImpl, client: api } = client(); fetchImpl.mockResolvedValueOnce(jsonResponse(batch()));
    const build = await api.latest('gfs'), payload = await api.samples(build, { points });
    const url = new URL(String(fetchImpl.mock.calls[1][0]));
    expect(url.pathname).toBe(`/v1/models/gfs/runs/${buildId}/samples`);
    expect(url.searchParams.get('points')).toBe('0.123456789,0.456789123;0.5,0.5');
    expect(payload.points.map(({ sample }) => ({ lat: sample.lat, lon: sample.lon }))).toEqual(points);
  });
  it.each([
    ['wrong order', (payload: ReturnType<typeof batch>) => { payload.points.reverse(); }],
    ['wrong coordinate', (payload: ReturnType<typeof batch>) => { payload.points[0].sample.lat = 0; }],
    ['missing point', (payload: ReturnType<typeof batch>) => { payload.points.pop(); }],
    ['wrong source', (payload: ReturnType<typeof batch>) => { payload.points[0].sample.source.provenanceSha256 = hash('b'); }],
    ['wrong frame', (payload: ReturnType<typeof batch>) => { payload.points[0].sample.frames[0].intervalStart = created; }],
    ['wrong value', (payload: ReturnType<typeof batch>) => { payload.points[0].sample.frames[0].layers['precip-rate'].value = null; }],
  ] as const)('rejects %s through the same pinned sample validation', async (_name, edit) => {
    const body = batch(); edit(body);
    const { fetchImpl, client: api } = client(); fetchImpl.mockResolvedValueOnce(jsonResponse(body));
    await expect(api.samples(await api.latest('gfs'), { points })).rejects.toBeInstanceOf(InvalidApiResponseError);
  });
  it('accepts an echo the API rounded to three decimals and rejects one farther off', async () => {
    const rounded = batch(); Object.assign(rounded.points[0].sample, { lat: 0.123, lon: 0.457 });
    Object.assign(rounded.points[1].sample, { lat: 0.5005, lon: 0.4995 });
    const { fetchImpl, client: api } = client(), build = await api.latest('gfs');
    fetchImpl.mockResolvedValueOnce(jsonResponse(rounded));
    await expect(api.samples(build, { points })).resolves.toMatchObject({ points: [{ index: 0 }, { index: 1 }] });
    for (const edit of [{ lat: 0.5006 }, { lon: 0.4994 }]) {
      const far = batch(); Object.assign(far.points[1].sample, edit);
      fetchImpl.mockResolvedValueOnce(jsonResponse(far));
      await expect(api.samples(build, { points })).rejects.toBeInstanceOf(InvalidApiResponseError);
    }
  });
  it('checks aggregate value, point and coordinate limits before fetching', async () => {
    const { fetchImpl, client: api } = client(), build = await api.latest('gfs');
    await expect(api.samples(build, { points: [] })).rejects.toBeInstanceOf(RangeError);
    await expect(api.samples(build, { points: Array(65).fill(points[0]) })).rejects.toBeInstanceOf(RangeError);
    await expect(api.samples(build, { points: [{ lat: NaN, lon: 0 }] })).rejects.toBeInstanceOf(RangeError);
    build.manifest.descriptors.maxSampleValues = 5;
    await expect(api.samples(build, { points })).rejects.toBeInstanceOf(RangeError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

});

describe('ApiClient native profiles', () => {
  it('retries a model cell on the original URL only when the Worker rejects the query', async () => {
    const { fetchImpl, client: api } = client(profileLatestPayload), build = await api.latest('gfs');
    const request = { lat: 0.5, lon: 0.5, terrain: 'model' } as const;
    fetchImpl.mockResolvedValueOnce(jsonResponse({ title: 'invalid-query' }, { status: 400 }))
      .mockResolvedValueOnce(jsonResponse(profilePayload()));
    const cell = await api.profile(build, request);
    const [opted, legacy] = fetchImpl.mock.calls.slice(1).map(([url]) => String(url));
    expect(opted).toBe(`${legacy}&terrain=model`);
    expect(cell.frames[0]!.profile.modelTerrainM).toBe(100);
    fetchImpl.mockResolvedValueOnce(jsonResponse({ title: 'not-retained' }, { status: 404 }));
    await expect(api.profile(build, request)).rejects.toMatchObject({ code: 'not-retained' });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });
  it('accepts a profile echoed at the rounded point', async () => {
    const { fetchImpl, client: api } = client(() => profileLatestPayload()), build = await api.latest('gfs');
    fetchImpl.mockResolvedValueOnce(jsonResponse(profilePayload()));
    await expect(api.profile(build, { lat: 0.5004, lon: 0.4996 })).resolves.toMatchObject({ buildId });
    fetchImpl.mockResolvedValueOnce(jsonResponse(profilePayload()));
    await expect(api.profile(build, { lat: 0.5006, lon: 0.5 })).rejects.toBeInstanceOf(InvalidApiResponseError);
  });
  it('admits profile scalars independently of the scalar-sample value limit', async () => {
    const payload = profileLatestPayload(); payload.manifest!.descriptors.maxSampleValues = 1;
    const { fetchImpl, client: api } = client(() => payload); fetchImpl.mockResolvedValueOnce(jsonResponse(profilePayload()));
    await expect(api.profile(await api.latest('gfs'), { lat: 0.5, lon: 0.5 })).resolves.toMatchObject({ buildId });
    expect(estimateProfileResponseBytes(24, 30, 30)).toBeLessThan(MAX_POINT_RESPONSE_BYTES);
    expect(new TextEncoder().encode(JSON.stringify(profilePayload())).length).toBeLessThan(estimateProfileResponseBytes(1, 3, 2));
  });

  it('rejects oversized profile JSON selections before fetching data', async () => {
    const payload = profileLatestPayload(30, 256);
    const { fetchImpl, client: api } = client(() => payload);
    await expect(api.profile(await api.latest('gfs'), { lat: 0.5, lon: 0.5, frames: 'all' })).rejects.toThrow('Selected profile response exceeds byte budget');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('defaults extended v5 point products to one frame and checks explicit all selections', async () => {
    const latest = profileLatestPayload(144, 30), pinned = latest.manifest!;
    if (pinned.version !== 5) throw new Error('Expected a v5 fixture');
    const sample = samplePayload();
    if (sample.version !== 5) throw new Error('Expected a v5 sample');
    sample.method = pinned.method;
    sample.surfaces = pinned.surfaces.map(({ id, kind, layers, coverage }) => ({ id, kind, layers, coverage }));
    sample.frames[0]!.layers['thermal-velocity'] = profilePayload().frames[0]!.layers['thermal-velocity']!;
    const points = [{ lat: 0.5, lon: 0.5 }, { lat: 0.25, lon: 0.75 }];
    const batch = { version: 1, model: 'gfs', buildId, expiresAt,
      points: points.map((point, index) => ({ index, sample: { ...sample, ...point } })) };
    const { fetchImpl, client: api } = client(() => latest), build = await api.latest('gfs');
    fetchImpl.mockResolvedValueOnce(jsonResponse(sample)).mockResolvedValueOnce(jsonResponse(batch)).mockResolvedValueOnce(jsonResponse(profilePayload()));
    expect((await api.sample(build, points[0]!)).frames.map(frame => frame.id)).toEqual(['h001']);
    expect((await api.samples(build, { points })).points).toHaveLength(2);
    expect((await api.profile(build, points[0]!)).frames.map(frame => frame.id)).toEqual(['h001']);
    for (const [url] of fetchImpl.mock.calls.slice(1)) expect(new URL(String(url)).searchParams.get('frame')).toBe('h001');
    await expect(api.sample(build, { ...points[0]!, frames: 'all' })).rejects.toThrow('point/frame/layer');
    await expect(api.samples(build, { points, frames: 'all' })).rejects.toThrow('point/frame/layer');
    await expect(api.profile(build, { ...points[0]!, frames: 'all' })).rejects.toThrow('Selected profile response exceeds byte budget');
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('loads all native fields while preserving native model ground and missing profile values', async () => {
    const { fetchImpl, client: api } = client(profileLatestPayload); fetchImpl.mockResolvedValueOnce(jsonResponse(profilePayload()));
    const build = await api.latest('gfs'), payload = await api.profile(build, { lat: 0.5, lon: 0.5 });
    const url = new URL(String(fetchImpl.mock.calls[1][0]));
    expect(url.searchParams.get('layers')).toBe('precip-rate,thermal-velocity');
    expect(payload.frames[0].profile.modelTerrainM).toBe(100);
    expect(payload.frames[0].profile.levels[1].dewPointC).toBeNull();
    expect(payload.cell).toMatchObject({ index: 2, lat: 0, lon: 0, surfaceId: 'native' });
  });
  it('retains nullable interior rows and known measurements when model ground is unavailable', async () => {
    for (const missingGround of [false, true]) {
      const body = profilePayload(), profile = body.frames[0].profile;
      profile.levels.splice(1, 0, { pressureHpa: null, heightM: null, temperatureC: null,
        dewPointC: 5, uWindMps: 7, vWindMps: 8, omegaPaS: null });
      if (missingGround) { profile.modelTerrainM = null; profile.status = 'unavailable'; }
      const { fetchImpl, client: api } = client(profileLatestPayload); fetchImpl.mockResolvedValueOnce(jsonResponse(body));
      const result = await api.profile(await api.latest('gfs'), { lat: 0.5, lon: 0.5 });
      expect(result.frames[0].profile.levels).toHaveLength(3);
      expect(result.frames[0].profile.levels[1]).toMatchObject({ heightM: null, temperatureC: null, uWindMps: 7 });
      expect(result.frames[0].profile.modelTerrainM).toBe(missingGround ? null : 100);
    }
  });
  it.each([
    ['wrong build', (payload: ProfileResponse) => { payload.buildId = 'other'; }],
    ['wrong cycle', (payload: ProfileResponse) => { payload.cycle = expiresAt; }],
    ['wrong generation time', (payload: ProfileResponse) => { payload.createdAt = expiresAt; }],
    ['wrong coordinate', (payload: ProfileResponse) => { payload.lat = 0; }],
    ['wrong source', (payload: ProfileResponse) => { payload.source.provenanceSha256 = hash('b'); }],
    ['wrong cell index', (payload: ProfileResponse) => { payload.cell!.index = 4; }],
    ['wrong cell coordinate', (payload: ProfileResponse) => { payload.cell!.lon = 0.1; }],
    ['wrong cell surface', (payload: ProfileResponse) => { payload.cell!.surfaceId = 'fine'; }],
    ['wrong frame selection', (payload: ProfileResponse) => { payload.frames[0].id = 'other'; }],
    ['wrong native ownership', (payload: ProfileResponse) => { payload.frames[0].layers['thermal-velocity'].surfaceId = 'fine'; }],
    ['invalid flags', (payload: ProfileResponse) => { payload.frames[0].layers['thermal-velocity'].support = 256; }],
    ['interpolated values', (payload: ProfileResponse) => { payload.frames[0].layers['thermal-velocity'].interpolated = true; }],
    ['inconsistent coverage', (payload: ProfileResponse) => { payload.cell = null; }],
    ['invalid scalar missingness', (payload: ProfileResponse) => { payload.frames[0].layers['precip-rate'].value = null; }],
    ['invalid vertical order', (payload: ProfileResponse) => { payload.frames[0].profile.levels.reverse(); }],
    ['invalid known height across a gap', (payload: ProfileResponse) => {
      const levels = payload.frames[0].profile.levels;
      levels.splice(1, 0, { ...levels[0], pressureHpa: null, heightM: null, temperatureC: null });
      levels[2].heightM = 150;
    }],
    ['invalid known pressure across a gap', (payload: ProfileResponse) => {
      const levels = payload.frames[0].profile.levels;
      levels.splice(1, 0, { ...levels[0], pressureHpa: null, heightM: null, temperatureC: null });
      levels[2].pressureHpa = 980;
    }],
  ] as const)('rejects %s', async (_name, edit) => {
    const body = profilePayload(); edit(body);
    const { fetchImpl, client: api } = client(profileLatestPayload); fetchImpl.mockResolvedValueOnce(jsonResponse(body));
    await expect(api.profile(await api.latest('gfs'), { lat: 0.5, lon: 0.5 })).rejects.toBeInstanceOf(InvalidApiResponseError);
  });
  it('validates a selected subset and refuses fine fields or unsupported profiles before a request', async () => {
    const body = profilePayload(); delete body.frames[0].layers['precip-rate'];
    const { fetchImpl, client: api } = client(profileLatestPayload); fetchImpl.mockResolvedValueOnce(jsonResponse(body));
    const build = await api.latest('gfs');
    await expect(api.profile(build, { lat: 0.5, lon: 0.5, frames: ['h001'], layers: ['thermal-velocity'] })).resolves.toMatchObject({ buildId });
    await expect(api.profile(build, { lat: 0.5, lon: 0.5, layers: ['usable-lift-msl'] })).rejects.toBeInstanceOf(RangeError);
    await expect(api.profile({ ...build, manifest: pointManifest }, { lat: 0.5, lon: 0.5 })).rejects.toBeInstanceOf(RangeError);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it('cancels a batch point request through AbortSignal', async () => {
    const { client: api } = client(profileLatestPayload), build = await api.latest('gfs');
    const controller = new AbortController(); controller.abort(new Error('superseded'));
    await expect(api.samples(build, { points: [{ lat: 0, lon: 0 }], signal: controller.signal, now: Date.parse(created) })).rejects.toThrow('superseded');
  });
});

describe('ApiClient.routePack', () => {
  function encodeDayPack(
    build: ReturnType<typeof fixturePointBuild>,
    block: readonly [number, number],
    frames: readonly string[],
    rainByFrame: Readonly<Record<string, number>> = {},
    overrides: Partial<RoutePack> = {}
  ): Uint8Array<ArrayBuffer> {
    const layout = routePackLayout(build.manifest)!;
    const [columns, rows] = routePackCells(layout.grid, block);
    const cols = overrides.columns ?? columns, rs = overrides.rows ?? rows;
    const cells = cols * rs, count = frames.length * cells;
    const values = new Int16Array(count * 2), flags = new Uint8Array(count * 2);
    // Layer 0: usable-lift-msl = 2000 m; Layer 1: precip-rate (scale 10).
    values.fill(2000, 0, count);
    frames.forEach((id, f) => {
      const rain = Math.round((rainByFrame[id] ?? 0) * 10);
      values.fill(rain, count + f * cells, count + (f + 1) * cells);
    });
    return encodeRoutePack({
      version: 2, buildId: build.manifest.buildId, block, columns: cols, rows: rs, frames,
      layers: ['usable-lift-msl', 'precip-rate'], scales: [1, 10], values, flags, ...overrides
    }) as Uint8Array<ArrayBuffer>;
  }

  it('rejects an equal-length day swap at the client boundary, keeps it out of RouteForecast cache, and admits a valid retry', async () => {
    const build = fixturePointBuild(), block: [number, number] = [90, 45];
    const layout = routePackLayout(build.manifest)!;
    const day1 = layout.days[1]!, day2 = layout.days[2]!;
    expect([day1[0], day1.length, day2[0], day2.length]).toEqual(['f003', 24, 'f027', 24]);

    let serveDay2 = true;
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(
      serveDay2 ? encodeDayPack(build, block, day2, { f027: 0 }) : encodeDayPack(build, block, day1, { f003: 10 })
    ));
    const api = apiWith(fetchImpl, { now: () => Date.parse(build.manifest.createdAt), retryDelayMs: 0 });
    await expect(api.routePack(build, block, 1)).rejects.toBeInstanceOf(InvalidApiResponseError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const forecast = new RouteForecast(api);
    const sample = { lat: 0, lon: 0, frame: 'f003', atM: 0, etaMs: Date.parse(build.manifest.frames[2]!.validTime), leg: 0 };
    const lost = new Set<string>();
    const [bad] = await forecast.read(build, [sample], new AbortController().signal, 'foreground', undefined, lost);
    expect(bad).toBeNull();
    expect(lost.has('90,45,1')).toBe(true);
    // Bad pack never enters the success cache: without `lost`, readIfLoaded misses rather than returning a cached value.
    expect(forecast.readIfLoaded(build, sample)).toEqual({ hit: false });

    serveDay2 = false;
    const [good] = await forecast.read(build, [sample], new AbortController().signal);
    expect(good).toMatchObject({ covered: true, liftMslM: 2000, precipMmHr: 10 });
    expect(routePackLayout(build.manifest)).toBe(layout);
  });

  it('rejects shifted, reordered, wrong-build, wrong-block, wrong-edge-dimension, and out-of-range-day packs', async () => {
    const build = fixturePointBuild(), block: [number, number] = [90, 45];
    const layout = routePackLayout(build.manifest)!;
    const day1 = layout.days[1]!, day2 = layout.days[2]!;
    const shifted = [...day1.slice(1), day2[0]!];
    const reordered = [day1[1]!, day1[0]!, ...day1.slice(2)];
    const southEdge: [number, number] = [90, 90];
    expect(routePackCells(layout.grid, southEdge)).toEqual([16, 1]);

    const cases: Array<[string, [number, number], number, Uint8Array<ArrayBuffer>, HeadersInit?]> = [
      ['shifted frames', block, 1, encodeDayPack(build, block, shifted)],
      ['reordered frames', block, 1, encodeDayPack(build, block, reordered)],
      ['wrong build', block, 1, encodeDayPack(build, block, day1, {}, { buildId: 'other-build' }), { 'x-av-device': '1' }],
      ['wrong block', block, 1, encodeDayPack(build, [91, 45], day1)],
      ['unclipped south edge', southEdge, 1, encodeDayPack(build, southEdge, day1, {}, { columns: 16, rows: 16 })],
      ['out-of-range high day', block, layout.days.length, encodeDayPack(build, block, day1)],
      ['out-of-range negative day', block, -1, encodeDayPack(build, block, day1)],
      ['version 1 from the network', block, 1, encodeDayPack(build, block, day1, {}, { version: 1 })],
      ['version 1 from the device', block, 1, encodeDayPack(build, block, day1, {}, { version: 1 }), { 'x-av-device': '1' }]
    ];
    for (const [label, askedBlock, askedDay, body, headers] of cases) {
      const fetchImpl = vi.fn<typeof fetch>(async () => new Response(body, { headers }));
      const api = apiWith(fetchImpl, { now: () => Date.parse(build.manifest.createdAt), retryDelayMs: 0 });
      await expect(api.routePack(build, askedBlock, askedDay), label).rejects.toBeInstanceOf(InvalidApiResponseError);
      expect(fetchImpl, label).toHaveBeenCalledTimes(1);
    }

    // Valid clipped south-edge pack (16 × 1) is admitted.
    const edgeApi = apiWith(async () => new Response(encodeDayPack(build, southEdge, day1)), { now: () => Date.parse(build.manifest.createdAt) });
    expect(await edgeApi.routePack(build, southEdge, 1)).toMatchObject({ block: southEdge, columns: 16, rows: 1, frames: day1 });
  });

  it('validates day rollover across local midnight tied to the grid, asks for version 2 only, and preserves cancellation', async () => {
    // Non-wrapping regional grid centred at 15°E (+1h solar offset): 03:00 local solar is 02:00 UTC.
    const regional = fixturePointBuild({
      frameHours: Array.from({ length: 30 }, (_, i) => i + 22),
      mapFrameCount: 30
    });
    const grid = { kind: 'regular-latlon' as const, lon0: 10, lat0: 48, dx: 0.5, dy: -0.5, width: 21, height: 11, wrapLongitude: false, earthRadiusM: 6371229 };
    for (const surface of regional.manifest.surfaces) surface.grid = grid;
    const layout = routePackLayout(regional.manifest)!;
    // Cycle 00:00Z + 22h = 22:00Z (23:00 local) through 01:00Z (02:00 local) stay in day 0 across local midnight; 02:00Z (03:00 local) rolls to day 1.
    expect(layout.days[0]).toEqual(['f022', 'f023', 'f024', 'f025']);
    expect(layout.days[1]![0]).toBe('f026');
    const edgeBlock: [number, number] = [1, 0]; // 5 × 11 clipped edge
    expect(routePackCells(grid, edgeBlock)).toEqual([5, 11]);

    // Wrong midnight-split frames are rejected; exact local-solar day 0 is accepted.
    const badSplit = apiWith(async () => new Response(encodeDayPack(regional, edgeBlock, ['f022', 'f023'])), { now: () => Date.parse(regional.manifest.createdAt) });
    await expect(badSplit.routePack(regional, edgeBlock, 0)).rejects.toBeInstanceOf(InvalidApiResponseError);

    // An API that refuses the version is an error, not a request for another version.
    const refusing = vi.fn<typeof fetch>(async () => Response.json({ title: 'invalid-query', detail: 'Unknown query parameter: version' }, { status: 400 }));
    await expect(apiWith(refusing, { now: () => Date.parse(regional.manifest.createdAt), retryDelayMs: 0 }).routePack(regional, edgeBlock, 0)).rejects.toMatchObject({ status: 400 });
    expect(refusing).toHaveBeenCalledTimes(1);
    expect(await apiWith(async () => new Response(encodeDayPack(regional, edgeBlock, layout.days[0]!)), { now: () => Date.parse(regional.manifest.createdAt) })
      .routePack(regional, edgeBlock, 0)).toMatchObject({ version: 2, columns: 5, rows: 11, frames: layout.days[0] });

    // Transport cancellation stays intact.
    const cancelApi = apiWith(async (_url, init) => untilAbort(init), { now: () => Date.parse(regional.manifest.createdAt) });
    const controller = new AbortController();
    const pending = cancelApi.routePack(regional, edgeBlock, 0, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(routePackLayout(regional.manifest)).toBe(layout);
  });
});
