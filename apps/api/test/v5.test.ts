import { waitFor } from '~tests/wait-for.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canonicalGridJson, gridSchema, manifestV5Schema, gridToGeographic, MAX_NATIVE_ZOOM, MAX_SAMPLE_RANGE_BYTES, PRECIPITATION_ALL_HOURS_METHOD, sampleResponseV5Schema } from '@av/contracts';
import { ApiClient } from '@av/client';
import { coverageMemory, resolveSparseCoverage } from '../src/coverage';
import { inFlightAllocationBytes } from '../src/resources';
import { apiRequest, bodyOf, encodeJson, gate, rangeCalls, sha256Hex, storeManifest, waitContext, workerEnv, wrapGet } from './api-env';
import { NOW, commonPoint, createV5Fixture, createGroupedV5Fixture, finePoint, nativePoint } from './v5-fixture';

type Cell = { value: number | null; status: string; support: number; interpolated: boolean; surfaceId: string };
type V5Body = {
  version: 5;
  surfaces: { id: string; kind: 'native' | 'fine'; layers: string[]; coverage: { id: string; maxZoom: number } }[];
  frames: { id: string; layers: Record<string, Cell> }[];
};
type Fixture = ReturnType<typeof createV5Fixture>;
const groupedFixture = () => createGroupedV5Fixture({ groups: [[1], [2, 3], [4], [5], [6]] });
const commonSample = (fixture: Fixture, query = '&layers=usable-lift-msl') =>
  `/v1/models/gfs/runs/${fixture.buildId}/sample?lat=${commonPoint.lat}&lon=${commonPoint.lon}${query}`;
/** Fetches through the fixture app with an abort signal; background work goes to `owners`. */
const fetchSignal = (fixture: Fixture, owners: ReturnType<typeof waitContext>, path: string, signal?: AbortSignal) =>
  fixture.app.fetch(apiRequest(path, { signal }), workerEnv(fixture.bucket), owners.ctx);
/** Holds each matching object body on its first pull until `release()`; `fail` errors the body instead of returning bytes. */
function holdBodies(fixture: Fixture, match: (key: string, range: boolean) => boolean, fail = false) {
  const hold = gate();
  let pulls = 0;
  wrapGet(fixture.get, (object, key, options) => {
    if (!object || !match(key, Boolean(options?.range && object.range))) return object;
    const reader = object.body.getReader();
    return { ...object, body: new ReadableStream<Uint8Array>({ async pull(controller) {
      pulls++; hold.open(); await hold.released;
      if (fail) { controller.error(new Error('range failed')); return; }
      const chunk = await reader.read();
      if (!chunk.done) controller.enqueue(chunk.value);
      controller.close();
    } }) };
  });
  return { ...hold, pulls: () => pulls };
}
const memory = (fixture: Fixture) => coverageMemory(fixture.bucket);
const expectDrained = (fixture: Fixture) => {
  expect(memory(fixture).leaseRefs).toBe(0);
  expect(memory(fixture).leasedBytes).toBe(0);
  expect(inFlightAllocationBytes()).toBe(0);
};
const cell = async (response: Response, layer: string) => (await response.json() as V5Body).frames[0]!.layers[layer]!;

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

describe('API v5 metadata', () => {
  it.each([false, true])('admits reordered descriptor records while retaining array identity, modified=%s', async modified => {
    const fixture = createV5Fixture(), { descriptors } = fixture.manifest;
    const reverse = <T>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).reverse());
    descriptors.layers = reverse(descriptors.layers);
    descriptors.methods = reverse(descriptors.methods);
    for (const method of Object.values(descriptors.methods)) method.parameters = reverse(method.parameters);
    // Palette colours keep their order, so reversing them is a real change.
    if (modified) descriptors.palettes[0]!.colors.reverse();
    storeManifest(fixture);
    const result = await fixture.request('/v1/models/gfs/latest');
    expect(result.status, await result.clone().text()).toBe(modified ? 503 : 200);
    if (modified) expect(await result.json()).toMatchObject({ title: 'publication-invalid' });
    else await result.body?.cancel();
  });

  it.each(['success', 'failure', 'both-abort'] as const)('cancels coalesced samples while a shared range settles: %s', async outcome => {
    const fixture = createV5Fixture(), hold = holdBodies(fixture, (_key, range) => range, outcome === 'failure');
    const abort = new AbortController(), abortSecond = new AbortController(), owners = waitContext();
    const first = fetchSignal(fixture, owners, commonSample(fixture), abort.signal);
    const second = fetchSignal(fixture, owners, commonSample(fixture), abortSecond.signal);
    await hold.opened;
    await waitFor(() => expect(memory(fixture).leaseRefs).toBe(2));
    abort.abort();
    expect((await first).status).toBe(499);
    expect(memory(fixture).leaseRefs).toBe(1);
    expect(inFlightAllocationBytes()).toBeGreaterThan(0);
    expect(hold.pulls()).toBe(1);
    if (outcome === 'both-abort') {
      abortSecond.abort();
      expect((await second).status).toBe(499);
      expect(memory(fixture).leaseRefs).toBe(0);
      expect(memory(fixture).leasedBytes).toBe(0);
      expect(inFlightAllocationBytes()).toBeGreaterThan(0);
    }
    hold.release();
    const result = await second;
    expect(result.status).toBe(outcome === 'both-abort' ? 499 : outcome === 'success' ? 200 : 503);
    await result.body?.cancel();
    await owners.settle();
    expect(hold.pulls()).toBe(1);
    expect(rangeCalls(fixture.get)).toHaveLength(1);
    expectDrained(fixture);
  });
  it('keeps a shared cold sparse load admitted after its first waiter aborts', async () => {
    const fixture = createV5Fixture(), hold = holdBodies(fixture, key => key.endsWith('/sparse.bin'));
    const abort = new AbortController(), owners = waitContext();
    const first = fetchSignal(fixture, owners, commonSample(fixture), abort.signal), second = fetchSignal(fixture, owners, commonSample(fixture));
    await hold.opened;
    await waitFor(() => expect(memory(fixture).leaseRefs).toBe(2));
    const before = memory(fixture).leasedBytes;
    abort.abort();
    expect((await first).status).toBe(499);
    expect(memory(fixture).leaseRefs).toBe(1);
    expect(memory(fixture).leasedBytes).toBe(before);
    expect(inFlightAllocationBytes()).toBeGreaterThanOrEqual(before);
    hold.release();
    const result = await second;
    expect(result.status).toBe(200);
    await result.body?.cancel();
    await owners.settle();
    expect(fixture.get.mock.calls.filter(([key]) => key.endsWith('/sparse.bin'))).toHaveLength(1);
    expectDrained(fixture);
  });
  it('retains a cold-load reservation after its only waiter aborts', async () => {
    const fixture = createV5Fixture(), hold = holdBodies(fixture, key => key.endsWith('/sparse.bin'));
    const abort = new AbortController(), owners = waitContext(), response = fetchSignal(fixture, owners, commonSample(fixture), abort.signal);
    await hold.opened;
    const reserved = memory(fixture).leasedBytes;
    expect(reserved).toBeGreaterThan(0);
    abort.abort();
    const cancelled = await response;
    expect(cancelled.status).toBe(499);
    await cancelled.body?.cancel();
    expect(memory(fixture).leaseRefs).toBe(0);
    expect(memory(fixture).leasedBytes).toBe(reserved);
    expect(inFlightAllocationBytes()).toBeGreaterThanOrEqual(reserved);
    hold.release();
    await owners.settle();
    expect(memory(fixture).leasedBytes).toBe(0);
    expect(inFlightAllocationBytes()).toBe(0);
  });
  it('documents the coverage fields returned in v5 catalog surfaces', async () => {
    const fixture = createV5Fixture();
    const catalog = await (await fixture.request('/v1/catalog')).json() as { models: { surfaces: unknown }[] };
    const surfaces = sampleResponseV5Schema.shape.surfaces.parse(catalog.models[0]!.surfaces);
    type Schema = { properties: Record<string, Schema>; items: Schema; required: string[]; type: string; pattern: string };
    const spec = await (await fixture.request('/openapi.json')).json() as { paths: Record<string, { get: { responses: Record<string, { content: Record<string, { schema: Schema }> }> } }> };
    const models = spec.paths['/v1/catalog']!.get.responses[200]!.content['application/json']!.schema.properties.models!;
    const schema = models.items.properties.surfaces!.items.properties.coverage!;
    expect(schema.required).toContain('gridHash');
    expect(schema.properties.gridHash).toMatchObject({ type: 'string', pattern: '^[a-f0-9]{64}$' });
    for (const surface of surfaces) {
      expect(Object.keys(surface.coverage).sort()).toEqual(Object.keys(schema.properties).sort());
      expect(surface.coverage.gridHash).toMatch(new RegExp(schema.properties.gridHash!.pattern!));
      expect(schema.required.every(key => key in surface.coverage)).toBe(true);
    }
  });
  it('lists frames past the map as the catalog row\'s outlookFrames, and leaves it out without any', async () => {
    const row = async (fixture: ReturnType<typeof createV5Fixture>) => (await (await fixture.request('/v1/catalog')).json() as { models: Record<string, unknown>[] }).models[0]!;
    expect(await row(createV5Fixture({ frameHours: [1, 2, 3], mapFrameCount: 2 }))).toMatchObject({ model: 'gfs', outlookFrames: 1 });
    expect(await row(createV5Fixture())).not.toHaveProperty('outlookFrames');
  });
  it('releases coverage when a sample range fails', async () => {
    const fixture = createV5Fixture();
    wrapGet(fixture.get, (object, _key, options) => { if (options?.range) throw new Error('range failed'); return object; });
    expect((await fixture.sample(commonPoint.lat, commonPoint.lon)).status).toBe(503);
    expect(memory(fixture).leasedBytes).toBe(0);
  });
  it('releases coverage after a cancelled request and delayed range failure', async () => {
    const fixture = createV5Fixture(), hold = gate(), original = fixture.get.getMockImplementation()!;
    fixture.get.mockImplementation(async (key, options) => {
      if (options?.range) { hold.open(); await hold.released; throw new Error('range failed'); }
      return original(key, options);
    });
    const controller = new AbortController(), response = fetchSignal(fixture, waitContext(), commonSample(fixture, ''), controller.signal);
    await hold.opened;
    expect(memory(fixture).leasedBytes).toBeGreaterThan(0);
    controller.abort();
    hold.release();
    expect((await response).status).toBe(499);
    expect(memory(fixture).leasedBytes).toBe(0);
  });
  it('publishes native precipitation and fine lift surfaces with output constraints', async () => {
    const { request, manifest } = createV5Fixture(), root = `/v1/models/gfs/runs/${manifest.buildId}/layers`;
    const latest = await request('/v1/models/gfs/latest?expand=manifest');
    expect(latest.status).toBe(200);
    expect(await latest.json()).toMatchObject({ manifest: { version: 5, surfaces: [{ id: 'fine', kind: 'fine', layers: ['usable-lift-msl', 'usable-lift-agl'] }, { id: 'native', kind: 'native', layers: ['precip-rate'] }] } });
    const tilejson = await request(`${root}/usable-lift-agl/h001/tilejson.json`);
    expect(tilejson.status).toBe(200);
    expect(await tilejson.json()).toMatchObject({ maxzoom: 1, bounds: manifest.descriptors.bounds });
    expect((await request(`${root}/precip-rate/h001/tilejson.json`)).status).toBe(404);
    expect((await (await request('/v1/catalog')).json() as { models: { surfaces?: unknown }[] }).models[0]!.surfaces).toHaveLength(2);
  });

  it('serves precip-rate as samples only, with no tiles', async () => {
    const { request, sample, manifest } = createV5Fixture();
    const latest = await request('/v1/models/gfs/latest?expand=manifest');
    expect(latest.status).toBe(200);
    const { templates } = await latest.json() as { templates: Record<string, string> };
    expect(Object.keys(templates)).toEqual(['usable-lift-msl', 'usable-lift-agl']);
    expect(manifest.artifacts.some(artifact => artifact.layer === 'precip-rate')).toBe(false);
    const tile = await request(`/tiles/gfs/${manifest.buildId}/precip-rate/h001/0/0/0.webp`);
    expect(tile.status).toBe(404);
    expect(await tile.json()).toMatchObject({ title: 'unknown-resource' });
    const tilejson = await request(`/v1/models/gfs/runs/${manifest.buildId}/layers/precip-rate/h001/tilejson.json`);
    expect(tilejson.status).toBe(404);
    await tilejson.body?.cancel();
    const rain = await cell(await sample(commonPoint.lat, commonPoint.lon, '&layers=precip-rate'), 'precip-rate');
    expect(rain).toMatchObject({ value: 7, status: 'valid', surfaceId: 'native' });
  });

  it('rejects precip-rate descriptors in the retired rain-tile shape', async () => {
    const fixture = createV5Fixture(), { delivery: _delivery, ...rain } = fixture.manifest.descriptors.layers['precip-rate'];
    fixture.manifest.descriptors.layers['precip-rate'] = { ...rain, palette: 'rain' };
    storeManifest(fixture);
    const result = await fixture.request('/v1/models/gfs/latest');
    expect(result.status).toBe(503);
    expect(await result.json()).toMatchObject({ title: 'publication-invalid' });
  });

  it('rejects self-consistent surfaces and scientific metadata that do not match the product', async () => {
    for (const change of [
      (m: Fixture['manifest']) => { m.surfaces[0]!.coverage.id = 'other-policy'; },
      (m: Fixture['manifest']) => {
        const surface = m.surfaces[0]!, grid = surface.grid;
        if (grid.kind === 'regular-latlon') grid.dx /= 2;
        const hash = sha256Hex(canonicalGridJson(grid));
        surface.gridHash = hash; surface.coverage.gridHash = hash; surface.terrain!.gridHash = hash;
      },
      (m: Fixture['manifest']) => { m.surfaces[1]!.coverage.maxZoom = MAX_NATIVE_ZOOM + 1; },
      (m: Fixture['manifest']) => { m.descriptors.layers['usable-lift-agl'].verticalReference = 'model-AGL'; }
    ]) {
      const fixture = createV5Fixture();
      change(fixture.manifest);
      storeManifest(fixture);
      expect((await fixture.request('/v1/models/gfs/latest?expand=manifest')).status).toBe(503);
    }
  });

  it('reads descriptor and tiles without loading the sparse mask', async () => {
    const fixture = createV5Fixture(), keys = () => fixture.get.mock.calls.map(([key]) => key);
    expect((await fixture.request(`/tiles/gfs/${fixture.buildId}/usable-lift-msl/h001/0/0/0.webp`)).status).toBe(200);
    expect(keys().some(key => key.endsWith('/sparse.bin'))).toBe(false);
    expect(keys().filter(key => key.startsWith('coverage/')).map(key => key.split('/').pop())).toEqual(['manifest.json', 'tiles.bin']);
    expect((await fixture.sample(commonPoint.lat, commonPoint.lon, '&layers=usable-lift-msl')).status).toBe(200);
    expect(keys().filter(key => key.endsWith('/manifest.json') && key.startsWith('coverage/'))).toHaveLength(1);
    expect(keys().filter(key => key.endsWith('/tiles.bin'))).toHaveLength(1);
  });
});

describe('API v5 sampling', () => {
  it('serves v2 precipitation metadata and stored day and night values', async () => {
    const fixture = createV5Fixture({ frameHours: [1, 12], nativeValue: (_layer, frame) => frame === 0 ? null : 7 }), point = nativePoint(16, 8);
    const response = await fixture.sample(point.lat, point.lon, '&frame=all&layers=precip-rate');
    expect(response.status).toBe(200);
    const body = sampleResponseV5Schema.parse(await response.json());
    expect(body.method.id.split('+')).toContain(PRECIPITATION_ALL_HOURS_METHOD.id);
    expect(body.frames.map(frame => frame.layers['precip-rate'])).toMatchObject([{ status: 'unavailable', value: null }, { status: 'valid', value: 7 }]);
  });

  it('roundtrips projected native and fine frame groups through the client with bounded reads', async () => {
    const grid = gridSchema.parse({ kind: 'lambert-conformal', width: 32, height: 10, earthRadiusM: 6371229,
      centralMeridianDeg: -100, latitudeOfOriginDeg: 40, standardParallel1Deg: 30, standardParallel2Deg: 60,
      x0M: -10000, y0M: -10000, dxM: 3000, dyM: 3000, wrapLongitude: false });
    const fixture = createGroupedV5Fixture({ grid, bounds: [-101, 39, -98, 41], groups: [[1], [2]] });
    const api = new ApiClient({ baseUrl: 'https://api.test', now: () => NOW, fetchImpl: input => {
      const url = new URL(String(input)); return fixture.request(url.pathname + url.search);
    } });
    const build = await api.latest(fixture.product.modelId), at = (x: number, y: number) => gridToGeographic(grid, x, y)!;
    const all = (x: number, y: number) => api.sample(build, { ...at(x, y), frames: 'all' });
    const everyCell = (result: Awaited<ReturnType<typeof all>>, test: (cell: Cell) => boolean) =>
      result.frames.every(frame => Object.values(frame.layers).every(test));
    expect(build.manifest).toMatchObject({ version: 5, surfaces: [{ grid: { kind: 'lambert-conformal', dxM: 1500, dyM: 1500 } }, { grid }] });
    const result = await all(8.25, 8.25);
    expect(result.frames.map(frame => frame.layers['usable-lift-msl'])).toEqual([315.25, 325.25].map(value => ({ value, status: 'valid', support: 4, interpolated: true, surfaceId: 'fine' })));
    expect(result.frames.map(frame => frame.layers['precip-rate']!.value)).toEqual([7, 8]);
    const ranges = rangeCalls(fixture.get);
    expect(ranges).toHaveLength(4);
    expect(ranges.reduce((bytes, [, options]) => bytes + options!.range!.length, 0)).toBeLessThanOrEqual(MAX_SAMPLE_RANGE_BYTES);
    const single = await api.sample(build, { ...at(8.25, 8.25), frames: ['h002'], layers: ['usable-lift-agl'] });
    expect(single.frames[0]!.layers['usable-lift-agl']).toMatchObject({ value: 620.25, surfaceId: 'fine' });
    expect(everyCell(await all(8.25, 9), cell => cell.status === 'valid')).toBe(true);
    const before = rangeCalls(fixture.get).length;
    expect(everyCell(await all(8, 12), cell => cell.status === 'outside-domain')).toBe(true);
    for (const [x, y] of [[-0.1, 8.25], [31.1, 8.25], [8.25, 9.1]]) {
      expect(everyCell(await all(x!, y!), cell => cell.status === 'outside-domain' && cell.value === null && cell.support === 0)).toBe(true);
    }
    expect(rangeCalls(fixture.get)).toHaveLength(before);
    const tilejson = await fixture.request(`/v1/models/${fixture.product.modelId}/runs/${fixture.buildId}/layers/usable-lift-msl/h001/tilejson.json`);
    expect(tilejson.status).toBe(200);
    expect(await tilejson.json()).toMatchObject({ bounds: fixture.product.bounds, maxzoom: 1 });
    expect(memory(fixture).leaseRefs).toBe(0);
    expect(inFlightAllocationBytes()).toBe(0);
  });

  it('charges new group layouts added to a shared cached and leased mask', async () => {
    const fixture = groupedFixture(), legacy = await resolveSparseCoverage(fixture.bucket, fixture.fine.surface);
    const before = memory(fixture), grouped = await resolveSparseCoverage(fixture.bucket, fixture.manifest.surfaces[0]!), after = memory(fixture);
    expect(grouped.coverage.mask).toBe(legacy.coverage.mask);
    expect(grouped.coverage.layouts.size).toBe(3);
    expect(after.leasedBytes).toBeGreaterThan(before.leasedBytes);
    expect(after.cachedBytes).toBeGreaterThan(before.cachedBytes);
    expect(inFlightAllocationBytes()).toBeGreaterThanOrEqual(after.leasedBytes);
    legacy.release(); grouped.release();
    expect(memory(fixture).leasedBytes).toBe(0);
    expect(inFlightAllocationBytes()).toBe(0);
  });

  it('plans varying frame groups locally for single and all frames with eight reads per request', async () => {
    const fixture = groupedFixture(), original = fixture.get.getMockImplementation()!, hold = gate();
    let active = 0, peak = 0;
    fixture.get.mockImplementation(async (key, options) => {
      if (options?.range) { active++; peak = Math.max(peak, active); if (active === 8) hold.open(); await hold.released; active--; }
      return original(key, options);
    });
    const all = fixture.sample(commonPoint.lat, commonPoint.lon, '&frame=all');
    await hold.opened; expect(peak).toBe(8); hold.release();
    const response = await all;
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as V5Body;
    expect(body.frames.map(frame => frame.layers['precip-rate']!.value)).toEqual([7, 8, 9, 10, 11, 12]);
    expect(body.frames.map(frame => frame.layers['usable-lift-msl']!.value)).toEqual([310.25, 320.25, 330.25, 340.25, 350.25, 360.25]);
    expect(peak).toBe(8);
    const single = await fixture.sample(commonPoint.lat, commonPoint.lon, '&frame=h003&layers=precip-rate');
    expect(single.status).toBe(200);
    expect((await cell(single, 'precip-rate')).value).toBe(9);
    expect(fixture.get.mock.calls.filter(([key, options]) => options?.range && key.includes('/samples/g'))).toHaveLength(11);
  });

  it('serves all frames from both surfaces with Float32 values, support and ownership', async () => {
    const response = await createV5Fixture().sample(commonPoint.lat, commonPoint.lon, '&frame=all');
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as V5Body, values = (layer: string) => body.frames.map(frame => frame.layers[layer]!.value);
    expect(body.version).toBe(5);
    expect(body.frames.map(frame => frame.id)).toEqual(['h001', 'h002']);
    expect(body.frames.map(frame => frame.layers['usable-lift-msl']))
      .toEqual([310.25, 320.25].map(value => ({ value, status: 'valid', support: 4, interpolated: false, surfaceId: 'fine' })));
    expect(values('usable-lift-agl')).toEqual([610.25, 620.25]);
    expect(values('precip-rate')).toEqual([7, 8]);
    expect(body.frames.every(frame => frame.layers['precip-rate']!.surfaceId === 'native')).toBe(true);
  });

  it('selects single, listed and default frames', async () => {
    const { sample } = createV5Fixture();
    const frames = async (query: string) => (await (await sample(commonPoint.lat, commonPoint.lon, `${query}&layers=precip-rate`)).json() as V5Body).frames;
    const single = await frames('&frame=h002');
    expect(single.map(frame => frame.id)).toEqual(['h002']);
    expect(single[0]!.layers['precip-rate']!.value).toBe(8);
    expect((await frames('&frame=h002,h001')).map(frame => frame.id)).toEqual(['h001', 'h002']);
    expect(await frames('')).toHaveLength(1);
  });

  it('reads only the selected surface and reports output, halo and outside policy', async () => {
    const nativeOnly = createV5Fixture(), fineOnly = createV5Fixture();
    const touched = (fixture: Fixture, surface: string) => fixture.get.mock.calls.some(([key]) => key.includes(`/surfaces/${surface}/`));
    expect((await nativeOnly.sample(commonPoint.lat, commonPoint.lon, '&layers=precip-rate&frame=all')).status).toBe(200);
    expect(touched(nativeOnly, 'fine')).toBe(false);
    expect((await fineOnly.sample(commonPoint.lat, commonPoint.lon, '&layers=usable-lift-msl&frame=all')).status).toBe(200);
    expect(touched(fineOnly, 'native')).toBe(false);
    const rangeReads = rangeCalls(fineOnly.get).length;
    expect(rangeReads).toBeGreaterThan(0);
    expect(await cell(await fineOnly.sample(9.5, -180, '&layers=usable-lift-msl&frame=h002'), 'usable-lift-msl'))
      .toMatchObject({ value: null, status: 'outside-domain', support: 0, surfaceId: 'fine' });
    expect(rangeCalls(fineOnly.get)).toHaveLength(rangeReads);
    const nativeRangeReads = rangeCalls(nativeOnly.get).length;
    expect((await cell(await nativeOnly.sample(10, -180, '&layers=precip-rate'), 'precip-rate')).status).toBe('outside-domain');
    expect(rangeCalls(nativeOnly.get)).toHaveLength(nativeRangeReads);
  });

  it('interpolates valid support and keeps exact Float32 nodes across block and wrap boundaries', async () => {
    const { sample } = createV5Fixture(), lift = async (lat: number, lon: number) => cell(await sample(lat, lon, '&layers=usable-lift-msl'), 'usable-lift-msl');
    const interpolated = finePoint(2.5, 16.5), boundary = finePoint(15.5, 16.5);
    expect(await lift(interpolated.lat, interpolated.lon)).toMatchObject({ value: 315.25, status: 'valid', support: 4, interpolated: true });
    expect((await lift(boundary.lat, boundary.lon)).value).toBe(315.25);
    expect((await lift(commonPoint.lat, 180)).value).toBe(310.25);
    expect((await lift(commonPoint.lat, -180)).value).toBe(310.25);
  });

  it('preserves no-lift, unavailable fallback and surface-specific timing values', async () => {
    const { sample } = createV5Fixture();
    const at = async ([x, y]: [number, number], layer: string) => cell(await sample(finePoint(x, y).lat, finePoint(x, y).lon, `&layers=${layer}`), layer);
    expect(await at([4, 17], 'usable-lift-msl')).toEqual({ value: null, status: 'no-usable-lift', support: 0, interpolated: false, surfaceId: 'fine' });
    expect(await at([5, 17], 'usable-lift-agl')).toEqual({ value: null, status: 'unavailable', support: 0, interpolated: false, surfaceId: 'fine' });
    expect(await at([4.9, 17.1], 'usable-lift-agl')).toMatchObject({ value: null, status: 'unavailable', interpolated: false, surfaceId: 'fine' });
    expect(await at([4.6, 17.6], 'usable-lift-agl')).toMatchObject({ value: 610.25, status: 'valid', interpolated: false, surfaceId: 'fine' });
  });
});

describe('API v5 corruption and lifecycle', () => {
  it.each(['missing', 'wrong', 'size', 'range'] as const)('rejects %s grouped shard metadata', async variant => {
    const fixture = groupedFixture();
    wrapGet(fixture.get, (object, _key, options) => {
      if (!object || !options?.range || !object.range) return object;
      if (variant === 'missing') return { ...object, customMetadata: undefined };
      if (variant === 'wrong') return { ...object, customMetadata: { sha256: 'f'.repeat(64) } };
      if (variant === 'size') return { ...object, size: object.size + 1 };
      return { ...object, range: { ...options.range, length: options.range.length + 1 } };
    });
    const response = await fixture.sample(commonPoint.lat, commonPoint.lon, '&frame=h003&layers=precip-rate');
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ title: 'publication-invalid' });
  });

  it('rejects missing and corrupt sparse coverage', async () => {
    const missing = createV5Fixture(), corrupt = createV5Fixture(), key = `coverage/${corrupt.fine.surface.coverage.hash}/sparse.bin`;
    missing.objects.delete(`coverage/${missing.fine.surface.coverage.hash}/manifest.json`);
    corrupt.objects.set(key, Uint8Array.from(corrupt.objects.get(key)!, (value, index) => index ? value : value ^ 1));
    for (const fixture of [missing, corrupt]) {
      const response = await fixture.sample(commonPoint.lat, commonPoint.lon, '&layers=usable-lift-msl');
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ title: 'coverage-unavailable' });
    }
    expect(rangeCalls(corrupt.get).length > 0).toBe(false);
  });

  it('rejects missing, sha-mismatched, range-mismatched and short sample shards', async () => {
    const precip = (fixture: Fixture) => fixture.sample(commonPoint.lat, commonPoint.lon, '&layers=precip-rate');
    const shardKey = (fixture: Fixture) => fixture.native.surface.samples.shards[0]!.key;
    const missing = createV5Fixture();
    missing.objects.delete(shardKey(missing));
    expect((await precip(missing)).status).toBe(503);
    const sha = createV5Fixture();
    sha.shardSha.set(shardKey(sha), 'f'.repeat(64));
    const shaResponse = await precip(sha);
    expect(shaResponse.status).toBe(503);
    expect(await shaResponse.json()).toMatchObject({ title: 'publication-invalid' });
    const range = createV5Fixture();
    wrapGet(range.get, (object, key) => key === shardKey(range) && object?.range
      ? { ...object, range: { offset: object.range.offset + 1, length: object.range.length } } : object);
    expect((await precip(range)).status).toBe(503);
    const short = createV5Fixture();
    wrapGet(short.get, (object, key, options) => {
      if (key !== shardKey(short) || !options?.range) return object;
      const bytes = short.objects.get(key)!;
      return { size: bytes.length, range: options.range, customMetadata: { sha256: short.shardSha.get(key)! },
        body: bodyOf(bytes.slice(options.range.offset, options.range.offset + options.range.length - 1)) };
    });
    expect((await precip(short)).status).toBe(503);
  });

  it('rejects a manifest whose shard metadata disagrees with coverage', async () => {
    const fixture = createV5Fixture();
    fixture.manifest.surfaces[1]!.samples.shards[0]!.bytes += 1;
    storeManifest(fixture);
    const response = await fixture.sample(commonPoint.lat, commonPoint.lon, '&layers=precip-rate');
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ title: 'publication-invalid' });
    expect(rangeCalls(fixture.get).length > 0).toBe(false);
  });

  it('refuses an expired pinned build before numeric reads', async () => {
    const fixture = createV5Fixture(), expiredAt = new Date(NOW - 1000).toISOString();
    fixture.manifest.expiresAt = expiredAt;
    storeManifest(fixture);
    const catalog = JSON.parse(new TextDecoder().decode(fixture.objects.get('catalog/gfs/latest.json')!));
    catalog.retained[0].expiresAt = expiredAt;
    fixture.objects.set('catalog/gfs/latest.json', encodeJson(catalog));
    expect((await fixture.sample(commonPoint.lat, commonPoint.lon, '&frame=all')).status).toBe(404);
    expect(rangeCalls(fixture.get).length > 0).toBe(false);
  });
});

function coarseFixture() {
  const fixture = createV5Fixture({ maxZoom: 2 });
  fixture.manifest = manifestV5Schema.parse({ ...fixture.manifest, mapData: { sha256: 'd'.repeat(64), bytes: 100 },
    artifacts: fixture.manifest.artifacts.map(artifact => ({ ...artifact, maxZoom: 1 })) });
  storeManifest(fixture);
  return fixture;
}

describe('coarse raster fallback', () => {
  it('advertises that tiles follow artifact maxZoom on /healthz', async () => {
    const response = await createV5Fixture().request('/healthz');
    expect(await response.json()).toMatchObject({ ok: true, capabilities: ['artifact-max-zoom', 'manifest-format-1', 'manifest-format-2', 'manifest-format-3'] });
  });

  it('advertises and serves fine raster tiles only to the published raster zoom', async () => {
    const fixture = coarseFixture();
    const tilejson = await fixture.request(`/v1/models/gfs/runs/${fixture.buildId}/layers/usable-lift-agl/h001/tilejson.json`);
    expect(tilejson.status).toBe(200);
    expect(await tilejson.json()).toMatchObject({ maxzoom: 1 });
    const above = await fixture.request(`/tiles/gfs/${fixture.buildId}/usable-lift-agl/h001/2/0/0.webp`);
    expect(above.status).toBe(400);
    expect(await above.json()).toMatchObject({ title: 'invalid-tile' });
    expect(fixture.get.mock.calls.some(([key]) => key.endsWith('.pmtiles'))).toBe(false);
  });

  it('keeps the coverage zoom for builds without a raster zoom', async () => {
    const fixture = createV5Fixture({ maxZoom: 2 });
    const tilejson = await fixture.request(`/v1/models/gfs/runs/${fixture.buildId}/layers/usable-lift-agl/h001/tilejson.json`);
    expect(await tilejson.json()).toMatchObject({ maxzoom: 2 });
  });

  it('logs well-formed fallback reports and rejects anything else', async () => {
    const fixture = createV5Fixture(), log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const ok = await fixture.request('/v1/events/lift-fallback?model=gfs&layer=usable-lift-agl&scope=frame&raster=coarse');
    expect(ok.status).toBe(204);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(ok.headers.get('access-control-allow-origin')).toBe('*');
    expect(log.mock.calls.map(([line]) => JSON.parse(String(line))).filter(line => line.event === 'lift-raster-fallback'))
      .toEqual([{ event: 'lift-raster-fallback', model: 'gfs', layer: 'usable-lift-agl', scope: 'frame', raster: 'coarse' }]);
    expect((await fixture.request('/v1/events/lift-fallback?model=gfs&layer=usable-lift-msl&scope=device&raster=coarse')).status).toBe(204);
    // `cpu`: the CPU fallback failed too.
    expect((await fixture.request('/v1/events/lift-fallback?model=gfs&layer=usable-lift-msl&scope=cpu&raster=full')).status).toBe(204);
    expect(log.mock.calls.map(([line]) => JSON.parse(String(line))).filter(line => line.event === 'lift-raster-fallback').map(line => line.scope)).toEqual(['frame', 'device', 'cpu']);
    for (const query of ['model=nope&layer=usable-lift-agl&scope=frame&raster=coarse', 'model=gfs&layer=nope&scope=frame&raster=coarse',
      'model=gfs&layer=usable-lift-agl&scope=all&raster=coarse', 'model=gfs&layer=usable-lift-agl&scope=gpu&raster=coarse', 'model=gfs&layer=usable-lift-agl&scope=frame&raster=fine',
      'model=gfs&layer=usable-lift-agl&scope=frame&raster=coarse&extra=1', 'model=gfs&model=gfs&layer=usable-lift-agl&scope=frame&raster=coarse']) {
      expect((await fixture.request(`/v1/events/lift-fallback?${query}`)).status).toBe(400);
    }
  });
});
