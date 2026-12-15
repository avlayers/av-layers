import { describe, expect, it, vi } from 'vitest';
import type { latestV5Schema } from '@av/contracts/publication';
import { ApiClient, ExpiredBuildError, failureKind, ForecastCapacityError, InvalidApiResponseError, isGoneRun } from './index';

type LatestPayload = ReturnType<typeof latestV5Schema.parse>;
import { FIXTURE_BUILD_ID, fixtureManifestV5, fixtureLatest } from '../../../tests/forecast-fixture';
import { createPreparationBudget } from './client-preparation-budget';
import { createForecastRequestScheduler } from './client-request-scheduler';
import { fetchInOrder, jsonResponse, slowCancelResponse, untilAbort } from '../../../tests/client-fetch';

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

describe('ApiClient.latest', () => {
  it('fetches one expanded manifest and pins the returned build', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(latestPayload()));
    const client = new ApiClient({ baseUrl: 'https://api.test/', fetchImpl, now: () => Date.parse(created) });
    const build = await client.latest('gfs');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe('https://api.test/v1/models/gfs/latest?expand=manifest');
    expect(build.manifest.buildId).toBe(FIXTURE_BUILD_ID);
    expect(build.templates['usable-lift-msl']).toContain('/usable-lift-msl/{frame}/{z}/{x}/{y}.webp');
    expect(build.manifest.surfaces).toEqual(manifest().surfaces);
    expect(build.expiresAtMs).toBe(Date.parse(expiresAt));
    expect(build.retained).toEqual(latestPayload().pointer.retained);
  });

  it('preserves forecast-horizon metadata without rejecting retained historical forecasts', async () => {
    const payload = latestPayload();
    payload.manifest!.expiresAt = '2026-11-06T00:00:00.000Z';
    payload.pointer.retained[0]!.expiresAt = payload.manifest!.expiresAt;
    payload.freshness = { ageSeconds: 90000, expiresAt: payload.manifest!.expiresAt, cycle: created,
      latestValidTime: frames.at(-1)!.validTime, horizonExhausted: true, horizonRemainingSeconds: 0 };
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
      fetchImpl: (async () => jsonResponse({ type: 'urn:windy-av:not-retained', title: 'not-retained', detail: 'expired', status: 404 }, { status: 404 })) as typeof fetch
    });
    await expect(client.latest('gfs')).rejects.toMatchObject({ status: 404, code: 'not-retained', message: 'expired' });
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
  it('preserves rolledBackFrom on latest builds when the pointer reports a rollback', async () => {
    const displaced = '20261101T120000Z-00000000-0000-4000-8000-000000000099';
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ ...latestPayload(), pointer: { ...latestPayload().pointer, rolledBackFrom: [displaced] } }))
      .mockResolvedValueOnce(jsonResponse(latestPayload()));
    const client = new ApiClient({ baseUrl: 'https://api.test', fetchImpl, now: () => Date.parse(created), retryDelayMs: 0 });
    expect((await client.latest('gfs')).rolledBackFrom).toEqual([displaced]);
    expect((await client.latest('gfs')).rolledBackFrom).toBeUndefined();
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
      await vi.waitFor(() => expect(scheduler.stats().active + scheduler.stats().queued).toBe(24));
      await vi.waitFor(() => expect(headers.length).toBeGreaterThan(0));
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
      await vi.waitFor(() => expect(budget.snapshot()).toEqual({ response: 1024 * 1024, 'json-buffer': 1024 }));
      controller.abort(); await rejected;
      expect(budget.snapshot()).toEqual({ response: 1024 * 1024, 'json-buffer': 1024 });
      release();
      await vi.waitFor(() => expect(budget.used).toBe(0));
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
      await vi.waitFor(() => expect(budget.snapshot()).toEqual({ response: 2048, 'json-buffer': 2048 }));
      requests.push(client.latest('gfs', { signal: controllers[2].signal }));
      void requests[2].catch(() => {});
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(scheduler.stats()).toEqual({ active: 2, queued: 1 });
      controllers[0].abort();
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(3));
      await vi.waitFor(() => expect(budget.snapshot()).toEqual({ response: 2048, 'json-buffer': 2048 }));
    } finally {
      controllers.forEach(controller => controller.abort());
      await Promise.allSettled(requests); scheduler.dispose();
      await vi.waitFor(() => expect(budget.used).toBe(0));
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
  it('pins the requested retained manifest with immutable tile paths', async () => {
    const m = manifest(), fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(m)), api = apiWith(fetchImpl);
    const build = await api.run('gfs', m.buildId);
    expect(build.manifest.buildId).toBe(m.buildId);
    expect(build.retained).toBeUndefined();
    expect(build.templates['usable-lift-msl']).toBe(`https://api.test/tiles/gfs/${m.buildId}/usable-lift-msl/{frame}/{z}/{x}/{y}.webp`);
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
  expect(failureKind(new ExpiredBuildError('2026-01-01T00:00:00Z'))).toBe('expired');
  expect(failureKind(new Error('bad payload'))).toBeNull();
});
