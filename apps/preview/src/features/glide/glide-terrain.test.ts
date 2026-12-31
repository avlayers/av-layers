import { expect, it, vi } from 'vitest';
import { DEM_PACK_ZOOM } from '@av/packs/sources';
import { TERRAIN_TILE_SIZE as TILE } from '@av/client/terrain';
import { distanceM } from '../map/mercator';
import { loadTerrain, maxRadiusM } from './glide-terrain';

const tile = (height: number) => new Int16Array(TILE ** 2).fill(height);

it('interpolates across four fine tiles and previews a drag from the same tiles', async () => {
  const origin = { lat: 0, lon: 0 }, fine = 2 ** (DEM_PACK_ZOOM + 1);
  const load = vi.fn(async (key: string) => {
    const [z, x, y] = key.split('/').map(Number);
    if (z === DEM_PACK_ZOOM) return tile(100);
    return tile(x === fine / 2 && y === fine / 2 ? 160 : 0);
  });
  const { grid, height, preview } = await loadTerrain(origin, new AbortController().signal, load);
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
  const load = vi.fn(async (key: string) => {
    const [z, x] = key.split('/').map(Number);
    return z === DEM_PACK_ZOOM ? tile(100) : x === 0 ? null : tile(200);
  });
  const { grid, preview } = await loadTerrain(origin, signal, load);
  expect(grid.ground[grid.index(origin)]).toBe(200);
  expect(grid.ground[grid.index(across)]).toBe(100);
  expect(preview(across)!.index(origin)).toBeGreaterThanOrEqual(0);
  load.mockImplementation(async key => key.split('/')[1] === '0' ? null : tile(100));
  const { index, ground } = (await loadTerrain(origin, signal, load)).grid;
  expect(ground[index(across)]).toBeNaN();
  load.mockResolvedValue(null);
  await expect(loadTerrain(origin, signal, load)).rejects.toThrow('Terrain unavailable');
});

it('skips an aborted request and drops terrain completed for an old launch', async () => {
  const origin = { lat: 45, lon: 0 }, controller = new AbortController();
  const load = vi.fn(async (_key: string, signal: AbortSignal) => {
    expect(signal).toBe(controller.signal);
    return tile(0);
  });
  await expect(loadTerrain(origin, AbortSignal.abort(), load)).rejects.toMatchObject({ name: 'AbortError' });
  expect(load).not.toHaveBeenCalled();
  const pending = loadTerrain(origin, controller.signal, load);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
});

it('returns NaN for out-of-range terrain rows and columns', async () => {
  const origin = { lat: 0, lon: 0 };
  const load = vi.fn(async () => tile(120));
  const { height, preview } = await loadTerrain(origin, new AbortController().signal, load);
  expect(height(origin)).toBe(120);
  // North (row < 0), south (row >= rows), west (column < 0), and east (column >= width) of loaded tiles.
  for (const outside of [
    { lat: 1, lon: 0 },
    { lat: -1, lon: 0 },
    { lat: 0, lon: -1 },
    { lat: 0, lon: 1 }
  ]) {
    expect(height(outside)).toBeNaN();
    expect(preview(outside)).toBeNull();
  }
});

it('scales stepM proportionally when expanding radiusM so grid size stays at 601 and tiles stay <= 8', async () => {
  const origin = { lat: 39.7, lon: 44.3 };
  for (const spanM of [24000, maxRadiusM]) {
    const load = vi.fn(async () => tile(1000));
    const { grid, preview } = await loadTerrain(origin, new AbortController().signal, load, spanM);
    expect(grid.size).toBe(601);
    expect(grid.stepM).toBe(40 * spanM / 12000);
    expect((grid.size >> 1) * grid.stepM).toBe(spanM);
    const drag = preview(origin)!;
    expect(drag.size).toBe(301);
    expect(drag.stepM).toBe(80 * spanM / 12000);
    expect(load.mock.calls.length).toBeLessThanOrEqual(8);
  }
});
