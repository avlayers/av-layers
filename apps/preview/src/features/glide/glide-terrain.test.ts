import { expect, it, vi } from 'vitest';
import { DEM_PACK_ZOOM, DEM_TILE_SIZE as TILE } from '../map/dem';
import { distanceM } from '../map/mercator';
import * as dem from '../route/route-ground';
import { loadTerrain } from './glide-terrain';

const tile = (height: number) => new Int16Array(TILE ** 2).fill(height);

it('interpolates across four fine tiles and previews a drag from the same tiles', async () => {
  const origin = { lat: 0, lon: 0 }, fine = 2 ** (DEM_PACK_ZOOM + 1);
  const load = vi.spyOn(dem, 'groundTile').mockImplementation(async key => {
    const [z, x, y] = key.split('/').map(Number);
    if (z === DEM_PACK_ZOOM) return tile(100);
    return tile(x === fine / 2 && y === fine / 2 ? 160 : 0);
  });
  const { grid, height, preview } = await loadTerrain(origin, new AbortController().signal);
  const { ground, size, stepM, at, index, corners } = grid, centre = index(origin);
  expect(stepM).toBe(40);
  expect(ground[centre]).toBe(40);
  expect(distanceM(origin, at(centre))).toBeCloseTo(0);
  expect(distanceM(origin, at(centre + size))).toBeCloseTo(stepM);
  expect(corners[0]![0]).toBeLessThan(at(0).lon);
  expect(corners[0]![1]).toBeGreaterThan(at(0).lat);
  const east = { lat: 0, lon: 0.25 * 360 / (fine * TILE) };
  expect(index(east)).toBe(centre);
  expect(height(east)).toBeCloseTo(60);
  const drag = preview(east)!;
  expect(drag.stepM).toBe(80);
  expect(drag.ground[drag.index(east)]).toBe(60);
  expect(preview({ lat: 1, lon: 0 })).toBeNull();
  expect(load).toHaveBeenCalledTimes(8);
});

it('wraps the dateline and falls back to the base tile where detail is unavailable', async () => {
  const origin = { lat: 45, lon: 179.99 }, across = { lat: 45, lon: -179.99 }, { signal } = new AbortController();
  const load = vi.spyOn(dem, 'groundTile').mockImplementation(async key => {
    const [z, x] = key.split('/').map(Number);
    return z === DEM_PACK_ZOOM ? tile(100) : x === 0 ? null : tile(200);
  });
  const { grid, preview } = await loadTerrain(origin, signal);
  expect(grid.ground[grid.index(origin)]).toBe(200);
  expect(grid.ground[grid.index(across)]).toBe(100);
  expect(preview(across)!.index(origin)).toBeGreaterThanOrEqual(0);
  load.mockImplementation(async key => key.split('/')[1] === '0' ? null : tile(100));
  const { index, ground } = (await loadTerrain(origin, signal)).grid;
  expect(ground[index(across)]).toBeNaN();
  load.mockResolvedValue(null);
  await expect(loadTerrain(origin, signal)).rejects.toThrow('Terrain unavailable');
});
