import { waitFor } from '~tests/wait-for.js';
import { describe, expect, it, vi } from 'vitest';
import { ApiClient } from './client-api';
import { MAX_POINT_RESPONSE_BYTES, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, SUPPORT_CUMULUS, estimateProfileResponseBytes, manifestV5Schema, maxProfileFrames, projectClientManifest } from '@av/contracts';
import { WIND_FINE_CELL_BYTES, encodeTileMask, liftOverviewLayout, liftOverviewStrides, toBytePlanes, windLayout } from '@av/contracts/wind-data';
import { pointLiftExpectation, pointSelection, pointSeriesSelection } from './client-point';
import { PointTerrainCache } from './client-point-terrain';
import type { PinnedBuild, PointSeries } from './client-types';
import { fixturePointBuild, fixturePointFetch, fixtureProfileBuild, hourlyOutlookPointBuild, outlookPointBuild, retainedProfileBuild, retainedPointBuild, fixturePointSample, fixtureProfileResponse } from '~tests/client-point-fixture';
import { bytesResponse, deferred, fakeFetch, jsonResponse, slowCancelResponse, untilAbort } from '~tests/client-fetch';
import { nativeTileDescriptors } from '~tests/forecast-fixture';

const point = { lat: 32.9, lon: -117.25 }, API = 'https://api.test';
const body = (value: unknown) => new Response(JSON.stringify(value));
type Route = (url: URL, init?: RequestInit) => Response | Promise<Response> | undefined | Promise<Response | undefined>;
/** A point API whose fetch answers through `route`, then the build's fixture payload. */
function pointApi(build: PinnedBuild, route?: Route, options: Partial<ConstructorParameters<typeof ApiClient>[0]> = {}) {
  const fetchImpl = fakeFetch(async (input, init) => (await route?.(new URL(input), init)) ?? body(fixturePointFetch(build, input)));
  const api = new ApiClient({ baseUrl: API, fetchImpl, now: () => Date.parse(build.manifest.createdAt), retryDelayMs: 0, ...options });
  return { fetchImpl, api, loader: api.pointSeries(build, point) };
}
function setup() {
  const build = retainedPointBuild();
  return { build, ...pointApi(build) };
}
const progress = () => vi.fn<(series: PointSeries, total: number, loading: boolean) => void>();
const isPath = (url: URL, end: string, frame?: string) => url.pathname.endsWith(end) && (frame === undefined || url.searchParams.get('frame') === frame);
const frameParam = (input: unknown) => new URL(String(input)).searchParams.get('frame')!.split(',');

describe('cached point forecast pages', () => {
  it('only adds visibility to supported profiles when requested, with no extra page', async () => {
    for (const supported of [true, false]) {
      const build = fixtureProfileBuild({ frameHours: [1, 2], ...(!supported && { layers: ['usable-lift-agl', 'precip-rate'] }) });
      const { api, fetchImpl, loader } = pointApi(build);
      const normal = await loader.load('day');
      const calls = fetchImpl.mock.calls.length;
      expect(normal.layers).not.toContain('visibility');
      fetchImpl.mockClear();
      const series = await api.pointSeries(build, point, { visibility: true }).load('day');
      expect(fetchImpl).toHaveBeenCalledTimes(calls);
      for (const [input] of fetchImpl.mock.calls) {
        const url = new URL(String(input));
        expect(url.searchParams.get('layers')!.split(',').includes('visibility')).toBe(supported && isPath(url, '/profile'));
      }
      if (supported) expect(series.frames[0]!.layers.visibility).toMatchObject({ status: 'valid', value: 0, interpolated: false });
      else expect(series).toEqual(normal);
    }
  });

  it('forwards visibility in non-profile pointSelection and in pointSeriesSelection', () => {
    const withVis = fixturePointBuild({ layers: ['usable-lift-agl', 'precip-rate', 'visibility'] });
    const withoutVis = fixturePointBuild({ layers: ['usable-lift-agl', 'precip-rate'] });
    expect(pointSelection(withVis).layers).not.toContain('visibility');
    expect(pointSelection(withVis, true).layers).toContain('visibility');
    expect(pointSelection(withVis, true).sample.layers).toContain('visibility');
    expect(pointSelection(withoutVis, true).layers).not.toContain('visibility');
    expect(pointSeriesSelection(withVis, 'day').layers).not.toContain('visibility');
    expect(pointSeriesSelection(withVis, 'day', true).layers).toContain('visibility');
    const profiled = fixtureProfileBuild({ frameHours: [1, 2] });
    expect(pointSeriesSelection(profiled, 'forecast').layers).not.toContain('visibility');
    expect(pointSeriesSelection(profiled, 'forecast', true).layers).toContain('visibility');
  });

  it('pages native profiles within the byte budget and merges fine-surface lift', async () => {
    const max = maxProfileFrames(30, 24);
    expect(estimateProfileResponseBytes(max, 30, 24)).toBeLessThanOrEqual(MAX_POINT_RESPONSE_BYTES);
    expect(estimateProfileResponseBytes(max + 1, 30, 24)).toBeGreaterThan(MAX_POINT_RESPONSE_BYTES);
    const build = retainedProfileBuild(), m = build.manifest;
    if (m.version !== 5) throw new Error('Expected v5');
    const { fetchImpl, loader } = pointApi(build), series = await loader.load('forecast');
    const urls = fetchImpl.mock.calls.map(([input]) => new URL(String(input))), profiles = urls.filter(url => isPath(url, '/profile'));
    expect(profiles.length).toBeGreaterThan(1);
    for (const url of profiles) {
      const frames = url.searchParams.get('frame')!.split(','), layers = url.searchParams.get('layers')!.split(',');
      expect(estimateProfileResponseBytes(frames.length, 4, layers.length)).toBeLessThanOrEqual(MAX_POINT_RESPONSE_BYTES);
      expect(layers).not.toContain('mslp-hpa');
      expect(layers).not.toContain('sensible-heat-flux');
      expect(layers).not.toContain('latent-heat-flux');
    }
    const fineFrames = urls.filter(url => isPath(url, '/sample')).flatMap(url => url.searchParams.get('frame')!.split(','));
    expect(fineFrames).toEqual(m.frames.slice(0, m.mapFrameCount).map(frame => frame.id));
    expect(series.frames.every(frame => frame.profile?.status === 'valid' && frame.derived !== undefined)).toBe(true);
    expect(series.frames[0]?.layers['usable-lift-msl']).toMatchObject({ surfaceId: 'gfs-fine' });
    expect(series.frames.at(-1)?.layers['usable-lift-msl']).toBeUndefined();
    expect(series.layers).toContain('usable-lift-msl');
    expect(series.layers).toContain('cloud-cover-total');
    expect(series.layers).toContain('cloud-cover-low');
    expect(pointSeriesSelection(build, 'forecast').layers).toEqual(series.layers);
  });

  it('reads only the frames asked for', async () => {
    const build = retainedProfileBuild(), wanted = new Set(build.manifest.frames.slice(2, 5).map(frame => frame.id));
    const { fetchImpl, loader } = pointApi(build), series = await loader.load('forecast', undefined, { only: wanted });
    const asked = fetchImpl.mock.calls.flatMap(([input]) => new URL(String(input)).searchParams.get('frame')?.split(',') ?? []);
    expect(new Set(asked)).toEqual(wanted);
    expect(series.frames.map(frame => frame.id)).toEqual([...wanted]);
  });

  it.each([{ lift: [] }, { lift: ['usable-lift-agl'] }] as const)('requests only the lift channels a profiled build publishes ($lift)', async ({ lift }) => {
    // A build without lift needs another tiled layer: precip-rate drawn as native image tiles.
    const build = fixtureProfileBuild({ layers: ['precip-rate', ...lift], frameHours: [1, 2], mapFrameCount: 1, ...(lift.length ? {} : nativeTileDescriptors()) });
    manifestV5Schema.parse(build.manifest);
    const { fetchImpl, loader } = pointApi(build), series = await loader.load('forecast');
    const samples = fetchImpl.mock.calls.map(([input]) => new URL(String(input))).filter(url => isPath(url, '/sample'));
    expect(pointLiftExpectation(build)).toEqual({ layers: lift, frames: new Set(lift.length ? ['f001'] : []) });
    expect(samples.map(url => [url.searchParams.get('frame'), url.searchParams.get('layers')])).toEqual(lift.length ? [['f001', lift[0]]] : []);
    expect(series.layers).toEqual([...lift, 'precip-rate']);
    expect(series.frames.map(frame => frame.profile?.status)).toEqual(['valid', 'valid']);
    expect(series.frames[0].layers['usable-lift-agl']?.value).toBe(lift.length ? 500 : undefined);
    expect(series.frames[1].layers['usable-lift-agl']).toBeUndefined();
  });

  it('pages the native horizon without counting a cached map prefix against its budget', async () => {
    const build = fixtureProfileBuild({ frameHours: Array.from({ length: 24 }, (_, i) => i + 1), mapFrameCount: 2 });
    build.manifest.descriptors.maxSampleValues = 2;
    const { fetchImpl, loader } = pointApi(build);
    await loader.load('day');
    const before = fetchImpl.mock.calls.length, series = await loader.load('forecast');
    const urls = fetchImpl.mock.calls.slice(before).map(([input]) => new URL(String(input)));
    expect(series.frames).toHaveLength(24);
    expect(urls.map(url => [url.pathname.split('/').at(-1), url.searchParams.get('frame')?.split(',').length])).toEqual([['profile', 22]]);
  });

  it('publishes selected and remaining lift samples independently of a pending profile', async () => {
    const build = fixtureProfileBuild({ frameHours: [1, 2], mapFrameCount: 2 }), gate = deferred();
    const { fetchImpl, api } = pointApi(build, async url => { if (isPath(url, '/profile', 'f002')) await gate.promise; return undefined; });
    const onProgress = progress(), pending = api.pointSeries(build, point).load('day', undefined, { frameId: 'f002', onProgress });
    try {
      await waitFor(() => expect(onProgress).toHaveBeenCalledTimes(2));
      const requests = fetchImpl.mock.calls.map(([input]) => new URL(String(input)));
      expect(requests.map(url => [url.pathname.split('/').at(-1), url.searchParams.get('frame')])).toEqual([['sample', 'f002'], ['profile', 'f002'], ['sample', 'f001']]);
      const [early, total, loading] = onProgress.mock.calls[0]!;
      expect(early.frames.map(frame => frame.id)).toEqual(['f002']);
      expect(early.frames[0].layers).toEqual(fixturePointSample(build, String(requests[0])).frames[0].layers);
      expect(early.frames[0].profile).toBeUndefined();
      expect([total, loading]).toEqual([2, true]);
      expect(onProgress.mock.calls[1]![0].frames.map(frame => [frame.id, frame.layers['usable-lift-agl'].value, frame.profile])).toEqual([
        ['f001', 500, undefined], ['f002', 500, undefined]
      ]);
    } finally { gate.resolve(); }
    const series = await pending;
    expect(series.frames.map(frame => frame.id)).toEqual(['f001', 'f002']);
    expect(series.frames[1].layers['usable-lift-agl']).toEqual(onProgress.mock.calls[0]![0].frames[0].layers['usable-lift-agl']);
    expect(series.frames[1].profile?.status).toBe('valid');
    expect(onProgress.mock.lastCall).toEqual([series, 2, false]);
  });

  it.each([200, 429])('waits for the selected lift response (%s) while profile pages continue', async status => {
    const build = fixtureProfileBuild({ frameHours: [1, 2], mapFrameCount: 2 }), lift = deferred(), profile = deferred();
    const { fetchImpl, api } = pointApi(build, async url => {
      if (isPath(url, '/sample', 'f002')) {
        await lift.promise;
        if (status !== 200) return new Response(null, { status });
      }
      if (isPath(url, '/profile', 'f001')) await profile.promise;
      return undefined;
    });
    const onProgress = progress(), pending = api.pointSeries(build, point).load('day', undefined, { frameId: 'f002', onProgress });
    const settled = status === 200 ? expect(pending).resolves.toBeDefined() : expect(pending).rejects.toMatchObject({ status });
    try {
      await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(3));
      expect(onProgress).not.toHaveBeenCalled();
      lift.resolve();
      await waitFor(() => expect(onProgress).toHaveBeenCalled());
      const [early, total, loading] = onProgress.mock.calls[0]!;
      expect(early.frames.map(frame => frame.id)).toEqual(['f002']);
      expect(early.frames[0].profile?.status).toBe('valid');
      expect(early.frames[0].layers['usable-lift-agl']?.value).toBe(status === 200 ? 500 : undefined);
      expect([total, loading]).toEqual([2, true]);
    } finally { lift.resolve(); profile.resolve(); }
    await settled;
  });

  it('publishes the selected point-only profile independently of pending map samples', async () => {
    const build = fixtureProfileBuild({ frameHours: [1, 2], mapFrameCount: 1 }), gate = deferred();
    const { api } = pointApi(build, async url => { if (isPath(url, '/sample')) await gate.promise; return undefined; });
    const onProgress = progress(), pending = api.pointSeries(build, point).load('forecast', undefined, { frameId: 'f002', onProgress });
    try {
      await waitFor(() => expect(onProgress).toHaveBeenCalled());
      const [early, total, loading] = onProgress.mock.calls[0]!;
      expect(early.frames.map(frame => frame.id)).toEqual(['f002']);
      expect(early.frames[0].profile?.status).toBe('valid');
      expect([total, loading]).toEqual([2, true]);
    } finally { gate.resolve(); }
    await pending;
  });

  it.each(['f001', 'f002,f003'])('retains sample pages after a failed profile page (%s) and fetches only missing profiles on reload', async failedFrames => {
    const build = fixtureProfileBuild({ frameHours: [1, 2, 3], mapFrameCount: 2 });
    let fail = true;
    const { fetchImpl, loader } = pointApi(build, url => fail && isPath(url, '/profile', failedFrames) ? new Response(null, { status: 429 }) : undefined);
    const onProgress = progress();
    await expect(loader.load('forecast', undefined, { onProgress })).rejects.toMatchObject({ status: 429 });
    const [partial, total, loading] = onProgress.mock.lastCall!;
    expect(partial.frames.map(frame => frame.id)).toEqual(['f001', 'f002']);
    expect(partial.frames.map(frame => frame.layers['usable-lift-agl'].value)).toEqual([500, 500]);
    expect(partial.frames[0].profile?.status).toBe(failedFrames === 'f001' ? undefined : 'valid');
    expect(partial.frames[1].profile).toBeUndefined();
    expect([total, loading]).toEqual([3, false]);
    fail = false;
    const settled = fetchImpl.mock.calls.length, recovered = await loader.load('forecast');
    expect(recovered.frames.map(frame => frame.profile?.status)).toEqual(['valid', 'valid', 'valid']);
    const retry = fetchImpl.mock.calls.slice(settled).map(([input]) => new URL(String(input)));
    expect(retry.every(url => isPath(url, '/profile'))).toBe(true);
    expect(retry.flatMap(url => url.searchParams.get('frame')!.split(','))).toEqual(failedFrames === 'f001' ? ['f001', 'f002', 'f003'] : ['f002', 'f003']);
  });

  it('rejects a profile completing after expiry without publishing or reusing it', async () => {
    const build = fixtureProfileBuild({ frameHours: [1], mapFrameCount: 1 }), gate = deferred();
    let now = Date.parse(build.manifest.createdAt);
    const { fetchImpl, loader } = pointApi(build, async url => { if (isPath(url, '/profile')) await gate.promise; return undefined; }, { now: () => now });
    const onProgress = vi.fn(), pending = expect(loader.load('day', undefined, { onProgress })).rejects.toThrow('Build expired');
    await waitFor(() => expect(onProgress).toHaveBeenCalledOnce());
    now = build.expiresAtMs;
    gate.resolve();
    await pending;
    expect(onProgress).toHaveBeenCalledOnce();
    await expect(loader.load('day')).rejects.toThrow('Build expired');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('reuses selected lift while a superseded profile response is discarded', async () => {
    const build = fixtureProfileBuild({ frameHours: [1, 2, 3], mapFrameCount: 2 }), gate = deferred();
    let firstProfile = true;
    const { fetchImpl, loader } = pointApi(build, async url => {
      if (isPath(url, '/profile') && firstProfile) { firstProfile = false; await gate.promise; }
      return undefined;
    });
    const onProgress = vi.fn(), superseded = expect(loader.load('forecast', undefined, { onProgress })).rejects.toThrow();
    await waitFor(() => expect(onProgress).toHaveBeenCalledTimes(2));
    const day = await loader.load('day');
    await superseded;
    gate.resolve();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(day.frames.map(frame => frame.profile?.status)).toEqual(['valid', 'valid']);
    expect(onProgress).toHaveBeenCalledTimes(2);
    const fineFrames = fetchImpl.mock.calls.map(([input]) => new URL(String(input))).filter(url => isPath(url, '/sample')).map(url => url.searchParams.get('frame'));
    expect(fineFrames).toEqual(['f001', 'f002']);
  });

  it.each(['sample-first', 'profile-first'])('keeps bilinear lift, wind and cloud cells alongside native profile diagnostics (%s)', async order => {
    const build = fixtureProfileBuild({ frameHours: [1, 2], mapFrameCount: 2 }), gate = deferred();
    const { fetchImpl, loader } = pointApi(build, async url => {
      const sample = isPath(url, '/sample');
      if (sample === (order === 'profile-first')) await gate.promise;
      const payload = sample ? fixturePointSample(build, String(url)) : fixtureProfileResponse(build, String(url));
      for (const frame of payload.frames) {
        const cell = (value: number, support = 0) => ({ value, status: 'valid' as const, support, interpolated: sample, surfaceId: 'gfs-native' });
        Object.assign(frame.layers, {
          'wind-10m-u': cell(0), 'wind-10m-v': cell(sample ? 2.36 : -4), 'wind-gust-10m': cell(sample ? 8.275 : 10.5),
          'thermal-velocity': sample ? cell(2.35, SUPPORT_CUMULUS) : cell(2.95), 'surface-lcl-msl': cell(sample ? 2420.4 : 2470.7)
        });
      }
      return body(payload);
    });
    const pending = loader.load('day', undefined, { frameId: 'f001' });
    await waitFor(() => expect(fetchImpl.mock.calls.length).toBeGreaterThanOrEqual(2));
    gate.resolve();
    const series = await pending;
    const samples = fetchImpl.mock.calls.map(([input]) => new URL(String(input))).filter(url => isPath(url, '/sample'));
    expect(samples).toHaveLength(2);
    expect(samples[0]!.searchParams.get('layers')!.split(',')).toEqual(expect.arrayContaining(['usable-lift-msl', 'usable-lift-agl', 'wind-10m-u', 'wind-10m-v', 'wind-gust-10m', 'thermal-velocity', 'surface-lcl-msl']));
    expect(series.frames).toHaveLength(2);
    for (const frame of series.frames) {
      expect(frame.layers).toMatchObject({
        'wind-10m-v': { value: 2.36, interpolated: true }, 'wind-gust-10m': { value: 8.275 },
        'thermal-velocity': { value: 2.35, support: SUPPORT_CUMULUS, interpolated: true },
        'surface-lcl-msl': { value: 2420.4, interpolated: true }, 'bl-mean-wind-u': { value: 2, interpolated: false }
      });
      expect(frame.profile?.status).toBe('valid');
      expect(frame.derived).toMatchObject({ effectiveCloudLimitM: 2800, wind10mSpeedMps: 5 });
    }
  });

  it('publishes the selected hour before the remaining 23-frame page and reuses the complete range', async () => {
    const { build, fetchImpl, loader } = setup(), selected = build.manifest.frames[19].id, gate = deferred();
    const updates: PointSeries[] = [], totals: number[] = [];
    fetchImpl.mockImplementation(async input => {
      if (fetchImpl.mock.calls.length === 2) await gate.promise;
      return body(fixturePointSample(build, String(input)));
    });
    const pending = loader.load('day', undefined, { frameId: selected, onProgress(series, total) { updates.push(series); totals.push(total); } });
    await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
    expect(updates).toHaveLength(1);
    expect(updates[0].frames.map(frame => frame.id)).toEqual([selected]);
    expect(updates[0].layers).toHaveLength(11);
    expect(totals).toEqual([24]);
    const requests = fetchImpl.mock.calls.map(([input]) => frameParam(input));
    expect(requests.map(ids => ids.length)).toEqual([1, 23]);
    expect(requests[1]).not.toContain(selected);
    gate.resolve();
    expect((await pending).frames).toHaveLength(24);
    expect(updates[1].frames.map(frame => frame.id)).toEqual(build.manifest.frames.slice(0, 24).map(frame => frame.id));
    await loader.load('day');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('loads all 40 irregular map frames through three bounded pages with the selected hour first', async () => {
    const hours = [...Array.from({ length: 24 }, (_, i) => i + 1), ...Array.from({ length: 16 }, (_, i) => 27 + i * 3)];
    const build = fixturePointBuild({ frameHours: [...hours, 75, 78], mapFrameCount: 40 });
    const { fetchImpl, loader } = pointApi(build, url => body(fixturePointSample(build, String(url)))), onProgress = vi.fn();
    const series = await loader.load('day', undefined, { frameId: 'f072', onProgress });
    expect(series.frames.map(frame => frame.id)).toEqual(hours.map(hour => `f${String(hour).padStart(3, '0')}`));
    expect(onProgress.mock.calls.map(([view, total]) => [view.frames.length, total])).toEqual([[1, 40], [24, 40], [40, 40]]);
    const frames = fetchImpl.mock.calls.map(([input]) => frameParam(input));
    expect(frames.map(page => page.length)).toEqual([1, 23, 16]);
    expect(frames[0]).toEqual(['f072']);
    expect(frames.flat()).toHaveLength(new Set(frames.flat()).size);
    for (const page of frames) expect(page.length * 11).toBeLessThanOrEqual(256);
    expect((await loader.load('forecast')).frames).toHaveLength(42);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    await loader.load('day');
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('prioritizes the selected hour and fetches remaining multi-group native profiles in one parallel wave', async () => {
    const hours = [...Array.from({ length: 24 }, (_, i) => i + 1), ...Array.from({ length: 16 }, (_, i) => 27 + i * 3)];
    const build = fixtureProfileBuild({ frameHours: hours, mapFrameCount: 40 });
    const native = build.manifest.surfaces.find(surface => surface.kind === 'native')!, scalarShard = native.samples.shards[0]!;
    native.samples = { ...native.samples, format: 'frame-group-block-shards-v1', shards: [
      { ...scalarShard, group: 0, firstFrame: 0, frameCount: 24, blockShard: 0 }, { ...scalarShard, group: 1, firstFrame: 24, frameCount: 16, blockShard: 0 }
    ] };
    const profileShard = native.profiles!.groups[0]!.shards[0]!;
    native.profiles!.groups = hours.map((_, index) => ({ group: index, firstFrame: index, frameCount: 1, shards: [
      { ...profileShard, group: index, firstFrame: index, frameCount: 1, key: `builds/${build.manifest.model}/${build.manifest.buildId}/profiles/g${index}/b0.pack` }
    ] }));
    let activeProfiles = 0, peakProfiles = 0;
    const rest = deferred(), profilePages: string[][] = [];
    const { loader } = pointApi(build, async url => {
      if (!isPath(url, '/profile')) return body(fixturePointSample(build, String(url)));
      const page = url.searchParams.get('frame')!.split(',');
      profilePages.push(page);
      if (page.length === 1) return undefined;
      activeProfiles++; peakProfiles = Math.max(peakProfiles, activeProfiles);
      try { await rest.promise; return undefined; } finally { activeProfiles--; }
    });
    const pending = loader.load('day', undefined, { frameId: 'f008', onProgress: vi.fn() });
    try { await waitFor(() => expect(activeProfiles).toBe(7)); } finally { rest.resolve(); }
    const series = await pending;
    expect(peakProfiles).toBe(7);
    expect(profilePages[0]).toEqual(['f008']);
    expect(profilePages.slice(1).map(page => page.length)).toEqual([5, 6, 6, 6, 5, 5, 6]);
    expect(series.frames).toHaveLength(40);
    expect(series.frames.every(frame => frame.profile?.status === 'valid')).toBe(true);

    // Disposing on the selected hour's progress callback never starts the parallel rest wave.
    const closePages: string[][] = [];
    const { loader: closeLoader } = pointApi(build, url => { if (isPath(url, '/profile')) closePages.push(url.searchParams.get('frame')!.split(',')); return undefined; });
    await expect(closeLoader.load('day', undefined, { frameId: 'f008', onProgress: () => closeLoader.dispose() })).rejects.toThrow();
    expect(closePages).toEqual([['f008']]);
  });

  it.each([
    { makeBuild: outlookPointBuild, hours: 72, pages: 9 },
    { makeBuild: hourlyOutlookPointBuild, hours: 104, pages: 15 }
  ])('pages all $hours frames of the 168 h profile forecast', async ({ makeBuild, hours, pages }) => {
    const build = makeBuild({ profiles: true }), profilePages: string[][] = [];
    const { loader } = pointApi(build, url => { if (isPath(url, '/profile')) profilePages.push(frameParam(url)); return undefined; });
    const series = await loader.load('forecast', undefined, { frameId: 'f001' });
    expect(profilePages).toHaveLength(pages);
    expect(profilePages[0]).toEqual(['f001']);
    expect(profilePages.flat().sort()).toEqual(build.manifest.frames.map(frame => frame.id).sort());
    expect(series.frames).toHaveLength(hours);
  });

  it('requests the same sample and profile pages for a manifest without storage shards', async () => {
    const longBuild = outlookPointBuild({ profiles: true });
    const shortRaw = structuredClone(longBuild.manifest) as unknown as {
      surfaces: Array<{
        samples: { shards?: Array<{ group: number; firstFrame: number; frameCount: number }>; groups?: Array<{ firstFrame: number; frameCount: number }> };
        profiles?: { groups: Array<{ firstFrame: number; frameCount: number; shards?: unknown }> };
      }>;
    };
    for (const surface of shortRaw.surfaces) {
      const seen = new Set<number>();
      surface.samples.groups = [];
      for (const shard of surface.samples.shards ?? []) {
        if (seen.has(shard.group)) continue;
        seen.add(shard.group);
        surface.samples.groups.push({ firstFrame: shard.firstFrame, frameCount: shard.frameCount });
      }
      delete surface.samples.shards;
      if (surface.profiles) surface.profiles.groups = surface.profiles.groups.map(({ firstFrame, frameCount }) => ({ firstFrame, frameCount }));
    }
    const shortBuild: PinnedBuild = { ...longBuild, manifest: projectClientManifest(shortRaw).manifest };
    const collect = async (build: PinnedBuild) => {
      const pages: Array<[string, string[]]> = [];
      const { loader } = pointApi(build, url => {
        pages.push([url.pathname.split('/').at(-1)!, frameParam(url)]);
        return undefined;
      });
      await loader.load('forecast', undefined, { frameId: 'f048' });
      return pages;
    };
    const [longPages, shortPages] = await Promise.all([collect(longBuild), collect(shortBuild)]);
    expect(shortPages).toEqual(longPages);
    expect(shortPages.filter(([route]) => route === 'profile').length).toBeGreaterThan(1);
  });

  const profiledCount = (series?: PointSeries) => series?.frames.filter(frame => frame.profile?.status === 'valid').length ?? 0;

  it('coalesces parallel profile pages into incremental progress before a delayed trailing 24-frame page resolves', async () => {
    const build = outlookPointBuild({ profiles: true }), tailGate = deferred();
    const { loader } = pointApi(build, async url => {
      if (isPath(url, '/profile') && frameParam(url).length === 24) await tailGate.promise;
      return undefined;
    });
    const onProgress = progress();
    const pending = loader.load('forecast', undefined, { frameId: 'f001', onProgress });
    try {
      await waitFor(() => expect(profiledCount(onProgress.mock.lastCall?.[0])).toBe(48));
      const [intermediate, total, loading] = onProgress.mock.lastCall!;
      expect([profiledCount(intermediate), total, loading]).toEqual([48, 72, true]);
      // The 7 completed rest pages coalesce instead of firing 7 separate incremental callbacks.
      const restProfileUpdates = onProgress.mock.calls.filter(([series, , isLoading]) => isLoading && profiledCount(series) > 1);
      expect(restProfileUpdates).toHaveLength(1);
    } finally {
      tailGate.resolve();
    }
    const series = await pending;
    expect(profiledCount(series)).toBe(72);
    expect(onProgress.mock.lastCall).toEqual([series, 72, false]);
  });

  it('retains partial parallel profile pages on trailing page failure and retries only the failed page', async () => {
    const build = outlookPointBuild({ profiles: true }), tailGate = deferred();
    let failTail = true;
    const { fetchImpl, loader } = pointApi(build, async url => {
      if (isPath(url, '/profile') && frameParam(url).length === 24) {
        if (failTail) {
          await tailGate.promise;
          return new Response(null, { status: 429 });
        }
      }
      return undefined;
    });
    const onProgress = progress();
    const pending = expect(loader.load('forecast', undefined, { frameId: 'f001', onProgress })).rejects.toMatchObject({ status: 429 });
    try {
      await waitFor(() => expect(profiledCount(onProgress.mock.lastCall?.[0])).toBe(48));
      expect(onProgress.mock.lastCall![2]).toBe(true);
    } finally {
      tailGate.resolve();
    }
    await pending;
    const [partial, total, loading] = onProgress.mock.lastCall!;
    expect([profiledCount(partial), total, loading]).toEqual([48, 72, false]);

    failTail = false;
    const beforeRetry = fetchImpl.mock.calls.length;
    const recovered = await loader.load('forecast', undefined, { frameId: 'f001' });
    expect(profiledCount(recovered)).toBe(72);
    const retryUrls = fetchImpl.mock.calls.slice(beforeRetry).map(([input]) => new URL(String(input)));
    expect(retryUrls).toHaveLength(1);
    expect(isPath(retryUrls[0]!, '/profile')).toBe(true);
    expect(retryUrls[0]!.searchParams.get('frame')!.split(',')).toHaveLength(24);
  });

  it('prioritizes visible-day profile pages around the selected frame in the parallel wave', async () => {
    const build = outlookPointBuild({ profiles: true }), profilePages: string[][] = [];
    const { loader } = pointApi(build, url => {
      if (isPath(url, '/profile')) profilePages.push(url.searchParams.get('frame')!.split(','));
      return undefined;
    });
    const series = await loader.load('forecast', undefined, { frameId: 'f048' });
    expect(series.frames).toHaveLength(72);
    expect(profilePages[0]).toEqual(['f048']);
    // Pages touching f048's ±12 h window (f036..f060) dispatch before day-1 (f001..f024) and the trailing outlook page.
    const restPages = profilePages.slice(1);
    const firstNonVisible = restPages.findIndex(page => page.includes('f001'));
    expect(firstNonVisible).toBeGreaterThan(0);
    expect(restPages.slice(0, firstNonVisible).flat()).toEqual(expect.arrayContaining(['f036', 'f045', 'f051', 'f060']));
  });

  it('defers profile progress until the selected lift arrives and cancels it on point change', async ({ onTestFinished }) => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const build = outlookPointBuild({ profiles: true }), liftGate = deferred(), tailGate = deferred();
    let fastProfilesDone = 0;
    const { loader } = pointApi(build, async url => {
      if (isPath(url, '/sample', 'f001')) { await liftGate.promise; return undefined; }
      if (isPath(url, '/profile')) {
        if (frameParam(url).length === 24) { await tailGate.promise; return undefined; }
        fastProfilesDone++;
      }
      return undefined;
    });
    const onProgress = progress();
    const pending = loader.load('forecast', undefined, { frameId: 'f001', onProgress });
    try {
      await waitFor(() => expect(fastProfilesDone).toBe(8));
      await vi.advanceTimersByTimeAsync(80);
      // Coalesce timer elapsed, but selected lift is still pending so no progress fires.
      expect(onProgress).not.toHaveBeenCalled();
      liftGate.resolve();
      await waitFor(() => expect(onProgress).toHaveBeenCalled());
      const [firstUpdate, total, loading] = onProgress.mock.calls[0]!;
      expect([profiledCount(firstUpdate), total, loading]).toEqual([48, 72, true]);
      expect(firstUpdate.frames[0]?.layers['usable-lift-agl']?.value).toBe(500);
    } finally {
      liftGate.resolve();
      tailGate.resolve();
    }
    expect(profiledCount(await pending)).toBe(72);

    // Aborting on point change before the coalesce timer fires emits no stale progress.
    let abortFastProfiles = 0;
    const { loader: abortLoader } = pointApi(build, async (url, init) => {
      if (isPath(url, '/profile')) {
        if (frameParam(url).length === 24) return untilAbort(init);
        abortFastProfiles++;
      }
      return undefined;
    });
    const abortProgress = progress();
    const abortPending = expect(abortLoader.load('forecast', undefined, { frameId: 'f001', onProgress: abortProgress })).rejects.toThrow();
    await waitFor(() => expect(abortFastProfiles).toBe(8));
    const callsBeforeDispose = abortProgress.mock.calls.length;
    abortLoader.dispose();
    await abortPending;
    await vi.advanceTimersByTimeAsync(80);
    expect(abortProgress).toHaveBeenCalledTimes(callsBeforeDispose);
  });

  it('prioritizes a late native hour and stops further progress after close', async () => {
    const { fetchImpl, loader } = setup(), onProgress = vi.fn((_series: PointSeries, _total: number) => loader.dispose());
    await expect(loader.load('forecast', undefined, { frameId: 'f384', onProgress })).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(onProgress).toHaveBeenCalledOnce();
    const frame = onProgress.mock.calls[0]?.[0] as PointSeries | undefined;
    expect(frame?.frames.map(value => value.id)).toEqual(['f384']);
    expect(frame?.frames[0].layers['usable-lift-msl']).toMatchObject({ value: null, status: 'unavailable' });
    expect(frame?.frames[0].layers['thermal-top-msl']).toMatchObject({ value: 2500, status: 'valid' });
  });

  it('reaches the complete native horizon through validated bounded scalar pages and reuses both ranges', async () => {
    const { build, fetchImpl, loader } = setup();
    const day = await loader.load('day'), full = await loader.load('forecast');
    expect(day.frames.length).toBeLessThan(full.frames.length);
    expect(full.frames).toHaveLength(build.manifest.frames.length);
    expect(full.frames.at(-1)?.validTime).toBe(new Date(Date.parse(build.manifest.cycle) + 384 * 3600000).toISOString());
    expect(full.frames.length * full.layers.length).toBeGreaterThan(256);
    expect(full).not.toHaveProperty('version');
    expect(Object.keys(full).sort()).toEqual(['frames', 'layers']);
    for (const [input] of fetchImpl.mock.calls) {
      const url = new URL(String(input));
      expect(url.pathname).toMatch(/\/sample$/);
      expect(url.searchParams.get('frame')!.split(',').length * url.searchParams.get('layers')!.split(',').length).toBeLessThanOrEqual(256);
    }
    const last = full.frames.at(-1)!;
    expect(last.layers['usable-lift-msl']).toMatchObject({ status: 'unavailable', value: null });
    expect(last.layers['thermal-top-msl']).toMatchObject({ status: 'valid', value: 2500 });
    expect(last.layers['cloud-cover-total']).toMatchObject({ status: 'valid', value: 0 });
    const calls = fetchImpl.mock.calls.length;
    expect((await loader.load('day')).frames).toEqual(day.frames);
    expect((await loader.load('forecast')).frames).toEqual(full.frames);
    expect(fetchImpl).toHaveBeenCalledTimes(calls);
  });

  it('cancels a superseded range, serializes reads and preserves completed frames', async () => {
    const { build, fetchImpl, loader } = setup();
    let active = 0, peak = 0;
    fetchImpl.mockImplementation(async (input, init) => {
      active++; peak = Math.max(peak, active);
      try {
        if (fetchImpl.mock.calls.length === 2) await untilAbort(init);
        return body(fixturePointSample(build, String(input)));
      } finally { active--; }
    });
    const rejected = expect(loader.load('forecast')).rejects.toThrow();
    await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
    const day = await loader.load('day');
    await rejected;
    expect(day.frames.length).toBeGreaterThan(0);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    await loader.load('forecast');
    expect(peak).toBe(1);
    const initialIds = frameParam(fetchImpl.mock.calls[0][0]);
    expect(fetchImpl.mock.calls.slice(2).every(([input]) => frameParam(input).every(id => !initialIds.includes(id)))).toBe(true);
  });

  it('rejects a selection exceeding the page budget before transfer and disposes the point cache', async () => {
    const { build, fetchImpl, loader } = setup();
    build.manifest.descriptors.maxSampleValues = 11;
    await expect(loader.load('forecast')).rejects.toThrow('page budget exceeded');
    expect(fetchImpl).not.toHaveBeenCalled();
    loader.dispose();
    await expect(loader.load('day')).rejects.toThrow('closed');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('aborts the active page when its point is closed', async () => {
    const { fetchImpl, loader } = setup();
    let signal: AbortSignal | null | undefined;
    fetchImpl.mockImplementation(async (_input, init) => { signal = init?.signal; return untilAbort(init); });
    const rejected = expect(loader.load('forecast')).rejects.toThrow();
    await waitFor(() => expect(signal?.aborted).toBe(false));
    loader.dispose();
    await rejected;
    expect(signal?.aborted).toBe(true);
    await expect(loader.load('day')).rejects.toThrow('closed');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['model', m => { m.model = 'rrfs'; }],
    ['buildId', m => { m.buildId = 'different-build'; }],
    ['cycle', m => { m.cycle = '2026-11-01T00:00:00.000Z'; }],
    ['expiresAt', m => { m.expiresAt = '2099-01-01T00:00:00.000Z'; }],
    ['method-id', m => { m.method.id = 'changed-method'; }],
    ['method-hash', m => { m.method.hash = 'f'.repeat(64); }],
    ['manifest', null]
  ] as const satisfies readonly (readonly [string, ((m: PinnedBuild['manifest']) => void) | null])[])('rejects changed %s before reading its warm cache', async (_key, change) => {
    const { build, fetchImpl, loader } = setup();
    await loader.load('day');
    const calls = fetchImpl.mock.calls.length;
    if (change) change(build.manifest); else build.manifest = structuredClone(build.manifest);
    await expect(loader.load('day')).rejects.toThrow('pinned build changed');
    expect(fetchImpl).toHaveBeenCalledTimes(calls);
  });

  it('rejects in-flight method drift before inserting that page into the cache', async () => {
    const { build, fetchImpl, loader } = setup(), original = { ...build.manifest.method };
    fetchImpl.mockImplementationOnce(async input => {
      build.manifest.method = { ...original, hash: 'f'.repeat(64) };
      const payload = fixturePointSample(build, String(input));
      payload.frames[0].layers['thermal-top-msl'].value = 9999;
      return body(payload);
    });
    await expect(loader.load('day')).rejects.toThrow('pinned build changed');
    build.manifest.method = original;
    expect((await loader.load('day')).frames[0].layers['thermal-top-msl'].value).toBe(2500);
    expect(frameParam(fetchImpl.mock.calls[1][0])).toEqual(frameParam(fetchImpl.mock.calls[0][0]));
  });
});

describe('weather-independent static fine-tile point terrain (Finding 2)', () => {
  /** A 64 x 64 fine tile: every cell valid with output bit set, then `writer(row, col, view, offset)`. */
  function makeTileView(writer: (row: number, col: number, view: DataView, offset: number) => void, lift = STATUS_VALID): DataView {
    const view = new DataView(new Uint8Array(64 * 64 * WIND_FINE_CELL_BYTES).buffer);
    for (let r = 0; r < 64; r++) for (let c = 0; c < 64; c++) {
      const pos = (r * 64 + c) * WIND_FINE_CELL_BYTES;
      view.setUint8(pos + 8, STATUS_VALID | 0x10); view.setUint8(pos + 6, lift); view.setUint8(pos + 7, lift);
      writer(r, c, view, pos);
    }
    return view;
  }
  function terrainDescriptor(build: PinnedBuild, fineMask?: string, count?: number) {
    const native = build.manifest.surfaces.find(s => s.kind === 'native')!, fine = build.manifest.surfaces.find(s => s.kind === 'fine')!;
    const makeShards = (layout: ReturnType<typeof windLayout>) => Array.from({ length: layout.pages }, (_, page) => ({
      sha256: 'a'.repeat(64), indexSha256: 'b'.repeat(64), count: layout.pageCount(page), bytes: layout.pageCount(page) * layout.chunkBytes
    }));
    return {
      version: 4 as const, frame: 'f001', levels: 4, tileSize: 16, fineTileSize: 64 as const,
      wind: makeShards(windLayout(native.grid.width, native.grid.height, 16, 4)), fineMask, fine: makeShards(windLayout(fine.grid.width, fine.grid.height, 64, undefined, count)),
      lift: liftOverviewStrides(fine.grid).map(stride => ({ stride, shards: makeShards(liftOverviewLayout(fine.grid, stride, stride === 2 ? count : undefined)) }))
    };
  }

  function terrainReader(tiles: DataView[], mask?: number) {
    const build = fixtureProfileBuild({ frameHours: [1] });
    const fine = build.manifest.surfaces.find(s => s.kind === 'fine')!;
    fine.grid = { kind: 'regular-latlon', width: 128, height: 128, dx: 1, dy: 1, lon0: 0, lat0: -40, wrapLongitude: false, earthRadiusM: 6371000 };
    build.manifest.descriptors.bounds = [0, -40, 127, 87];
    const descriptor = terrainDescriptor(build, mask ? encodeTileMask(Uint8Array.of(mask), 4) : undefined, mask ? tiles.length : undefined);
    const cache = new PointTerrainCache();
    const fetchImpl = fakeFetch(url => {
      if (url.endsWith('/data/f001')) return jsonResponse(descriptor);
      const view = tiles[Number(url.split('/').at(-1))];
      return view ? bytesResponse(new Uint8Array(view.buffer)) : new Response(null, { status: 404 });
    });
    const at = (col: number, row: number, signal?: AbortSignal) => cache.read(API, fetchImpl, build, { lat: row - 40, lon: col }, { signal });
    return { at, fetchImpl, fine };
  }

  it.each([404, 409])('keeps the retried terrain descriptor after a cancelled read returns %s', async status => {
    const tile = makeTileView((_row, _col, view, offset) => view.setInt16(offset, 999, true));
    const { at, fetchImpl } = terrainReader([tile, tile]);
    const first = new AbortController(), late = slowCancelResponse({ status });
    fetchImpl.mockResolvedValueOnce(late.response);
    const initial = at(0, 0, first.signal);
    await waitFor(() => expect(late.cancel).toHaveBeenCalledOnce());
    first.abort();
    await expect(initial).rejects.toMatchObject({ name: 'AbortError' });
    expect(await at(0, 0)).toMatchObject({ elevationM: 999 });
    late.release();
    // Let the cancelled read settle before requesting the next tile.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(await at(64, 0)).toMatchObject({ elevationM: 999 });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('blends terrain independently of lift, rejecting invalid packed and lift bytes', async () => {
    const tile = makeTileView((r, c, view, pos) => {
      view.setInt16(pos, [[1000, 1200], [1400, 1600]][r]?.[c] ?? 0, true);
      if (r === 1 && c === 1) view.setUint8(pos + 6, STATUS_UNAVAILABLE);
    }, STATUS_NO_LIFT);
    const { at, fine } = terrainReader([tile]);
    expect(await at(0.4, 0.4)).toMatchObject({
      status: 'valid', elevationM: expect.closeTo(1240, 6), interpolated: true, surfaceId: fine.id,
      surface: fine.terrain?.surface, verticalDatum: fine.terrain?.verticalDatum
    });
    tile.setUint8(65 * 10 + 8, STATUS_UNAVAILABLE | 16);
    const missing = terrainReader([tile]);
    expect(await missing.at(0.4, 0.4)).toMatchObject({ elevationM: 1000, status: 'valid', interpolated: false });
    expect(await missing.at(1, 1)).toMatchObject({ elevationM: null, status: 'unavailable', interpolated: false });
    for (const [offset, byte] of [[6, 7], [7, 7], [8, 32], [8, 17], [9, 1]] as const) {
      const bad = new DataView(tile.buffer.slice(0));
      bad.setUint8(offset, byte);
      await expect(terrainReader([bad]).at(0.4, 0.4)).rejects.toThrow('Invalid fine terrain companion chunk');
    }
  });

  it('keeps negative and zero ground, slope, nearest output and the four-tile corner across cache hits', async () => {
    const tiles = [2100, 2200, 2300, 2588].map(elevation => makeTileView((r, c, view, pos) => {
      view.setInt16(pos, r === 16 ? [0, -75, 999, 2000][c - 10] ?? elevation : elevation, true);
      if (r === 17 && c === 12) view.setUint8(pos + 8, STATUS_OUTSIDE);
    }));
    const { at, fetchImpl } = terrainReader(tiles);
    expect(await at(63.5, 63.5)).toMatchObject({ elevationM: 2297, interpolated: true });
    expect(await at(10, 16)).toMatchObject({ elevationM: 0 });
    expect(await at(11, 16)).toMatchObject({ elevationM: -75 });
    expect(await at(12, 16)).toMatchObject({ elevationM: 999 });
    expect(await at(12.2, 16)).toMatchObject({ elevationM: expect.closeTo(1199.2, 6) });
    expect(await at(12, 16.8)).toMatchObject({ elevationM: null, status: 'outside-domain' });
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    const sparse = terrainReader([tiles[0]!, tiles[2]!], 0b0101);
    expect(await sparse.at(63.5, 63.5)).toMatchObject({ elevationM: 2100, interpolated: false });
    expect(await sparse.at(63.9, 63.5)).toMatchObject({ status: 'outside-domain' });
    expect(sparse.fetchImpl).toHaveBeenCalledTimes(3);
    expect(await terrainReader(tiles.slice(0, 3)).at(63.5, 63.5)).toMatchObject({ status: 'unavailable' });
  });

  it('loads fine-tile siteTerrain via ApiClient.pointSeries independently of interpolated weather, caches across loads, handles 404 companion, and aborts stale point switches', async () => {
    const build = fixtureProfileBuild({ frameHours: [1, 2], mapFrameCount: 2 });
    build.manifest.mapData = { sha256: 'c'.repeat(64), bytes: 512 };
    const descriptor = terrainDescriptor(build);
    const fineTileBytes = new Uint8Array(64 * 64 * WIND_FINE_CELL_BYTES), fineTileView = new DataView(fineTileBytes.buffer);
    for (let i = 0; i < fineTileBytes.byteLength; i += WIND_FINE_CELL_BYTES) {
      fineTileView.setInt16(i, 2297, true);
      fineTileView.setUint8(i + 8, STATUS_VALID | 0x10); fineTileView.setUint8(i + 6, STATUS_NO_LIFT); fineTileView.setUint8(i + 7, STATUS_NO_LIFT);
    }
    const fineReply = () => bytesResponse(fineTileBytes);
    /** A build copy with its own buildId, so its terrain cache entry is fresh. */
    const variant = (buildId: string) => { const copy = structuredClone(deadlineBuild); copy.manifest.buildId = buildId; return copy; };

    let dataCalls = 0;
    const araPoint = { lat: 40.4186, lon: 44.4547 };
    const loader = pointApi(build, (url, init) => {
      init?.signal?.throwIfAborted();
      if (url.pathname.endsWith('/data/f001')) { dataCalls++; return jsonResponse(descriptor); }
      if (url.pathname.includes('/data/f001/fine/')) { dataCalls++; return bytesResponse(fineTileBytes); }
      const payload = fixturePointFetch(build, String(url)) as Record<string, unknown>;
      if (url.pathname.endsWith('/sample')) {
        // All map frames interpolated or no-usable-lift so pointMapLift.terrainM === null
        for (const frame of (payload as ReturnType<typeof fixturePointSample>).frames) {
          frame.layers['usable-lift-msl'] = { ...frame.layers['usable-lift-msl']!, value: 2427.4957, interpolated: true };
          frame.layers['usable-lift-agl'] = { ...frame.layers['usable-lift-agl']!, value: 130.2237, interpolated: true };
        }
      }
      return jsonResponse(payload);
    }).api.pointSeries(build, araPoint);
    const first = await loader.load('day');
    expect(first.siteTerrain?.status).toBe('valid');
    expect(first.siteTerrain?.elevationM).toBeCloseTo(2297, 2);
    const callsAfterFirst = dataCalls;
    expect(callsAfterFirst).toBeGreaterThanOrEqual(2);
    // Second range load reuses cached siteTerrain with zero additional /data/ reads
    const second = await loader.load('forecast');
    expect(second.siteTerrain).toEqual(first.siteTerrain);
    expect(dataCalls).toBe(callsAfterFirst);

    // `terrain: false` makes no /data/ read at all
    let skippedCalls = 0;
    const skipped = await pointApi(build, url => { if (url.pathname.includes('/data/')) skippedCalls++; return undefined; }).api.pointSeries(build, araPoint, { terrain: false }).load('day');
    expect(skipped.siteTerrain).toBeUndefined();
    expect(skippedCalls).toBe(0);

    // Missing companion (404) degrades cleanly and returns the point series
    const missingBuild = fixtureProfileBuild({ frameHours: [1], mapFrameCount: 1 });
    missingBuild.manifest.mapData = { sha256: 'd'.repeat(64), bytes: 512 };
    const fallbackSeries = await pointApi(missingBuild, url => url.pathname.includes('/data/') ? new Response(null, { status: 404 }) : undefined).loader.load('day');
    expect(fallbackSeries.siteTerrain).toBeUndefined();
    expect(fallbackSeries.frames).toHaveLength(1);

    // Closing a point loader aborts an in-flight terrain tile request immediately
    let terrainSignal: AbortSignal | undefined;
    const slowBuild = fixtureProfileBuild({ frameHours: [1], mapFrameCount: 1 });
    slowBuild.manifest.mapData = { sha256: 'e'.repeat(64), bytes: 512 };
    const slowLoader = pointApi(slowBuild, (url, init) => {
      if (!url.pathname.includes('/data/')) return undefined;
      terrainSignal = init?.signal ?? undefined;
      return untilAbort(init);
    }).api.pointSeries(slowBuild, araPoint);
    const pendingSlow = expect(slowLoader.load('day')).rejects.toThrow();
    await waitFor(() => expect(terrainSignal?.aborted).toBe(false));
    slowLoader.dispose();
    await pendingSlow;
    expect(terrainSignal?.aborted).toBe(true);

    // Concurrent clicks on the same build coalesce the descriptor fetch even if the first caller aborts
    let descFetches = 0;
    const descGate = deferred(), sharedCache = new PointTerrainCache();
    const coalescedFetchImpl = fakeFetch(async (input, init) => {
      const url = new URL(input);
      if (url.pathname.endsWith(`/data/${build.manifest.frames[0]!.id}`)) {
        descFetches++;
        await descGate.promise;
        init?.signal?.throwIfAborted();
        return jsonResponse(descriptor);
      }
      if (url.pathname.includes('/fine/')) return fineReply();
      throw new Error('Unexpected URL');
    });
    const abortFirst = new AbortController();
    const firstRead = sharedCache.read(API, coalescedFetchImpl, build, araPoint, { signal: abortFirst.signal });
    const secondRead = sharedCache.read(API, coalescedFetchImpl, build, { lat: 40.42, lon: 44.46 });
    await waitFor(() => expect(descFetches).toBe(1));
    abortFirst.abort(new DOMException('Aborted', 'AbortError'));
    await expect(firstRead).rejects.toThrow();
    descGate.resolve();
    expect((await secondRead)?.status).toBe('valid');
    expect(descFetches).toBe(1);

    // Version 5 serves the fine tile as byte planes; terrain reads the same elevation
    const planarFetch = fakeFetch(input => {
      const url = new URL(input);
      if (url.pathname.endsWith('/data/f001')) return jsonResponse({ ...descriptor, version: 5 });
      if (url.pathname.includes('/fine/')) return bytesResponse(toBytePlanes(fineTileBytes, WIND_FINE_CELL_BYTES));
      throw new Error('Unexpected URL');
    });
    expect(await new PointTerrainCache().read(API, planarFetch, build, araPoint)).toMatchObject({ status: 'valid', elevationM: expect.closeTo(2297, 2) });

    // 1) Bounded terrain deadline: unresponsive terrain settles within 30 ms deadline so weather completes well under 180 ms
    const deadlineBuild = fixtureProfileBuild({ frameHours: [1, 2], mapFrameCount: 1 });
    deadlineBuild.manifest.model = 'icon-eu';
    deadlineBuild.manifest.surfaces = structuredClone(build.manifest.surfaces);
    deadlineBuild.manifest.descriptors.bounds = build.manifest.descriptors.bounds;
    deadlineBuild.manifest.mapData = { sha256: 'f'.repeat(64), bytes: 512 };
    const progressLoadingStates: boolean[] = [], t0 = performance.now();
    const completedWeather = await pointApi(deadlineBuild, url => url.pathname.includes('/data/') ? new Promise<Response>(() => {}) : undefined, { requestTimeoutMs: 30 })
      .api.pointSeries(deadlineBuild, araPoint).load('day', undefined, { onProgress(_payload, _total, isLoading) { progressLoadingStates.push(isLoading); } });
    expect(performance.now() - t0).toBeLessThan(180);
    expect(completedWeather.frames).toHaveLength(1);
    expect(progressLoadingStates.at(-1)).toBe(false);

    // 2) Transient 503 retries on forecast load and recovers Mount Ara terrain (unlike authoritative 404)
    let terrainAttempts503 = 0;
    const retryBuild = variant('20261123T000000Z-retry-503'), retryFrame = retryBuild.manifest.frames[0]!.id;
    const retryLoader = pointApi(retryBuild, url => {
      if (url.pathname.endsWith(`/data/${retryFrame}`)) return ++terrainAttempts503 === 1 ? new Response(null, { status: 503 }) : jsonResponse({ ...descriptor, frame: retryFrame });
      return url.pathname.includes('/fine/') ? fineReply() : undefined;
    }).api.pointSeries(retryBuild, araPoint);
    expect((await retryLoader.load('day')).siteTerrain).toBeUndefined();
    expect(terrainAttempts503).toBe(1);
    const after503Forecast = await retryLoader.load('forecast');
    expect(terrainAttempts503).toBe(2);
    expect(after503Forecast.siteTerrain?.elevationM).toBeCloseTo(2297, 3);

    // 3) Zero-overlapping-waiter point switch: cancel A while descriptor is loading, then open B before A settles
    let switchDescCalls = 0;
    const switchGates: (() => void)[] = [], switchBuild = variant('20261123T000000Z-switch-ab'), switchFrame = switchBuild.manifest.frames[0]!.id;
    const { api: apiSwitch } = pointApi(switchBuild, async (url, init) => {
      if (url.pathname.endsWith(`/data/${switchFrame}`)) {
        if (++switchDescCalls === 1) {
          await new Promise<void>(resolve => { switchGates.push(resolve); });
          init?.signal?.throwIfAborted();
        }
        return jsonResponse({ ...descriptor, frame: switchFrame });
      }
      return url.pathname.includes('/fine/') ? fineReply() : undefined;
    });
    const pointALoader = apiSwitch.pointSeries(switchBuild, { lat: 40.42, lon: 44.46 }), pendingA = pointALoader.load('day');
    await waitFor(() => expect(switchDescCalls).toBe(1));
    pointALoader.dispose();
    await expect(pendingA).rejects.toThrow();
    // Point A's underlying fetch has NOT settled yet (switchGates[0] still pending), and Point B opens immediately
    const pointBLoader = apiSwitch.pointSeries(switchBuild, araPoint);
    const bDay = await pointBLoader.load('day');
    expect(switchDescCalls).toBe(2);
    expect(bDay.siteTerrain?.elevationM).toBeCloseTo(2297, 3);
    expect((await pointBLoader.load('forecast')).siteTerrain?.elevationM).toBeCloseTo(2297, 3);
    switchGates.forEach(release => release());

    // 4) Multi-chunk boundary point: when chunk 293 fails with 503 while chunk 294 is still pending,
    // chunk 294 is aborted when unshared (so retry recovers cleanly) and preserved when shared by an independent caller.
    const multiBuild = variant('20261123T000000Z-multi-chunk'), multiDesc = { ...descriptor, frame: multiBuild.manifest.frames[0]!.id };
    // On GFS 0.125° fine grid (originLat=90, originLon=-180, tilesAcross=45, fineTileSize=64):
    // lat=40.25 -> row=398 (tile row 6); lon=11.9375 -> col=1535.5 straddles slot 293 (col 1535) and slot 294 (col 1536).
    const seamPoint = { lat: 40.25, lon: 11.9375 }, slot294OnlyPoint = { lat: 40.25, lon: 12.125 };
    /** Serves the multi-chunk descriptor, then `chunk(slot, init)` for fine slots 293 and 294. */
    const multiFetch = (chunk: (slot: 293 | 294, init?: RequestInit) => Response | Promise<Response>) => fakeFetch((input, init) => {
      const path = new URL(input).pathname;
      if (path.endsWith(`/data/${multiDesc.frame}`)) return jsonResponse(multiDesc);
      if (path.endsWith('/fine/293') || path.endsWith('/fine/294')) return chunk(path.endsWith('/fine/293') ? 293 : 294, init);
      throw new Error(`Unexpected URL ${path}`);
    });
    let slot293Calls = 0, slot294Calls = 0;
    const slot294Signals: AbortSignal[] = [], multiCache = new PointTerrainCache();
    const unshared = multiFetch((slot, init) => {
      if (slot === 293) return ++slot293Calls === 1 ? new Response(null, { status: 503 }) : fineReply();
      if (init?.signal) slot294Signals.push(init.signal);
      return ++slot294Calls === 1 ? untilAbort(init) : fineReply();
    });
    await expect(multiCache.read(API, unshared, multiBuild, seamPoint, { timeoutMs: 200 })).rejects.toThrow(/503/);
    expect(slot294Signals[0]?.aborted).toBe(true);
    // Retry immediately recovers and resolves both chunks cleanly
    const recoveredSeam = await multiCache.read(API, unshared, multiBuild, seamPoint, { timeoutMs: 200 });
    expect(recoveredSeam?.status).toBe('valid');
    expect(recoveredSeam?.elevationM).toBeCloseTo(2297, 3);
    expect(slot293Calls).toBe(2);
    expect(slot294Calls).toBe(2);

    // When a second independent caller shares chunk 294, chunk 293 failing for caller 1 does NOT abort chunk 294 for caller 2
    const sharedMultiCache = new PointTerrainCache(), sharedSlot294Gate = deferred(), started294 = deferred();
    let sharedSlot293Calls = 0, sharedSlot294Signal: AbortSignal | undefined;
    const shared = multiFetch(async (slot, init) => {
      if (slot === 293) {
        sharedSlot293Calls++;
        await started294.promise;
        return new Response(null, { status: 503 });
      }
      sharedSlot294Signal = init?.signal ?? undefined;
      started294.resolve();
      await sharedSlot294Gate.promise;
      init?.signal?.throwIfAborted();
      return fineReply();
    });
    const caller1 = sharedMultiCache.read(API, shared, multiBuild, seamPoint, { timeoutMs: 500 });
    const caller2 = sharedMultiCache.read(API, shared, multiBuild, slot294OnlyPoint, { timeoutMs: 500 });
    await expect(caller1).rejects.toThrow(/503/);
    expect(sharedSlot293Calls).toBe(1);
    expect(sharedSlot294Signal?.aborted).toBe(false);
    sharedSlot294Gate.resolve();
    expect((await caller2)?.status).toBe('valid');
  });
});
