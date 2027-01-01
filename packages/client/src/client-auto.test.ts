import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_REQUEST_TIMEOUT_MS } from '@av/contracts/format';
import { ApiClient, isGlobeView, lateRun, rankCatalogModels, resolveAutoBuild, selectAutoFrame } from './index.js';
import { REGION_A_BOUNDS, REGION_B_POINT, REGION_B_BOUNDS, REGION_A_POINT, autoBuild, autoCatalogRow, autoTime } from '~tests/auto-forecast-fixtures.js';
import { fixtureBuild, fixtureLatest, rasterFreeBuild } from '~tests/forecast-fixture.js';
import { fixturePointBuild, fixturePointSample } from '~tests/client-point-fixture.js';

const selectBestCatalogModel = (options: Parameters<typeof rankCatalogModels>[0]) => rankCatalogModels(options)[0]?.model.model ?? null;

const global = autoBuild('gfs', [-180, -55, 180, 65], [1, 18, 36, 60, 72]);
const regional = autoBuild('icon-eu', [-23.5, 29.5, 62.5, 70.5], [1, 18, 36, 60, 72]);
const regionA = autoBuild('av-wrf', REGION_A_BOUNDS, [1, 18, 36]);
const fine = autoBuild('wrf-region-a-1km', REGION_A_BOUNDS, [1, 18, 36]);
const nz = autoBuild('wrf-nz-3km', REGION_B_BOUNDS, [1, 18, 36]);
const models = [autoCatalogRow(global.manifest, 27_800), autoCatalogRow(regional.manifest, 6500), autoCatalogRow(regionA.manifest, 3000),
  autoCatalogRow(fine.manifest, 1000), autoCatalogRow(nz.manifest, 3000)];

afterEach(() => { vi.useRealTimers(); });

it.each([true, false])('keeps Auto on a drawable map hour for both fresh and held builds (fromDevice=%s)', async fromDevice => {
  const build = { ...fixturePointBuild({ frameHours: [71, 72, 75], mapFrameCount: 3 }), fromDevice };
  const { manifest } = build;
  const api = {
    catalog: async () => [{ ...autoCatalogRow(manifest, 25_000), latestBuildId: manifest.buildId }],
    latest: async () => build,
    sample: async () => { throw new TypeError('offline'); }
  };
  const options = {
    layers: ['usable-lift-agl'], field: 'sfc-temp-c', lat: 47.3, lon: 11.4, bounds: [5, 44, 13, 48],
    validTimeMs: Date.parse(manifest.frames[2]!.validTime), now: () => Date.parse(manifest.cycle), signal: new AbortController().signal
  } as const;
  for (const holding of [false, true]) {
    const result = await resolveAutoBuild(api, { ...options, ...(holding ? { currentBuild: build } : {}) });
    expect(result?.frame.id).toBe(fromDevice ? 'f072' : 'f075');
  }
});

it('ranks live coverage by spacing within both advertised time bounds', () => {
  const select = (point: typeof REGION_A_POINT, hour: number, rows = models) => selectBestCatalogModel({ ...point, models: rows,
    nowMs: Date.parse(autoTime(0)), validTimeMs: Date.parse(autoTime(hour)) });
  expect(select(REGION_A_POINT, 18)).toBe(fine.manifest.model);
  expect(select(REGION_A_POINT, 60)).toBe(regional.manifest.model);
  expect(select(REGION_A_POINT, 0)).toBeNull();
  expect(select(REGION_B_POINT, 18)).toBe(nz.manifest.model);
  expect(select(REGION_B_POINT, 18, [...models.slice(0, -1), { ...models.at(-1)!, expiresAt: autoTime(-1) }])).toBe('gfs');
});

it('ranks a run past its model\'s cycle age limit behind a fresh one, both live and offline', () => {
  const rows = [{ ...models[0]!, cycle: autoTime(12) }, models[1]!];
  const select = (hour: number, list = rows) => selectBestCatalogModel({ ...REGION_A_POINT, models: list, nowMs: Date.parse(autoTime(hour)), validTimeMs: Date.parse(autoTime(30)) });
  // ICON-EU is late past 18 h; GFS, 12 h younger, is not.
  expect(select(17)).toBe('icon-eu');
  expect(select(19)).toBe('gfs');
  // Offline catalog entries from held.ts omit `freshness`, but lateRun still demotes stale runs behind fresh ones.
  expect(select(19, rows.map(({ freshness: _freshness, ...row }) => row))).toBe('gfs');
  expect(lateRun('icon-eu', autoTime(0), Date.parse(autoTime(19)))).toBe(true);
  expect(lateRun('icon-eu', undefined, Date.parse(autoTime(19)))).toBe(false);
});

it('demotes a 43 h offline WRF-NZ build behind a 7 h offline GFS build at Queenstown and marks fromDevice on PinnedBuild', async () => {
  const queenstown = { lat: -45.03, lon: 168.66 };
  const nzAlpsBounds = [166.600325, -45.726658, 171.759675, -42.946277] as const;
  const gfsBuild = autoBuild('gfs', [-180, -55, 180, 65], [36, 48, 60]);
  gfsBuild.manifest.cycle = autoTime(36);
  const wrfNzBuild = autoBuild('wrf-nz-alps-1p5km', nzAlpsBounds, [36, 48, 60]);
  wrfNzBuild.manifest.cycle = autoTime(0);
  // Offline catalog entries from held.ts omit `freshness`.
  const offlineRows = [
    { ...autoCatalogRow(gfsBuild.manifest, 27_800), freshness: undefined },
    { ...autoCatalogRow(wrfNzBuild.manifest, 1501), freshness: undefined },
  ];
  const validTimeMs = Date.parse(autoTime(48));
  // At 41 h, WRF-NZ (lateAfterHours: 42) is not yet late and wins on finer spacing.
  expect(selectBestCatalogModel({ ...queenstown, models: offlineRows, nowMs: Date.parse(autoTime(41)), validTimeMs })).toBe('wrf-nz-alps-1p5km');
  // At 43 h, WRF-NZ (> 42 h) is late and yields to fresh 7 h GFS (43 - 36 = 7 h).
  expect(selectBestCatalogModel({ ...queenstown, models: offlineRows, nowMs: Date.parse(autoTime(43)), validTimeMs })).toBe('gfs');

  // resolveAutoBuild offline with x-av-device headers picks GFS and binds fromDevice: true onto PinnedBuild.
  const nowMs = Date.parse(autoTime(43));
  const deviceHeaders = { 'x-av-device': '1' };
  const builds = new Map([gfsBuild, wrfNzBuild].map(b => [b.manifest.model, b]));
  const offlineApi = new ApiClient({
    baseUrl: 'https://api.test',
    now: () => nowMs,
    retryDelayMs: 0,
    fetchImpl: async input => {
      const path = pathOf(input), model = path.split('/')[3]!;
      if (path.endsWith('/catalog')) return Response.json({ models: offlineRows }, { headers: deviceHeaders });
      if (path.endsWith('/latest')) return Response.json(fixtureLatest(builds.get(model)!.manifest), { headers: deviceHeaders });
      if (path.includes('/runs/') && !path.endsWith('/sample')) return Response.json(builds.get(model)!.manifest, { headers: deviceHeaders });
      return new Response(null, { status: 404 });
    },
  });
  const selection = await resolveAutoBuild(offlineApi, {
    ...queenstown, layers: ['usable-lift-agl'], validTimeMs, now: () => nowMs, signal: new AbortController().signal,
  });
  expect(selection?.build.manifest.model).toBe('gfs');
  expect(selection?.build.fromDevice).toBe(true);
  // Explicit selection via latest() or run() still loads WRF-NZ offline with fromDevice: true.
  expect((await offlineApi.latest('wrf-nz-alps-1p5km')).fromDevice).toBe(true);
  expect((await offlineApi.run('wrf-nz-alps-1p5km', wrfNzBuild.manifest.buildId)).fromDevice).toBe(true);
  // Live responses without x-av-device leave fromDevice unset.
  const liveApi = new ApiClient({
    baseUrl: 'https://api.test',
    now: () => nowMs,
    fetchImpl: async input => {
      const path = pathOf(input), model = path.split('/')[3]!;
      if (path.endsWith('/latest')) return Response.json(fixtureLatest(builds.get(model)!.manifest));
      return Response.json(builds.get(model)!.manifest);
    },
  });
  expect((await liveApi.latest('gfs')).fromDevice).toBeUndefined();
  expect((await liveApi.run('gfs', gfsBuild.manifest.buildId)).fromDevice).toBeUndefined();
});

it('treats zoom 2 and a half-world span as a globe', () => {
  expect(isGlobeView({ zoom: 2 })).toBe(true);
  expect(isGlobeView({ zoom: 2.01, west: 44, east: 45 })).toBe(false);
  expect(isGlobeView({ zoom: 6, west: -180, east: 0 })).toBe(true);
  expect(isGlobeView({ zoom: 6, west: -180, east: -0.1 })).toBe(false);
  expect(isGlobeView({ west: -200, east: 200 })).toBe(true);
  expect(isGlobeView({ west: 170, east: -170 })).toBe(false);
  expect(isGlobeView(null)).toBe(false);
});

it('sorts GFS first on a globe and keeps the finest model when zoomed in', () => {
  const nowMs = Date.parse(autoTime(0)), validTimeMs = Date.parse(autoTime(18));
  const select = (globe: boolean, rows = models) => selectBestCatalogModel({ ...REGION_A_POINT, models: rows, globe, nowMs, validTimeMs });
  expect(isGlobeView({ zoom: 6, west: 44, east: 45 })).toBe(false);
  expect(select(true)).toBe(global.manifest.model);
  expect(select(isGlobeView({ zoom: 6, west: 44, east: 45 }))).toBe(fine.manifest.model);
  expect(select(true, models.map(row => row.model === global.manifest.model ? { ...row, expiresAt: autoTime(-1) } : row))).toBe(fine.manifest.model);
});

type Build = typeof global;
type Payload = ReturnType<typeof fixturePointSample>;
const pathOf = (input: RequestInfo | URL) => new URL(String(input)).pathname;
function autoFetch(catalog: unknown[], pick: (model: string) => Build, sample?: (payload: Payload, model: string) => void) {
  const fetchImpl = vi.fn<typeof fetch>(async input => {
    const path = pathOf(input), model = path.split('/')[3];
    if (path.endsWith('/catalog')) return Response.json({ models: catalog });
    const build = pick(model);
    if (path.endsWith('/latest')) return Response.json(fixtureLatest(build.manifest));
    const payload = fixturePointSample(build, String(input));
    sample?.(payload, model);
    return Response.json(payload);
  });
  return { fetchImpl, api: new ApiClient({ baseUrl: 'https://api.test', fetchImpl }), paths: () => fetchImpl.mock.calls.map(([input]) => pathOf(input)) };
}
const blank = (status: 'outside-domain' | 'unavailable') => (payload: Payload) => {
  for (const frame of payload.frames) for (const layer of Object.values(frame.layers)) { layer.status = status; layer.value = null; }
};
type AutoOptions = Parameters<typeof resolveAutoBuild>[1];
const resolveAt = (api: ApiClient, options: Partial<AutoOptions>, hour = 18) => resolveAutoBuild(api, {
  ...REGION_A_POINT, layers: ['usable-lift-agl'], validTimeMs: Date.parse(autoTime(hour)), signal: new AbortController().signal, ...options
});

it.each(['outside-domain', 'unavailable'] as const)('skips a rendered time hole and a point with %s status', async status => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(autoTime(0)));
  const hole = autoBuild(fine.manifest.model, REGION_A_BOUNDS, [1, 12, 36], 2);
  const builds = new Map([hole, regionA, regional, global].map(build => [build.manifest.model, build]));
  const { api, paths } = autoFetch(models, model => builds.get(model)!, (payload, model) => { if (model === regionA.manifest.model) blank(status)(payload); });
  const selection = await resolveAt(api, {});
  expect(selection?.build.manifest.model).toBe('icon-eu');
  expect(selection?.frame.id).toBe('f018');
  expect(paths()).toEqual(['/v1/catalog', `/v1/models/${hole.manifest.model}/latest`, `/v1/models/${regionA.manifest.model}/latest`,
    `/v1/models/${regionA.manifest.model}/runs/${regionA.manifest.buildId}/sample`, '/v1/models/icon-eu/latest',
    `/v1/models/icon-eu/runs/${regional.manifest.buildId}/sample`]);
});

it('keeps the finest model that reaches the center when no probe can be read', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(autoTime(0)));
  const builds = new Map([regionA, regional, global].map(build => [build.manifest.model, build]));
  const fetchImpl = vi.fn<typeof fetch>(async input => {
    const path = pathOf(input), model = path.split('/')[3]!;
    if (path.endsWith('/catalog')) return Response.json({ models: models.filter(row => builds.has(row.model)) });
    if (path.endsWith('/latest')) return Response.json(fixtureLatest(builds.get(model)!.manifest));
    return new Response(null, { status: 404 });
  });
  const api = new ApiClient({ baseUrl: 'https://api.test', fetchImpl, retryDelayMs: 0 });
  expect((await resolveAt(api, {}))?.build.manifest.model).toBe(regionA.manifest.model);
  // A probe that answers still wins over one that cannot be read.
  const mixed = autoFetch(models.filter(row => builds.has(row.model)), model => builds.get(model)!);
  const failing = new ApiClient({ baseUrl: 'https://api.test', retryDelayMs: 0, fetchImpl: async (input, init) => pathOf(input).includes(`/${regionA.manifest.model}/runs/`) ? new Response(null, { status: 404 }) : mixed.fetchImpl(input, init) });
  expect((await resolveAt(failing, {}))?.build.manifest.model).toBe('icon-eu');
});

it('skips a finer model whose layer grid misses the center and keeps the previous frame across a tail gap', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(autoTime(0)));
  const missed = autoBuild(fine.manifest.model, REGION_A_BOUNDS, [1, 18, 36]);
  const grid = { kind: 'regular-latlon' as const, width: 2, height: 2, earthRadiusM: 6_371_229, lon0: 0, lat0: 0, dx: 1, dy: 1, wrapLongitude: false };
  for (const surface of missed.manifest.surfaces) surface.grid = grid;
  const { api, paths } = autoFetch([autoCatalogRow(missed.manifest, 1000), autoCatalogRow(regionA.manifest, 3000)],
    model => model === missed.manifest.model ? missed : regionA);
  const selection = await resolveAt(api, {});
  expect(selection?.build.manifest.model).toBe(regionA.manifest.model);
  expect(paths().some(path => path.includes(`/${missed.manifest.model}/`) && path.endsWith('/sample'))).toBe(false);
  const gap = autoBuild('gfs', [-180, -55, 180, 65], [24, 27]).manifest.frames;
  expect(selectAutoFrame(gap, Date.parse(autoTime(25)))?.id).toBe('f024');
  expect(selectAutoFrame(gap, Date.parse(autoTime(26)))?.id).toBe('f027');
  expect(selectAutoFrame(gap, Date.parse(autoTime(22)))).toBeNull();
  expect(selectAutoFrame(gap, Date.parse(autoTime(28)))).toBeNull();
});

it('accepts older catalog rows through generated bounds and checks the pinned build', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(autoTime(0)));
  const { api } = autoFetch([{ model: 'gfs', available: true }, { model: 'icon-eu', available: true }], () => regional);
  const selection = await resolveAt(api, { layers: ['usable-lift-msl'] });
  expect(selection?.build.manifest.model).toBe('icon-eu');
});


it('ranks Lift from map-data on a build with no lift tiles, and probes it where the Field has no answer', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(autoTime(0)));
  const frames = regionA.manifest.frames, free = rasterFreeBuild({ model: regionA.manifest.model, frames, cycle: regionA.manifest.cycle,
    createdAt: regionA.manifest.createdAt, expiresAt: regionA.manifest.expiresAt, layers: ['usable-lift-msl', 'usable-lift-agl', 'precip-rate'] });
  free.manifest.descriptors.bounds = [...REGION_A_BOUNDS];
  expect(free.templates).toEqual({});
  const rows = [autoCatalogRow(free.manifest, 3000), autoCatalogRow(regional.manifest, 6500)];
  const { api, paths } = autoFetch(rows, model => model === free.manifest.model ? free : regional);
  expect((await resolveAt(api, {}))?.build.manifest.model).toBe(free.manifest.model);
  expect(paths()).toContain(`/v1/models/${free.manifest.model}/runs/${free.manifest.buildId}/sample`);
  expect(await resolveAt(api, { mapDataLift: false })).toBeNull();
  // The Field has no answer at the point: the build stands on Lift, probed from map-data.
  const probed: string[] = [];
  const field = autoFetch(rows.slice(0, 1), () => free, payload => {
    for (const frame of payload.frames) for (const [id, layer] of Object.entries(frame.layers)) {
      probed.push(id);
      if (id === 'precip-rate') { layer.status = 'unavailable'; layer.value = null; }
    }
  });
  expect((await resolveAt(field.api, { field: 'precip-rate' }))?.build.manifest.model).toBe(free.manifest.model);
  expect(probed).toEqual(['precip-rate', 'usable-lift-agl']);
});

it.each([
  ['latest', 'network', DEFAULT_REQUEST_TIMEOUT_MS],
  ['sample', 'network', DEFAULT_REQUEST_TIMEOUT_MS],
  ['sample', 'current', DEFAULT_REQUEST_TIMEOUT_MS],
  ['sample', 'update', DEFAULT_REQUEST_TIMEOUT_MS],
  ['sample', 'device', 1_000]
] as const)('prefers a coarser answer after a finer %s deadline (%s)', async (route, source, wait) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(autoTime(0)));
  const fetchImpl = vi.fn<typeof fetch>(async input => {
    const path = pathOf(input);
    if (path.endsWith('/catalog')) return Response.json({ models: [models[1]!, models[2]!] });
    const build = path.startsWith(`/v1/models/${regionA.manifest.model}/`) ? regionA : regional;
    if (build === regionA && path.endsWith(`/${route}`)) return new Promise(() => {});
    if (path.endsWith('/latest')) return Response.json(fixtureLatest(build.manifest), { headers: source !== 'network' ? { 'x-av-device': '1' } : {} });
    return Response.json(fixturePointSample(build, String(input)));
  });
  const currentBuild = source === 'current' ? { ...regionA, fromDevice: true } : null;
  const selection = resolveAt(new ApiClient({ baseUrl: 'https://api.test', fetchImpl }), { layers: ['usable-lift-msl'], currentBuild, mapStartup: source !== 'update' });
  const fallback = expect(selection).resolves.toMatchObject({ build: { manifest: { model: 'icon-eu' } }, frame: { id: 'f018' } });
  await vi.advanceTimersByTimeAsync(wait - 1);
  expect(fetchImpl.mock.calls.some(([input]) => pathOf(input).includes('/icon-eu/'))).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await fallback;
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['live', 'expired', 'aborted'])('cancels a stalled device sample body and keeps only a live fallback (%s)', async outcome => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(autoTime(0)));
  const cancel = vi.fn(), controller = new AbortController();
  const api = new ApiClient({ baseUrl: 'https://api.test', fetchImpl: async input => {
    const path = pathOf(input);
    if (path.endsWith('/catalog')) return Response.json({ models: [models[2]!] });
    if (path.endsWith('/latest')) return Response.json(fixtureLatest(regionA.manifest), { headers: { 'x-av-device': '1' } });
    return new Response(new ReadableStream({ cancel }));
  } });
  const selection = resolveAt(api, { signal: controller.signal, mapStartup: true });
  await vi.advanceTimersByTimeAsync(500);
  expect(cancel).not.toHaveBeenCalled();
  if (outcome === 'aborted') {
    controller.abort();
    await expect(selection).rejects.toBe(controller.signal.reason);
  } else {
    if (outcome === 'expired') vi.setSystemTime(regionA.expiresAtMs);
    await vi.advanceTimersByTimeAsync(500);
    if (outcome === 'expired') await expect(selection).resolves.toBeNull();
    else await expect(selection).resolves.toMatchObject({ build: { fromDevice: true, manifest: { buildId: regionA.manifest.buildId } }, frame: { id: 'f018' } });
  }
  expect(cancel).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['outside-domain', 'unavailable'] as const)('honors a device sample reporting %s', async status => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(autoTime(0)));
  const { api } = autoFetch([models[2]!], () => regionA, blank(status));
  vi.spyOn(api, 'latest').mockResolvedValue({ ...regionA, fromDevice: true });
  expect(await resolveAt(api, { mapStartup: true })).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});

it('falls through a globe view when the pinned GFS build misses the center', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(autoTime(0)));
  const uncovered = autoBuild(global.manifest.model, [0, 0, 1, 1], [1, 18, 36, 60, 72]);
  const { api } = autoFetch([autoCatalogRow(global.manifest, 27_800), autoCatalogRow(fine.manifest, 1000)],
    model => model === uncovered.manifest.model ? uncovered : fine);
  const selection = await resolveAt(api, { globe: true });
  expect(selection?.build.manifest.model).toBe(fine.manifest.model);
  expect(selection?.frame.id).toBe('f018');
});

it('pins live GFS without a sample when the location is missing', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(autoTime(0)));
  const { api, paths } = autoFetch(models, () => global);
  const signal = new AbortController().signal;
  const layers = ['usable-lift-msl'] as const;
  const selection = await resolveAutoBuild(api, { layers, validTimeMs: Date.parse(autoTime(18)), signal });
  expect(selection?.build.manifest.model).toBe(global.manifest.model);
  expect(selection?.frame.id).toBe('f018');
  expect(paths()).toEqual(['/v1/catalog', `/v1/models/${global.manifest.model}/latest`]);
  const missing = await resolveAutoBuild(api, { lat: Number.NaN, lon: REGION_A_POINT.lon, globe: true, layers, validTimeMs: Date.parse(autoTime(18)), signal });
  expect(missing?.build.manifest.model).toBe(global.manifest.model);
  expect(paths().some(path => path.endsWith('/sample'))).toBe(false);
  const outside = await resolveAutoBuild(api, { layers, validTimeMs: Date.parse(autoTime(0)), signal });
  expect(outside).toBeNull();
  expect(paths().filter(path => path.endsWith('/latest'))).toHaveLength(2);

  const unavailable = vi.fn<typeof fetch>(async input => {
    if (pathOf(input).endsWith('/catalog')) return Response.json({ models: models.map(row => row.model === global.manifest.model ? { ...row, available: false } : row) });
    return Response.json(fixtureLatest(global.manifest));
  });
  const empty = await resolveAutoBuild(new ApiClient({ baseUrl: 'https://api.test', fetchImpl: unavailable }), { layers, signal });
  expect(empty).toBeNull();
  expect(unavailable.mock.calls.map(([input]) => pathOf(input))).toEqual(['/v1/catalog']);
});

it('selects GFS on a globe view over unmasked coordinates and falls back to camera viewport bounds offshore', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(autoTime(0)));
  const builds = new Map([fine, regionA, regional, global].map(build => [build.manifest.model, build]));
  const { api, paths } = autoFetch(models, model => builds.get(model)!, blank('outside-domain'));

  // Startup globe view centered at (20, 0) in the Sahara Desert selects GFS without calling /sample.
  const globeSelection = await resolveAt(api, { lat: 20, lon: 0, globe: true, bounds: [-180, -60, 180, 75] });
  expect(globeSelection?.build.manifest.model).toBe('gfs');
  expect(paths().some(path => path.endsWith('/sample'))).toBe(false);

  // Regional view where the center is over water (all /sample calls return outside-domain) selects the finest model covering the viewport.
  const offshoreSelection = await resolveAt(api, { globe: false, bounds: REGION_A_BOUNDS });
  expect(offshoreSelection?.build.manifest.model).toBe(fine.manifest.model);

  // Stale requested time outside all model windows clamps to a valid frame when camera viewport bounds are present.
  const clampedSelection = await resolveAt(api, { globe: false, bounds: REGION_A_BOUNDS }, 0);
  expect(clampedSelection?.build.manifest.model).toBe(fine.manifest.model);
  expect(clampedSelection?.frame.id).toBe('f001');
});

it.each([
  ['a regional grid holding the center over a finer grid that only overlaps the view', 'av-wrf'],
  ['a regional grid overlapping the view over the global default holding the center', 'offset-1km']
] as const)('ranks offshore fallbacks: %s', async (_, expected) => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(autoTime(0)));
  const offset = autoBuild('offset-1km', [44.6, 38, 50, 43], [1, 18, 36]);
  const holder = expected === 'av-wrf' ? regionA : global;
  const builds = new Map([holder, offset].map(build => [build.manifest.model, build]));
  const { api } = autoFetch([autoCatalogRow(holder.manifest, expected === 'av-wrf' ? 3000 : 27_800), autoCatalogRow(offset.manifest, 1000)],
    model => builds.get(model)!, blank('outside-domain'));
  const selection = await resolveAt(api, { bounds: REGION_A_BOUNDS });
  expect(selection?.build.manifest.model).toBe(expected);
});

const washington = { lat: 47.6, lon: -122.3 };
const withLines = ['usable-lift-msl', 'usable-lift-agl', 'bl-convergence'] as const;
const hrdps = autoBuild('hrdps', [-151, 27, -52, 65], [1, 18, 36]);
const rrfs = autoBuild('rrfs', [-134.121428, 21.122192, -60.891244, 52.628704], [1, 18, 36], 3, [...withLines]);
const gfsLines = autoBuild('gfs', [-180, -55, 180, 65], [1, 18, 36], 3, [...withLines]);
const gfsLift = autoBuild('gfs', [-180, -55, 180, 65], [1, 18, 36]);
/** A model that covers part of a view east of Washington, but not its center. */
const east = autoBuild('av-wrf', [-122, 40, -110, 55], [1, 18, 36], 3, [...withLines]);
const SPACING: Record<string, number> = { hrdps: 2502, rrfs: 2999, gfs: 27_800, 'av-wrf': 1000 };
interface FieldRun { field?: 'bl-convergence' | 'visibility' | null; rrfs?: 'outside-domain' | 'unavailable'; spacing?: Record<string, number>; bounds?: AutoOptions['bounds']; offline?: boolean }
async function runField(builds: Build[], { field = 'bl-convergence', rrfs: rrfsStatus, spacing = {}, bounds, offline = false }: FieldRun = {}) {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(autoTime(0)));
  const byModel = new Map(builds.map(build => [build.manifest.model, build]));
  const probed: string[] = [];
  const rows = builds.map(build => autoCatalogRow(build.manifest, { ...SPACING, ...spacing }[build.manifest.model]!));
  const { api, fetchImpl, paths } = autoFetch(rows, model => byModel.get(model)!, (payload, model) => {
    probed.push(`${model}:${Object.keys(payload.frames[0]!.layers).join()}`);
    // `unavailable` blanks the Field alone: Lift still answers.
    if (rrfsStatus && model === 'rrfs') for (const frame of payload.frames) for (const [id, layer] of Object.entries(frame.layers)) {
      if (rrfsStatus === 'outside-domain' || id === 'bl-convergence') { layer.status = rrfsStatus; layer.value = null; }
    }
  });
  const client = offline ? new ApiClient({ baseUrl: 'https://api.test', retryDelayMs: 0, fetchImpl: async (input, init) => pathOf(input).endsWith('/sample') ? new Response(null, { status: 404 }) : fetchImpl(input, init) }) : api;
  const selection = await resolveAt(client, { ...washington, field, ...bounds ? { bounds } : {} });
  return { model: selection?.build.manifest.model, probed, fetched: paths().filter(path => path.endsWith('/latest')).map(path => path.split('/')[3]) };
}

it('keeps a samples-only Field over a finer grid that lacks it, on a grid at most twice as coarse', async () => {
  // Convergence: HRDPS (2.5 km) holds the center but lists no bl-convergence, so RRFS (3 km) wins and is probed on the Field.
  expect(await runField([hrdps, rrfs, gfsLines])).toMatchObject({ model: 'rrfs', probed: ['hrdps:usable-lift-agl', 'rrfs:bl-convergence'] });
  // Lift is unchanged: the finest grid wins.
  expect(await runField([hrdps, rrfs, gfsLines], { field: null })).toMatchObject({ model: 'hrdps', probed: ['hrdps:usable-lift-agl'] });
  // GFS (28 km) keeps the Field but is far coarser: HRDPS stands, and GFS is never asked.
  expect(await runField([hrdps, gfsLines])).toEqual({ model: 'hrdps', probed: ['hrdps:usable-lift-agl'], fetched: ['hrdps'] });
  expect((await runField([hrdps, rrfs, gfsLines], { rrfs: 'outside-domain' })).model).toBe('hrdps');
  // The bound is twice the held grid's spacing, inclusive.
  expect((await runField([hrdps, gfsLines], { spacing: { gfs: 5004 } })).model).toBe('gfs');
  expect((await runField([hrdps, gfsLines], { spacing: { gfs: 5005 } })).model).toBe('hrdps');
  // No model keeps the Field: the finest grid that holds the center stands.
  expect(await runField([hrdps, gfsLift], { spacing: { gfs: 4000 } })).toMatchObject({ model: 'hrdps', probed: ['hrdps:usable-lift-agl', 'gfs:usable-lift-agl'] });
});

it('stands a grid on Lift where its Field has no answer', async () => {
  // RRFS keeps the Field but it reads unavailable at the point: Lift answers, so RRFS stands ahead of coarse GFS.
  expect(await runField([rrfs, gfsLines], { rrfs: 'unavailable' })).toMatchObject({ model: 'rrfs', probed: ['rrfs:bl-convergence', 'rrfs:usable-lift-agl'] });
  // A model within twice its spacing that answers on the Field wins.
  expect((await runField([rrfs, gfsLines], { rrfs: 'unavailable', spacing: { gfs: 5000 } })).model).toBe('gfs');
  // Behind a held HRDPS, RRFS stands on Lift too and HRDPS keeps its place.
  expect((await runField([hrdps, rrfs], { rrfs: 'unavailable' })).model).toBe('hrdps');
});

it('keeps the held grid ahead of a later tier and of a recorded fallback', async () => {
  const view = [-124, 46, -118, 49] as const;
  // A viewport-only model keeps the Field, but the held build holds the center: the next tier is never fetched.
  expect(await runField([hrdps, east], { bounds: view })).toEqual({ model: 'hrdps', probed: ['hrdps:usable-lift-agl'], fetched: ['hrdps'] });
  // RRFS misses the point and is recorded as a fallback: the held HRDPS still wins.
  expect((await runField([hrdps, rrfs], { rrfs: 'outside-domain', bounds: view })).model).toBe('hrdps');
});

it('ranks offline fallbacks by the Field within the spacing rule', async () => {
  expect((await runField([hrdps, rrfs, gfsLines], { offline: true })).model).toBe('rrfs');
  expect((await runField([hrdps, gfsLines], { offline: true })).model).toBe('hrdps');
  expect((await runField([hrdps, rrfs, gfsLines], { offline: true, field: null })).model).toBe('hrdps');
});

it('falls back past coarser regional grids for Visibility without changing other Fields', async () => {
  const gfsVis = autoBuild('gfs', [-180, -55, 180, 65], [1, 18, 36], 3, ['usable-lift-msl', 'usable-lift-agl', 'visibility']);
  const iconEu = autoBuild('icon-eu', [-23.5, 29.5, 62.5, 70.5], [1, 18, 36]);
  const icon = autoBuild('icon', [-180, -55, 180, 65], [1, 18, 36]);
  // Over Washington, HRDPS (2.5 km) lacks visibility so Auto falls back to GFS (28 km).
  expect(await runField([hrdps, gfsVis], { field: 'visibility' })).toMatchObject({ model: 'gfs', probed: ['hrdps:usable-lift-agl', 'gfs:visibility'] });
  // Offline, GFS with visibility still beats HRDPS without it.
  expect((await runField([hrdps, gfsVis], { field: 'visibility', offline: true })).model).toBe('gfs');
  // Over Europe, ICON-EU -> skips probing intermediate ICON -> falls back to GFS with visibility.
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(autoTime(0)));
  const europe = { lat: 46.5, lon: 7.9 };
  const byModel = new Map([iconEu, icon, gfsVis].map(b => [b.manifest.model, b]));
  const probed: string[] = [];
  const rows = [
    { ...autoCatalogRow(iconEu.manifest, 7000), surfaces: iconEu.manifest.surfaces },
    { ...autoCatalogRow(icon.manifest, 13000), surfaces: icon.manifest.surfaces },
    { ...autoCatalogRow(gfsVis.manifest, 28000), surfaces: gfsVis.manifest.surfaces },
  ];
  const { api, paths } = autoFetch(rows, model => byModel.get(model)!, (payload, model) => {
    probed.push(`${model}:${Object.keys(payload.frames[0]!.layers).join()}`);
  });
  const selected = await resolveAt(api, { ...europe, field: 'visibility' });
  expect(selected?.build.manifest.model).toBe('gfs');
  expect(probed).toEqual(['icon-eu:usable-lift-agl', 'gfs:visibility']);
  expect(paths().filter(p => p.endsWith('/latest'))).not.toContain('/v1/models/icon/latest');
});

it('ranks visibility-capable catalog models ahead of finer grids lacking visibility when field is visibility', () => {
  const nowMs = Date.parse(autoTime(0));
  const at50h = Date.parse(autoTime(50));
  const at18h = Date.parse(autoTime(18));
  const rows = [
    autoCatalogRow(autoBuild('rrfs', [-134.121428, 21.122192, -60.891244, 52.628704], [1, 18, 48]).manifest, 2999),
    autoCatalogRow(autoBuild('hrdps', [-151, 27, -52, 65], [1, 18, 54]).manifest, 2502),
    autoCatalogRow(autoBuild('gfs', [-180, -55, 180, 65], [1, 18, 50, 72]).manifest, 27_800),
  ];
  // Without field (Lift): HRDPS (2.5 km) beats RRFS (3 km) at 18 h, and HRDPS beats GFS at 50 h.
  expect(selectBestCatalogModel({ ...washington, models: rows, nowMs, validTimeMs: at18h })).toBe('hrdps');
  expect(selectBestCatalogModel({ ...washington, models: rows, nowMs, validTimeMs: at50h })).toBe('hrdps');
  // With visibility: RRFS beats HRDPS and GFS at 18 h; past RRFS's 48 h horizon, GFS beats HRDPS.
  expect(selectBestCatalogModel({ ...washington, models: rows, nowMs, validTimeMs: at18h, field: 'visibility' })).toBe('rrfs');
  expect(selectBestCatalogModel({ ...washington, models: rows, nowMs, validTimeMs: at50h, field: 'visibility' })).toBe('gfs');
  // When no visibility-capable model covers the hour, non-visibility models still remain as fallbacks.
  expect(selectBestCatalogModel({ ...washington, models: [rows[1]!], nowMs, validTimeMs: at50h, field: 'visibility' })).toBe('hrdps');
  // Catalog surfaces, when present, determine field support (including 2× spacing rule for non-visibility fields).
  const hrdpsNoConv = { ...rows[1]!, surfaces: hrdps.manifest.surfaces };
  const rrfsWithConv = { ...rows[0]!, surfaces: rrfs.manifest.surfaces };
  const gfsWithConv = { ...rows[2]!, surfaces: gfsLines.manifest.surfaces };
  expect(selectBestCatalogModel({ ...washington, models: [hrdpsNoConv, rrfsWithConv, gfsWithConv], nowMs, validTimeMs: at18h, field: 'bl-convergence' })).toBe('rrfs');
  expect(selectBestCatalogModel({ ...washington, models: [hrdpsNoConv, gfsWithConv], nowMs, validTimeMs: at18h, field: 'bl-convergence' })).toBe('hrdps');
});

it('prefers a covering run over future-only WRF on Auto open without an explicit validTimeMs', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(autoTime(10)));
  const virginia = { lat: 38.7, lon: -78.5 };
  const vaBounds = [-79.405534, 38.183827, -77.594466, 39.212755] as const;
  const wrfVa = autoBuild('wrf-va-1km', vaBounds, [13, 14, 15, 16]);
  wrfVa.manifest.cycle = autoTime(12);
  const rrfsVa = autoBuild('rrfs', [-134.121428, 21.122192, -60.891244, 52.628704], [10, 11, 12, 13, 14, 15]);
  rrfsVa.manifest.cycle = autoTime(10);
  const gfsVa = autoBuild('gfs', [-180, -55, 180, 65], [6, 12, 18, 24]);
  gfsVa.manifest.cycle = autoTime(6);
  const rows = [
    autoCatalogRow(wrfVa.manifest, 1000),
    autoCatalogRow(rrfsVa.manifest, 2999),
    autoCatalogRow(gfsVa.manifest, 27_800),
  ];
  const byModel = new Map([wrfVa, rrfsVa, gfsVa].map(build => [build.manifest.model, build]));
  const oneMinBeforeMs = Date.parse(autoTime(13)) - 60_000;
  const exactFirstMs = Date.parse(autoTime(13));
  const openAt10zMs = Date.parse(autoTime(10));
  const explicitFutureMs = Date.parse(autoTime(14));

  // 1 min before first WRF valid hour (12:59Z): RRFS covers now and beats future-only WRF-VA.
  expect(selectBestCatalogModel({ ...virginia, models: rows, nowMs: oneMinBeforeMs })).toBe('rrfs');
  const beforeFetch = autoFetch(rows, model => byModel.get(model)!);
  const before = await resolveAutoBuild(beforeFetch.api, {
    ...virginia, layers: ['usable-lift-agl'], now: () => oneMinBeforeMs, signal: new AbortController().signal,
  });
  expect(before?.build.manifest.model).toBe('rrfs');
  expect(before?.frame.id).toBe('f012');
  expect(beforeFetch.paths()).not.toContain('/v1/models/wrf-va-1km/latest');

  // Exact first WRF valid hour (13:00Z): WRF-VA covers now and wins on finer spacing.
  expect(selectBestCatalogModel({ ...virginia, models: rows, nowMs: exactFirstMs })).toBe('wrf-va-1km');
  const exact = await resolveAutoBuild(autoFetch(rows, model => byModel.get(model)!).api, {
    ...virginia, layers: ['usable-lift-agl'], now: () => exactFirstMs, signal: new AbortController().signal,
  });
  expect(exact?.build.manifest.model).toBe('wrf-va-1km');
  expect(exact?.frame.id).toBe('f013');

  // Reopened stored view (regional bounds, no validTimeMs, previously-held future-only WRF-VA): picks RRFS covering now.
  const reopened = await resolveAutoBuild(autoFetch(rows, model => byModel.get(model)!).api, {
    ...virginia, bounds: vaBounds, globe: false, currentBuild: wrfVa,
    layers: ['usable-lift-agl'], now: () => oneMinBeforeMs, signal: new AbortController().signal,
  });
  expect(reopened?.build.manifest.model).toBe('rrfs');
  expect(reopened?.frame.id).toBe('f012');

  // Explicit future time (?t=14:00Z while now is 10:00Z): untouched, WRF-VA wins on finer spacing.
  expect(selectBestCatalogModel({ ...virginia, models: rows, nowMs: openAt10zMs, validTimeMs: explicitFutureMs })).toBe('wrf-va-1km');
  const future = await resolveAutoBuild(autoFetch(rows, model => byModel.get(model)!).api, {
    ...virginia, layers: ['usable-lift-agl'], validTimeMs: explicitFutureMs, now: () => openAt10zMs, signal: new AbortController().signal,
  });
  expect(future?.build.manifest.model).toBe('wrf-va-1km');
  expect(future?.frame.id).toBe('f014');

  // Globe view preserves GFS preference without sampling.
  const globeFetch = autoFetch(rows, model => byModel.get(model)!);
  const globeSel = await resolveAutoBuild(globeFetch.api, {
    ...virginia, bounds: [-180, -60, 180, 75], globe: true,
    layers: ['usable-lift-agl'], now: () => oneMinBeforeMs, signal: new AbortController().signal,
  });
  expect(globeSel?.build.manifest.model).toBe('gfs');
  expect(globeFetch.paths().some(path => path.endsWith('/sample'))).toBe(false);

  // Offline (catalog rows omit freshness and /sample fails): still prefers covering RRFS over future-only WRF-VA,
  // and falls back to future-only WRF-VA when no covering model is held.
  const offlineRows = rows.map(({ freshness: _freshness, ...row }) => row);
  const offlineApi = (catalogRows: typeof offlineRows) => {
    const base = autoFetch(catalogRows, model => byModel.get(model)!);
    return new ApiClient({
      baseUrl: 'https://api.test', retryDelayMs: 0,
      fetchImpl: async (input, init) => pathOf(input).endsWith('/sample') ? new Response(null, { status: 404 }) : base.fetchImpl(input, init),
    });
  };
  const offlineCovering = await resolveAutoBuild(offlineApi(offlineRows), {
    ...virginia, bounds: vaBounds, layers: ['usable-lift-agl'], now: () => oneMinBeforeMs, signal: new AbortController().signal,
  });
  expect(offlineCovering?.build.manifest.model).toBe('rrfs');
  expect(offlineCovering?.frame.id).toBe('f012');

  const offlineFutureOnly = await resolveAutoBuild(offlineApi(offlineRows.slice(0, 1)), {
    ...virginia, bounds: vaBounds, layers: ['usable-lift-agl'], now: () => oneMinBeforeMs, signal: new AbortController().signal,
  });
  expect(offlineFutureOnly?.build.manifest.model).toBe('wrf-va-1km');
  expect(offlineFutureOnly?.frame.id).toBe('f013');
});

it('does not re-attempt failed covering models on Auto open when Pass 1 fails or falls back to deferred future-only runs', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(autoTime(10)));
  const virginia = { lat: 38.7, lon: -78.5 };
  const vaBounds = [-79.405534, 38.183827, -77.594466, 39.212755] as const;
  const wrfVa = autoBuild('wrf-va-1km', vaBounds, [13, 14, 15, 16]);
  wrfVa.manifest.cycle = autoTime(12);
  const rrfsVa = autoBuild('rrfs', [-134.121428, 21.122192, -60.891244, 52.628704], [10, 11, 12, 13, 14, 15]);
  rrfsVa.manifest.cycle = autoTime(10);
  const gfsVa = autoBuild('gfs', [-180, -55, 180, 65], [6, 12, 18, 24]);
  gfsVa.manifest.cycle = autoTime(6);
  const oneMinBeforeMs = Date.parse(autoTime(13)) - 60_000;

  // 1. No future-only models deferred + covering models fail /latest: Pass 2 does not run, each /latest is attempted once.
  const coveringRows = [autoCatalogRow(rrfsVa.manifest, 2999), autoCatalogRow(gfsVa.manifest, 27_800)];
  const failingLatest = vi.fn<typeof fetch>(async input => {
    if (pathOf(input).endsWith('/catalog')) return Response.json({ models: coveringRows });
    return new Response(null, { status: 404 });
  });
  const empty = await resolveAutoBuild(new ApiClient({ baseUrl: 'https://api.test', fetchImpl: failingLatest, retryDelayMs: 0 }), {
    ...virginia, layers: ['usable-lift-agl'], now: () => oneMinBeforeMs, signal: new AbortController().signal,
  });
  expect(empty).toBeNull();
  expect(failingLatest.mock.calls.map(([input]) => pathOf(input))).toEqual([
    '/v1/catalog', '/v1/models/rrfs/latest', '/v1/models/gfs/latest',
  ]);

  // 2. Covering RRFS fails /sample with unavailable + future-only WRF-VA deferred via catalog freshness:
  // Pass 2 tries only WRF-VA and does not re-probe RRFS.
  const mixedRows = [autoCatalogRow(wrfVa.manifest, 1000), autoCatalogRow(rrfsVa.manifest, 2999)];
  const byModel = new Map([wrfVa, rrfsVa].map(build => [build.manifest.model, build]));
  const mixed = autoFetch(mixedRows, model => byModel.get(model)!, (payload, model) => {
    if (model === 'rrfs') blank('unavailable')(payload);
  });
  const fallback = await resolveAutoBuild(mixed.api, {
    ...virginia, layers: ['usable-lift-agl'], now: () => oneMinBeforeMs, signal: new AbortController().signal,
  });
  expect(fallback?.build.manifest.model).toBe('wrf-va-1km');
  expect(fallback?.frame.id).toBe('f013');
  expect(mixed.paths()).toEqual([
    '/v1/catalog',
    '/v1/models/rrfs/latest',
    `/v1/models/rrfs/runs/${rrfsVa.manifest.buildId}/sample`,
    '/v1/models/wrf-va-1km/latest',
    `/v1/models/wrf-va-1km/runs/${wrfVa.manifest.buildId}/sample`,
  ]);

  // 3. Same when catalog omits freshness (WRF-VA deferred after fetching manifest) and RRFS fails /latest:
  // Pass 2 reuses cached WRF-VA build and does not re-fetch RRFS /latest.
  const noFreshnessRows = mixedRows.map(({ freshness: _freshness, ...row }) => row);
  const noFreshnessFetch = vi.fn<typeof fetch>(async input => {
    const path = pathOf(input), model = path.split('/')[3]!;
    if (path.endsWith('/catalog')) return Response.json({ models: noFreshnessRows });
    if (model === 'rrfs') return new Response(null, { status: 404 });
    if (path.endsWith('/latest')) return Response.json(fixtureLatest(wrfVa.manifest));
    return Response.json(fixturePointSample(wrfVa, String(input)));
  });
  const noFreshnessSel = await resolveAutoBuild(new ApiClient({ baseUrl: 'https://api.test', fetchImpl: noFreshnessFetch, retryDelayMs: 0 }), {
    ...virginia, layers: ['usable-lift-agl'], now: () => oneMinBeforeMs, signal: new AbortController().signal,
  });
  expect(noFreshnessSel?.build.manifest.model).toBe('wrf-va-1km');
  expect(noFreshnessSel?.frame.id).toBe('f013');
  expect(noFreshnessFetch.mock.calls.map(([input]) => pathOf(input))).toEqual([
    '/v1/catalog',
    '/v1/models/wrf-va-1km/latest',
    '/v1/models/rrfs/latest',
    `/v1/models/wrf-va-1km/runs/${wrfVa.manifest.buildId}/sample`,
  ]);
});

it('ranks held Auto build by its own manifest freshness, rolls over to a newer catalog build, and preserves offline fallback', async () => {
  const iconBounds = [-23.5, 29.5, 62.5, 70.5] as const;
  const gfsBounds = [-180, -55, 180, 65] as const;
  const nowMs = Date.parse(autoTime(19));
  vi.spyOn(Date, 'now').mockReturnValue(nowMs);
  const validTimeMs = Date.parse(autoTime(24));
  const runBuild = (model: string, bounds: readonly [number, number, number, number], hours: number[], cycleHour: number, buildId: string) => {
    const frames = hours.map(hour => ({ id: `f${String(hour).padStart(3, '0')}`, validTime: autoTime(hour), intervalStart: autoTime(hour - 1), intervalEnd: autoTime(hour) }));
    const build = fixtureBuild({ model, buildId, frames, mapFrameCount: frames.length, createdAt: autoTime(cycleHour), cycle: autoTime(cycleHour), expiresAt: autoTime(96), layers: ['usable-lift-msl', 'usable-lift-agl', 'precip-rate'] });
    build.manifest.descriptors.bounds = [...bounds];
    return build;
  };

  const heldIcon00z = runBuild('icon-eu', iconBounds, [1, 18, 24, 36], 0, '20261031T000000Z-00000000-0000-4000-8000-000000000001');
  const freshIcon12z = runBuild('icon-eu', iconBounds, [18, 24, 36, 48], 12, '20261031T120000Z-00000000-0000-4000-8000-000000000002');
  const freshGfs12z = runBuild('gfs', gfsBounds, [18, 24, 36, 48], 12, '20261031T120000Z-00000000-0000-4000-8000-000000000003');

  const freshCatalog = [
    { ...autoCatalogRow(freshIcon12z.manifest, 6500), latestBuildId: freshIcon12z.manifest.buildId },
    { ...autoCatalogRow(freshGfs12z.manifest, 27_800), latestBuildId: freshGfs12z.manifest.buildId },
  ];

  // 1. Rollover: newer 12Z catalog ICON-EU is tried as a separate candidate and replaces stale held 00Z ICON-EU.
  const rolloverBuilds = new Map([['icon-eu', freshIcon12z], ['gfs', freshGfs12z]]);
  const rollover = autoFetch(freshCatalog, model => rolloverBuilds.get(model)!);
  const rolled = await resolveAutoBuild(rollover.api, {
    ...REGION_A_POINT, layers: ['usable-lift-agl'], validTimeMs, now: () => nowMs,
    currentBuild: heldIcon00z, signal: new AbortController().signal,
  });
  expect(rolled?.build.manifest.model).toBe('icon-eu');
  expect(rolled?.build.manifest.buildId).toBe(freshIcon12z.manifest.buildId);
  expect(rollover.paths()).toContain('/v1/models/icon-eu/latest');

  // 2. Stale held 00Z ICON-EU does not borrow 12Z catalog freshness: when 12Z ICON-EU /latest fails, fresh 12Z GFS wins.
  const failingIcon = autoFetch(freshCatalog, model => rolloverBuilds.get(model)!);
  const failingIconApi = new ApiClient({
    baseUrl: 'https://api.test', retryDelayMs: 0,
    fetchImpl: async (input, init) => pathOf(input) === '/v1/models/icon-eu/latest'
      ? new Response(null, { status: 404 })
      : failingIcon.fetchImpl(input, init),
  });
  const pickedGfs = await resolveAutoBuild(failingIconApi, {
    ...REGION_A_POINT, layers: ['usable-lift-agl'], validTimeMs, now: () => nowMs,
    currentBuild: heldIcon00z, signal: new AbortController().signal,
  });
  expect(pickedGfs?.build.manifest.model).toBe('gfs');
  expect(pickedGfs?.build.manifest.buildId).toBe(freshGfs12z.manifest.buildId);

  // 3. Lagging /latest pointer serving the held 00Z ICON-EU build also yields to fresh 12Z GFS.
  const laggingBuilds = new Map([['icon-eu', heldIcon00z], ['gfs', freshGfs12z]]);
  const lagging = autoFetch(freshCatalog, model => laggingBuilds.get(model)!);
  const laggedPick = await resolveAutoBuild(lagging.api, {
    ...REGION_A_POINT, layers: ['usable-lift-agl'], validTimeMs, now: () => nowMs,
    currentBuild: heldIcon00z, signal: new AbortController().signal,
  });
  expect(laggedPick?.build.manifest.model).toBe('gfs');
  expect(laggedPick?.build.manifest.buildId).toBe(freshGfs12z.manifest.buildId);

  // 4. Same build ID in catalog reuses held build directly without calling /latest.
  const sameBuild = autoFetch(freshCatalog, model => rolloverBuilds.get(model)!);
  const kept = await resolveAutoBuild(sameBuild.api, {
    ...REGION_A_POINT, layers: ['usable-lift-agl'], validTimeMs, now: () => nowMs,
    currentBuild: freshIcon12z, signal: new AbortController().signal,
  });
  expect(kept?.build.manifest.buildId).toBe(freshIcon12z.manifest.buildId);
  expect(sameBuild.paths()).not.toContain('/v1/models/icon-eu/latest');

  // 5. Held build bounds and valid-time range come from currentBuild.manifest, not the newer catalog entry.
  const narrowHeld = runBuild('icon-eu', [0, 0, 1, 1], [1, 18, 24], 12, '20261031T120000Z-00000000-0000-4000-8000-000000000004');
  const outOfRange = await resolveAutoBuild(failingIconApi, {
    ...REGION_A_POINT, layers: ['usable-lift-agl'], validTimeMs: Date.parse(autoTime(36)), now: () => nowMs,
    currentBuild: narrowHeld, signal: new AbortController().signal,
  });
  expect(outOfRange?.build.manifest.model).toBe('gfs');

  // 6. Offline fallback: when catalog and latest/sample all fail, held 00Z ICON-EU is still preserved.
  const allOffline = new ApiClient({
    baseUrl: 'https://api.test', retryDelayMs: 0,
    fetchImpl: async () => new Response(null, { status: 404 }),
  });
  const offlineCatalogFail = await resolveAutoBuild(allOffline, {
    ...REGION_A_POINT, layers: ['usable-lift-agl'], validTimeMs, now: () => nowMs,
    currentBuild: heldIcon00z, signal: new AbortController().signal,
  });
  expect(offlineCatalogFail?.build.manifest.model).toBe('icon-eu');
  expect(offlineCatalogFail?.build.manifest.buildId).toBe(heldIcon00z.manifest.buildId);

  // 7. Offline fallback when catalog succeeds with 12Z entries, then all /latest and /sample requests fail.
  const latestOffline = new ApiClient({
    baseUrl: 'https://api.test', retryDelayMs: 0,
    fetchImpl: async input => pathOf(input).endsWith('/catalog')
      ? Response.json({ models: freshCatalog })
      : new Response(null, { status: 404 }),
  });
  const offlineLatestFail = await resolveAutoBuild(latestOffline, {
    ...REGION_A_POINT, layers: ['usable-lift-agl'], validTimeMs, now: () => nowMs,
    currentBuild: heldIcon00z, signal: new AbortController().signal,
  });
  expect(offlineLatestFail?.build.manifest.model).toBe('icon-eu');
  expect(offlineLatestFail?.build.manifest.buildId).toBe(heldIcon00z.manifest.buildId);
});

it('keeps finer probed-valid late builds over coarser late builds, unprobed/offshore fallbacks, and never lets a late Field beat a fresh held Lift build', async () => {
  const iconBounds = [-23.5, 29.5, 62.5, 70.5] as const;
  const gfsBounds = [-180, -55, 180, 65] as const;
  const nowMs = Date.parse(autoTime(19));
  vi.spyOn(Date, 'now').mockReturnValue(nowMs);
  const validTimeMs = Date.parse(autoTime(24));
  const runBuild = (model: string, bounds: readonly [number, number, number, number], hours: number[], cycleHour: number, buildId: string, layers: readonly ('usable-lift-msl' | 'usable-lift-agl' | 'bl-convergence' | 'precip-rate')[] = ['usable-lift-msl', 'usable-lift-agl', 'precip-rate']) => {
    const frames = hours.map(hour => ({ id: `f${String(hour).padStart(3, '0')}`, validTime: autoTime(hour), intervalStart: autoTime(hour - 1), intervalEnd: autoTime(hour) }));
    const build = fixtureBuild({ model, buildId, frames, mapFrameCount: frames.length, createdAt: autoTime(cycleHour), cycle: autoTime(cycleHour), expiresAt: autoTime(96), layers: [...layers] });
    build.manifest.descriptors.bounds = [...bounds];
    return build;
  };

  const lateIcon00z = runBuild('icon-eu', iconBounds, [1, 18, 24, 36], 0, '20261031T000000Z-00000000-0000-4000-8000-000000000011');
  const lateGfs00z = runBuild('gfs', gfsBounds, [1, 18, 24, 36], 0, '20261031T000000Z-00000000-0000-4000-8000-000000000012');
  const freshWrf12z = runBuild('av-wrf', REGION_A_BOUNDS, [18, 24, 36], 12, '20261031T120000Z-00000000-0000-4000-8000-000000000013');

  // 1. When catalog omits cycle (or fails) and both ICON-EU and GFS return late 00Z runs, finer ICON-EU beats coarser GFS.
  const noCycleRows = [{ model: 'icon-eu', available: true }, { model: 'gfs', available: true }];
  const bothLateBuilds = new Map([['icon-eu', lateIcon00z], ['gfs', lateGfs00z]]);
  const bothLate = autoFetch(noCycleRows, model => bothLateBuilds.get(model)!);
  const finerLate = await resolveAutoBuild(bothLate.api, {
    ...REGION_A_POINT, layers: ['usable-lift-agl'], validTimeMs, now: () => nowMs, signal: new AbortController().signal,
  });
  expect(finerLate?.build.manifest.model).toBe('icon-eu');

  // 2. Probed-valid late ICON-EU still beats a fresh regional model whose probe returned outside-domain (or failed).
  const mixedCatalog = [
    { ...autoCatalogRow(freshWrf12z.manifest, 3001), latestBuildId: freshWrf12z.manifest.buildId },
    { model: 'icon-eu', available: true },
    { model: 'gfs', available: true },
  ];
  const mixedBuilds = new Map([['av-wrf', freshWrf12z], ['icon-eu', lateIcon00z]]);
  const offshoreBase = autoFetch(mixedCatalog, model => mixedBuilds.get(model)!, (payload, model) => {
    if (model === 'av-wrf') blank('outside-domain')(payload);
  });
  const offshoreApi = new ApiClient({
    baseUrl: 'https://api.test', retryDelayMs: 0,
    fetchImpl: async (input, init) => pathOf(input) === '/v1/models/gfs/latest'
      ? new Response(null, { status: 404 })
      : offshoreBase.fetchImpl(input, init),
  });
  const validOverOffshore = await resolveAutoBuild(offshoreApi, {
    ...REGION_A_POINT, bounds: REGION_A_BOUNDS, layers: ['usable-lift-agl'], validTimeMs, now: () => nowMs, signal: new AbortController().signal,
  });
  expect(validOverOffshore?.build.manifest.model).toBe('icon-eu');

  // 3. When a fresh held Lift build (HRDPS) is waiting for a Field, a lagging RRFS /latest that returns a late 00Z run
  // does not beat the fresh HRDPS build even when no fresh candidates remain.
  const freshHrdps12z = runBuild('hrdps', [-151, 27, -52, 65], [18, 24, 36], 12, '20261031T120000Z-00000000-0000-4000-8000-000000000014');
  const lateRrfs00z = runBuild('rrfs', [-134.121428, 21.122192, -60.891244, 52.628704], [1, 18, 24, 36], 0, '20261031T000000Z-00000000-0000-4000-8000-000000000015', withLines);
  const fieldCatalog = [
    { ...autoCatalogRow(freshHrdps12z.manifest, 2502), latestBuildId: freshHrdps12z.manifest.buildId },
    // Catalog advertises RRFS as fresh 12Z, but /latest serves late 00Z.
    { ...autoCatalogRow(lateRrfs00z.manifest, 2999), cycle: autoTime(12), latestBuildId: '20261031T120000Z-00000000-0000-4000-8000-000000000016' },
  ];
  const fieldBuilds = new Map([['hrdps', freshHrdps12z], ['rrfs', lateRrfs00z]]);
  const fieldFetch = autoFetch(fieldCatalog, model => fieldBuilds.get(model)!);
  const keptFreshLift = await resolveAutoBuild(fieldFetch.api, {
    ...washington, layers: ['usable-lift-agl'], field: 'bl-convergence', validTimeMs, now: () => nowMs, signal: new AbortController().signal,
  });
  expect(keptFreshLift?.build.manifest.model).toBe('hrdps');
});

it('drops a device fallback that expires during the next stalled probe', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(autoTime(0)));
  const api = new ApiClient({ baseUrl: 'https://api.test', fetchImpl: async input =>
    pathOf(input).endsWith('/catalog') ? Response.json({ models: models.slice(1, 3) }) : new Promise(() => {}) });
  const first = { ...regionA, fromDevice: true, expiresAtMs: Date.now() + 1_500 };
  vi.spyOn(api, 'latest').mockImplementation(async model => model === regionA.manifest.model ? first : { ...regional, fromDevice: true });
  const selection = resolveAt(api, { mapStartup: true });
  await vi.advanceTimersByTimeAsync(2_000);
  expect((await selection)?.build.manifest.model).toBe('icon-eu');
});

it('shares one device deadline between a negative Field probe and stalled Lift', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(autoTime(0)));
  const build = autoBuild('av-wrf', REGION_A_BOUNDS, [1, 18, 36], 3, ['usable-lift-agl', 'precip-rate']);
  const fetchImpl = vi.fn<typeof fetch>(async input => {
    if (pathOf(input).endsWith('/catalog')) return Response.json({ models: [models[2]!] });
    if (!String(input).includes('precip-rate')) return new Promise(() => {});
    await new Promise(done => setTimeout(done, 750));
    const payload = fixturePointSample(build, String(input));
    blank('unavailable')(payload);
    return Response.json(payload);
  });
  const api = new ApiClient({ baseUrl: 'https://api.test', fetchImpl });
  vi.spyOn(api, 'latest').mockResolvedValue({ ...build, fromDevice: true });
  const selection = resolveAt(api, { field: 'precip-rate', mapStartup: true });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
  expect((await selection)?.build.manifest.model).toBe('av-wrf');
});

it('keeps a live confirmed grid ahead of a stalled device fallback when the finer answer expires', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(autoTime(19)));
  const rows = ['hrdps', 'rrfs', 'gfs'].map(model => ({ model, cycle: autoTime(12), available: true }));
  const api = new ApiClient({ baseUrl: 'https://api.test', fetchImpl: async input => {
    const path = pathOf(input);
    if (path.endsWith('/catalog')) return Response.json({ models: rows });
    const model = path.split('/')[3]!;
    if (model === 'gfs') return new Promise(() => {});
    return Response.json(fixturePointSample(autoBuild(model, [-130, 40, -110, 55], [1, 18, 36]), String(input)));
  } });
  vi.spyOn(api, 'latest').mockImplementation(async model => ({
    ...autoBuild(model, [-130, 40, -110, 55], [1, 18, 36]), fromDevice: true,
    expiresAtMs: Date.now() + (model === 'hrdps' ? 500 : 60_000)
  }));
  const selection = resolveAt(api, { lat: 47.6, lon: -122.3, mapStartup: true });
  await vi.advanceTimersByTimeAsync(1_000);
  expect((await selection)?.build.manifest.model).toBe('rrfs');
});

it('resolves stalled Auto requests within ~30 s, asks each model at most once across passes, keeps device winners, and aborts at once', async () => {
  vi.useFakeTimers();
  try {
    const innsbruck = { lat: 47.269, lon: 11.404, bounds: [10, 46, 13, 48] as const };
    const nowMs = Date.parse(autoTime(18));
    vi.setSystemTime(nowMs);

    // 1. All requests stall (including clamped second pass with validTimeMs + bounds): resolves in 30 s (15 s catalog + 15 s parallel round), each model asked once.
    const stalledPaths: string[] = [];
    const stalledFetch = vi.fn<typeof fetch>((input, init) => {
      stalledPaths.push(pathOf(input));
      return new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      });
    });
    const stalledApi = new ApiClient({ baseUrl: 'https://api.test', fetchImpl: stalledFetch });
    const startMs = Date.now();
    const stalled = resolveAutoBuild(stalledApi, {
      ...innsbruck, validTimeMs: Date.parse(autoTime(36)), layers: ['usable-lift-agl'], now: () => Date.now(), signal: new AbortController().signal,
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await stalled).toBeNull();
    expect(Date.now() - startMs).toBe(30_000);
    const latestCalls = stalledPaths.filter(p => p.endsWith('/latest'));
    expect(latestCalls.length).toBeGreaterThan(1);
    expect(new Set(latestCalls).size).toBe(latestCalls.length);

    // 2. One model held on the device still wins when all others stall, and candidate order holds when multiple answer.
    const gfsBuild = autoBuild('gfs', [-180, -90, 180, 90], [1, 18, 36]);
    const iconBuild = autoBuild('icon-eu', [-23.5, 29.5, 62.5, 70.5], [1, 18, 36]);
    const deviceHeaders = { 'x-av-device': '1' };
    const deviceFetch = (available: ReadonlyMap<string, Build>): typeof fetch => (input, init) => {
      const path = pathOf(input), model = path.split('/')[3];
      const hit = model ? available.get(model) : undefined;
      if (hit && path.endsWith('/latest')) return Promise.resolve(Response.json(fixtureLatest(hit.manifest), { headers: deviceHeaders }));
      if (hit && path.includes('/runs/') && !path.endsWith('/sample')) return Promise.resolve(Response.json(hit.manifest, { headers: deviceHeaders }));
      if (hit && path.endsWith('/sample')) return Promise.resolve(Response.json(fixturePointSample(hit, String(input)), { headers: deviceHeaders }));
      return new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      });
    };
    const oneDevice = resolveAutoBuild(new ApiClient({ baseUrl: 'https://api.test', fetchImpl: deviceFetch(new Map([['gfs', gfsBuild]])) }), {
      ...innsbruck, validTimeMs: nowMs, layers: ['usable-lift-agl'], now: () => Date.now(), signal: new AbortController().signal,
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await oneDevice)?.build.manifest.model).toBe('gfs');

    const twoDevice = resolveAutoBuild(new ApiClient({ baseUrl: 'https://api.test', fetchImpl: deviceFetch(new Map([['gfs', gfsBuild], ['icon-eu', iconBuild]])) }), {
      ...innsbruck, validTimeMs: nowMs, layers: ['usable-lift-agl'], now: () => Date.now(), signal: new AbortController().signal,
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await twoDevice)?.build.manifest.model).toBe('icon-eu');

    // 3. An abort while stalled throws at once without waiting for the request timeout.
    const abortController = new AbortController();
    const abortStart = Date.now();
    const aborted = resolveAutoBuild(new ApiClient({ baseUrl: 'https://api.test', fetchImpl: stalledFetch }), {
      ...innsbruck, layers: ['usable-lift-agl'], now: () => Date.now(), signal: abortController.signal,
    });
    const rejected = expect(aborted).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(16_000);
    abortController.abort(new DOMException('Aborted', 'AbortError'));
    await rejected;
    expect(Date.now() - abortStart).toBe(16_000);
  } finally {
    vi.useRealTimers();
  }
});
