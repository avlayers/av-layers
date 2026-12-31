import { describe, expect, it, vi } from 'vitest';
import { createPreparationBudget, type FieldMapSource, type PinnedBuild } from '@av/client';
import type { Grid, RegularLatLonGrid, RotatedLatLonGrid } from '@av/contracts/geometry';
import { STATUS_VALID } from '@av/contracts/layers';
import { NORTHERN_LAMBERT } from '~tests/lambert-fixtures';
import { buildCloudContourGeoJson, renderSmoothCloudRgba } from './cloud-layer';
import { CoverTexels, loadCloudCover, warmCloudCover, type CloudCover } from './cloud-cover';
import type { ViewportBounds } from './synoptic-sampler';

const grid: RegularLatLonGrid = { kind: 'regular-latlon', width: 360, height: 3, lat0: 0, lon0: -180, dx: 1, dy: 1, wrapLongitude: true, earthRadiusM: 6371000 };
const view = { west: 179, east: 181, south: 0, north: 2 };
const build = { manifest: { buildId: 'b', layers: ['cloud-cover-total', 'cloud-cover-low'] } } as unknown as PinnedBuild;

it('reads model cells across the dateline and keeps zero, missing low and masked cover distinct', async () => {
  const release = vi.fn();
  const load = vi.fn().mockResolvedValueOnce({
    width: 3, height: 1, stride: 1, originX: 359, originY: 1,
    values: new Uint16Array([0, 40 | 100 << 8, 0]), flags: new Uint8Array([252, 128, 2]), release
  }).mockResolvedValueOnce('unavailable');
  const cover = await loadCloudCover({ load } as unknown as FieldMapSource, grid, build, 'f1', view, 352, new AbortController().signal);
  expect(load.mock.calls[0]![0]).toMatchObject({ bounds: [179, 0, -179, 2], layer: 'cloud-cover-total', frame: 'f1' });
  expect(cover?.sample(1, 179)).toBe(63 << 16);
  expect(cover?.sample(1, -180)).toBe(40 | 100 << 8 | 32 << 16);
  expect(cover?.sample(1, 180)).toBe(cover?.sample(1, -180));
  expect(cover?.sample(1, 181)).toBe(0);
  expect(cover?.sample(1, 179, true)).toBe(0);
  cover?.release();
  expect(release).toHaveBeenCalledOnce();
});

it('releases the first mosaic on cancellation or rejection during the parallel second read', async () => {
  const request = new AbortController(), release = vi.fn(), releaseReject = vi.fn();
  const load = vi.fn().mockResolvedValueOnce({ release }).mockImplementationOnce(async () => {
    request.abort();
    return 'unavailable';
  });
  await expect(loadCloudCover({ load } as unknown as FieldMapSource, grid, build, 'f', view, 352, request.signal)).rejects.toThrow();
  expect(release).toHaveBeenCalledOnce();

  const failingLoad = vi.fn().mockResolvedValueOnce({ release: releaseReject }).mockRejectedValueOnce(new Error('network boom'));
  await expect(loadCloudCover({ load: failingLoad } as unknown as FieldMapSource, grid, build, 'f', view, 352, new AbortController().signal)).rejects.toThrow('network boom');
  expect(releaseReject).toHaveBeenCalledOnce();
});

it.each([0, 0.37])('draws a 20 km patch at longitude %s, with stipple only for a higher peak tier', offset => {
  const field = (mean: number, peak: number): CloudCover => ({
    id: 'f', hasClouds: true, west: -2, east: 2, north: 2, south: -2, release() {}, layout: () => '', texel: () => -1, at: () => 0,
    sample(lat, lon) {
      return (63 << 16) | (Math.abs(lon - offset) <= 0.09 && Math.abs(lat) <= 0.09 ? mean | peak << 8 : 0);
    }
  });
  const paint = (cover: CloudCover) => {
    const data = new Uint8ClampedArray(352 * 256 * 4);
    renderSmoothCloudRgba(cover, 'satellite-ir', false, data, 352, 256);
    return data.filter((value, i) => i % 4 === 3 && value > 0).length;
  };
  expect(paint(field(5, 5))).toBe(0);
  const dots = paint(field(5, 100));
  expect(dots).toBeGreaterThan(0);
  expect(paint(field(100, 100))).toBeGreaterThan(dots);
  expect(buildCloudContourGeoJson(field(5, 100)).features).toEqual([]);
  expect(buildCloudContourGeoJson(field(100, 100)).features.length).toBeGreaterThan(0);
});

it('warms cloud-cover-total and cloud-cover-low at background priority using the same view geometry', async () => {
  const warm = vi.fn().mockResolvedValue(undefined);
  const { signal } = new AbortController();
  await warmCloudCover({ warm }, build, 'f2', view, 352, signal);
  expect(warm).toHaveBeenCalledTimes(2);
  expect(warm.mock.calls[0]![0]).toMatchObject({ build, frame: 'f2', layer: 'cloud-cover-total', bounds: [179, 0, -179, 2], priority: 'background', signal });
  expect(warm.mock.calls[1]![0]).toMatchObject({ build, frame: 'f2', layer: 'cloud-cover-low', bounds: [179, 0, -179, 2], priority: 'background', signal });
  expect(warm.mock.calls[0]![0].metresPerPixel).toBeGreaterThan(0);

  warm.mockClear();
  const totalOnly = { manifest: { buildId: 'b', layers: ['cloud-cover-total'] } } as unknown as PinnedBuild;
  await warmCloudCover({ warm }, totalOnly, 'f3', view, 352, signal);
  expect(warm).toHaveBeenCalledOnce();
  expect(warm.mock.calls[0]![0]).toMatchObject({ frame: 'f3', layer: 'cloud-cover-total', priority: 'background' });
});

describe('kept texel tables (#2087)', () => {
  const hrdps: RotatedLatLonGrid = { kind: 'rotated-latlon', width: 2540, height: 1290, earthRadiusM: 6371229, lon0: -14.82122, lat0: -12.302501,
    dx: 0.0225, dy: 0.0225, southPoleLatDeg: -36.08852, southPoleLonDeg: -114.694858, wrapLongitude: false };
  const global: RegularLatLonGrid = { kind: 'regular-latlon', width: 360, height: 181, lat0: -90, lon0: -180, dx: 1, dy: 1, wrapLongitude: true, earthRadiusM: 6371000 };
  const cases = [
    { name: 'Lambert', grid: NORTHERN_LAMBERT as Grid, stride: 1, view: { west: 41.5, east: 47.5, south: 38.2, north: 42.2 } },
    { name: 'rotated', grid: hrdps as Grid, stride: 4, view: { west: -105, east: -95, south: 47, north: 53 } },
    { name: 'regular', grid: global as Grid, stride: 1, view: { west: 160, east: 200, south: -20, north: 20 } }
  ];
  // Pseudo-random cover, valid share and status per texel, different per hour.
  const mosaic = (grid: Grid, stride: number, seed: number) => {
    const width = Math.ceil(grid.width / stride), height = Math.ceil(grid.height / stride), n = width * height;
    const values = new Uint16Array(n), flags = new Uint8Array(n);
    let state = seed;
    const next = () => (state = (state * 1_103_515_245 + 12_345) >>> 0) / 2 ** 32;
    for (let i = 0; i < n; i++) {
      const mean = Math.floor(next() * 101);
      values[i] = mean | Math.min(100, mean + Math.floor(next() * 40)) << 8;
      flags[i] = next() < 0.05 ? 0 : STATUS_VALID | Math.floor(1 + next() * 62) << 2;
    }
    return { width, height, stride, originX: 0, originY: 0, values, flags, release() {} };
  };
  const hour = (grid: Grid, stride: number, view: ViewportBounds, frame: string, seed: number) => {
    const load = vi.fn().mockResolvedValueOnce(mosaic(grid, stride, seed)).mockResolvedValueOnce(mosaic(grid, stride, seed + 1));
    return loadCloudCover({ load } as unknown as FieldMapSource, grid, build, frame, view, 352, new AbortController().signal);
  };
  const paint = (cover: CloudCover, texels?: CoverTexels) => {
    const data = new Uint8ClampedArray(352 * 256 * 4);
    renderSmoothCloudRgba(cover, 'sunlit-veil', false, data, 352, 256, texels);
    return data;
  };

  it.each(cases)('paints and contours every hour of a $name view as without them, projecting only the first', async ({ grid, stride, view }) => {
    const texels = new CoverTexels(createPreparationBudget(64 * 1024 * 1024));
    for (const [i, frame] of ['f1', 'f2', 'f3'].entries()) {
      const cover = (await hour(grid, stride, view, frame, 7 + i * 2))!;
      const projected = vi.spyOn(cover, 'texel');
      const kept = paint(cover, texels), kepContours = buildCloudContourGeoJson(cover, texels);
      const calls = projected.mock.calls.length;
      expect(Buffer.from(kept.buffer).equals(Buffer.from(paint(cover).buffer))).toBe(true);
      expect(kepContours).toEqual(buildCloudContourGeoJson(cover));
      expect(kept.some((value, j) => j % 4 === 3 && value > 0)).toBe(true);
      // Total and low share a mosaic layout, so one table: the first hour projects each pixel and contour cell once, later hours none.
      expect(calls).toBe(i === 0 ? 352 * 256 + 176 * 128 : 0);
    }
  });

  it('drops its tables when the view changes, and projects each pixel when the budget has no room', async () => {
    const { grid, stride, view } = cases[0]!;
    const budget = createPreparationBudget(64 * 1024 * 1024), texels = new CoverTexels(budget);
    paint((await hour(grid, stride, view, 'f1', 3))!, texels);
    expect(budget.snapshot()['sky-cloud-texels']).toBe(352 * 256 * 4);
    paint((await hour(grid, stride, { ...view, west: view.west + 0.5 }, 'f1', 3))!, texels);
    expect(budget.snapshot()['sky-cloud-texels']).toBe(352 * 256 * 4);
    expect(texels.release()).toBe(352 * 256 * 4);
    expect(budget.snapshot()['sky-cloud-texels'] ?? 0).toBe(0);
    const tight = createPreparationBudget(1024), cover = (await hour(grid, stride, view, 'f2', 5))!;
    expect(Buffer.from(paint(cover, new CoverTexels(tight)).buffer).equals(Buffer.from(paint(cover).buffer))).toBe(true);
    expect(tight.used).toBe(0);
  });
});
