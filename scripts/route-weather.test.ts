import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { parseRouteWeatherIndex, routeWeatherLayout, routeWeatherPrefix } from '@av/contracts/route-weather';
import { fixtureManifestV5 } from '~tests/forecast-fixture.js';
import { MemoryStorage } from '~tests/memory-storage.js';
import { sha256 } from '../apps/batch/src/local-file.js';
import { stageRouteWeather } from './route-weather.js';

it.each([
  ['gfs', 257, 17],
  ['icon-eu', 449, 33],
  ['rrfs', 513, 65]
] as const)('transposes %s weather across shard, time and partial tile boundaries', async (model, nx, ny) => {
  const store = new MemoryStorage(), manifest = fixtureManifestV5({ model });
  const grid = manifest.surfaces.find(s => s.kind === 'native')!.grid;
  Object.assign(grid, { width: nx, height: ny });
  const hour = manifest.frames[0]!;
  manifest.frames = Array.from({ length: 25 }, (_, h) => ({ ...hour, id: `f${h}`, validTime: new Date(Date.parse(hour.validTime) + h * 3600000).toISOString() }));
  const prefix = routeWeatherPrefix(manifest.model, manifest.buildId);
  const { width, height, cellBytes, columns, rows, windows, hours, recordBytes, tile: side, tilesPerPart } = routeWeatherLayout(manifest)!;
  const stage = (await stageRouteWeather(store, manifest, manifest.mapData!))!;
  const source = Array.from(manifest.frames, (_, f) => {
    const data = Buffer.alloc(width * height * cellBytes);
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
  // The regional reader joins adjacent tiles, including in the shorter final part.
  for (const start of [0, tilesPerPart]) {
    const first = index(start, 0), next = model === 'gfs' ? index(start, 1) : index(start + 1, 0);
    expect(first.offset).toBe(0);
    expect(next).toMatchObject({ part: first.part, offset: first.bytes });
  }
  for (const tile of [0, columns - 1, columns, tilesPerPart - 1, tilesPerPart, columns * rows - 1]) for (const window of [0, windows - 1]) {
    const ref = index(tile, window), file = store.bytes(`${prefix}/${ref.part}.bin`)!;
    expect(ref.stored).toEqual({ bytes: file.length, sha256: sha256(file) });
    const body = file.subarray(ref.offset, ref.offset + ref.bytes);
    expect(sha256(body)).toBe(ref.sha256);
    const raw = gunzipSync(body);
    expect(raw.length).toBe(recordBytes);
    const expected = Buffer.alloc(recordBytes);
    for (let i = 0; i < expected.length; i += cellBytes) {
      const cell = i / cellBytes;
      const frame = source[window * hours + Math.floor(cell / side ** 2)];
      const x = tile % columns * side + cell % side;
      const y = Math.floor(tile / columns) * side + Math.floor(cell / side) % side;
      const start = (y * width + x) * cellBytes;
      if (frame && x < width && y < height) frame.copy(expected, i, start, start + cellBytes);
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
