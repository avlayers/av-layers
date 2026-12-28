import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { parseRouteWeatherIndex, routeWeatherPrefix, ROUTE_CELL_BYTES, ROUTE_HOURS, ROUTE_RECORD_BYTES, ROUTE_TILE } from '@av/contracts/route-weather';
import { fixtureManifestV5 } from '~tests/forecast-fixture.js';
import { MemoryStorage } from '~tests/memory-storage.js';
import { sha256 } from '../apps/batch/src/local-file.js';
import { stageRouteWeather } from './route-weather.js';

it('transposes sequential weather across shard, day and partial tile boundaries', async () => {
  const store = new MemoryStorage(), manifest = fixtureManifestV5(), width = 257, height = 17;
  const grid = manifest.surfaces.find(s => s.kind === 'native')!.grid;
  Object.assign(grid, { width, height });
  const hour = manifest.frames[0]!;
  manifest.frames = Array.from({ length: 25 }, (_, h) => ({ ...hour, id: `f${h}`, validTime: new Date(Date.parse(hour.validTime) + h * 3600000).toISOString() }));
  const prefix = routeWeatherPrefix(manifest.model, manifest.buildId);
  const stage = (await stageRouteWeather(store, manifest, manifest.mapData!))!;
  const source = Array.from(manifest.frames, (_, f) => {
    const data = Buffer.alloc(width * height * ROUTE_CELL_BYTES);
    for (let i = 0; i < data.length; i++) data[i] = 1 + (i + 11 * f) % 253;
    return data;
  });
  try {
    for (const [f, data] of source.entries()) await stage.onRouteFrame(f, data);
    expect(store.objects.size).toBe(0);
    expect(await stage.publish()).toMatchObject({ objects: 3 });
  } finally { await stage.close(); }

  const key = `${prefix}/index.bin`, directory = store.bytes(key)!;
  expect(store.objects.get(key)?.metadata?.sha256).toBe(sha256(directory));
  const index = parseRouteWeatherIndex(directory, manifest, manifest.mapData!);
  for (const tile of [0, 16, 17, 31, 32, 33]) for (const window of [0, 1]) {
    const ref = index(tile, window), file = store.bytes(`${prefix}/${ref.part}.bin`)!;
    expect(ref.stored).toEqual({ bytes: file.length, sha256: sha256(file) });
    const body = file.subarray(ref.offset, ref.offset + ref.bytes);
    expect(sha256(body)).toBe(ref.sha256);
    const raw = gunzipSync(body);
    expect(raw.length).toBe(ROUTE_RECORD_BYTES);
    const expected = Buffer.alloc(ROUTE_RECORD_BYTES);
    for (let i = 0; i < expected.length; i += ROUTE_CELL_BYTES) {
      const cell = i / ROUTE_CELL_BYTES;
      const frame = source[window * ROUTE_HOURS + Math.floor(cell / ROUTE_TILE ** 2)];
      const x = tile % 17 * ROUTE_TILE + cell % ROUTE_TILE;
      const y = Math.floor(tile / 17) * ROUTE_TILE + Math.floor(cell / ROUTE_TILE) % ROUTE_TILE;
      const start = (y * width + x) * ROUTE_CELL_BYTES;
      if (frame && x < width && y < height) frame.copy(expected, i, start, start + ROUTE_CELL_BYTES);
    }
    expect(raw.equals(expected)).toBe(true);
  }
});

it('rejects gaps and an incomplete capture, and skips unsupported weather without publishing any parts', async () => {
  const store = new MemoryStorage(), manifest = fixtureManifestV5();
  const stage = (await stageRouteWeather(store, manifest, manifest.mapData!))!;
  try {
    await expect(stage.publish()).rejects.toThrow('Incomplete route weather capture');
    await expect(stage.onRouteFrame(1, Uint8Array.of(0))).rejects.toThrow('Invalid route weather frame');
    await stage.onRouteFrame(0, undefined);
    expect(await stage.publish()).toBeUndefined();
    expect(store.objects.size).toBe(0);
  } finally { await stage.close(); }
});
