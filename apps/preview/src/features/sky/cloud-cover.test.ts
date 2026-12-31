import { expect, it, vi } from 'vitest';
import type { FieldMapSource, PinnedBuild } from '@av/client';
import type { RegularLatLonGrid } from '@av/contracts/geometry';
import { buildCloudContourGeoJson, renderSmoothCloudRgba } from './cloud-layer';
import { loadCloudCover, warmCloudCover, type CloudCover } from './cloud-cover';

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
    id: 'f', hasClouds: true, west: -2, east: 2, north: 2, south: -2, release() {},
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
