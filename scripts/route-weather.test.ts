import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import type { StoredModelPointer } from '@av/contracts';
import {
  legacyRouteWeatherPrefixes, parseRouteWeatherIndex, routeWeatherKey, routeWeatherLayout, routeWeatherPrefix
} from '@av/contracts/route-weather';
import { fixtureManifestV5 } from '~tests/forecast-fixture.js';
import { MemoryStorage } from '~tests/memory-storage.js';
import { sha256 } from '../apps/batch/src/local-file.js';
import { needsRouteWeather, pruneRouteWeather, stageRouteWeather } from './route-weather.js';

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

it('pruneRouteWeather deletes nothing on missing pointer, ignores nested index.bin, leaves payloads on index failure, and propagates abort', async () => {
  const [Z, A, B] = ['20261130T180000Z-z', '20261201T000000Z-a', '20261201T060000Z-b'] as const;
  const pointer = (latestBuildId: string, retained: string[]): StoredModelPointer => ({
    version: 1, model: 'gfs', latestBuildId,
    retained: retained.map(buildId => ({ buildId, manifestKey: `builds/gfs/${buildId}/manifest.json`, cycle: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-09T00:00:00.000Z' }))
  });
  const seed = (store: MemoryStorage) => {
    for (const id of [Z, A, B]) {
      const prefix = routeWeatherPrefix('gfs', id);
      store.set(routeWeatherKey(prefix), Uint8Array.of(1), { metadata: { sha256: 'b'.repeat(64) } });
      store.set(routeWeatherKey(prefix, 0), Uint8Array.of(2));
    }
    store.set(`${routeWeatherPrefix('gfs', Z)}/nested/index.bin`, Uint8Array.of(3));
    store.set(routeWeatherKey(routeWeatherPrefix('icon-eu', Z)), Uint8Array.of(4));
    store.set(`series/v1/gfs/${Z}/index.json`, Uint8Array.of(5));
  };

  // A nested index.bin alone never counts as a published top-level index.
  const nestedOnly = new MemoryStorage();
  nestedOnly.set(`${routeWeatherPrefix('gfs', A)}/nested/index.bin`, Uint8Array.of(1), { metadata: { sha256: 'b'.repeat(64) } });
  expect(await needsRouteWeather(nestedOnly, 'gfs', A, false)).toBe(true);

  // An XC file written before v4 keeps a published v3 copy; an undigested v3 index does not count (#1987).
  const older = new MemoryStorage(), v3 = routeWeatherKey(routeWeatherPrefix('gfs', A, 'v3'));
  older.set(v3, Uint8Array.of(1));
  expect(await needsRouteWeather(older, 'gfs', A, true)).toBe(true);
  older.set(v3, Uint8Array.of(1), { metadata: { sha256: 'b'.repeat(64) } });
  expect(await needsRouteWeather(older, 'gfs', A, true)).toBe(false);
  expect(await needsRouteWeather(older, 'gfs', A, false)).toBe(true);

  // Missing ending pointer deletes nothing.
  const missing = new MemoryStorage();
  seed(missing);
  const beforeMissing = new Map(missing.objects);
  expect(await pruneRouteWeather(missing, pointer(B, [B, A]), null, B)).toBe(0);
  expect(missing.objects).toEqual(beforeMissing);

  // Failed index delete leaves payloads (including nested index.bin) intact.
  const failing = new MemoryStorage();
  seed(failing);
  const failBatches: string[][] = [];
  failing.delete = async keys => {
    failBatches.push([...keys]);
    throw new Error('index delete failed');
  };
  await expect(pruneRouteWeather(failing, pointer(B, [B, A]), pointer(B, [B, A]), B)).rejects.toThrow('index delete failed');
  expect(failBatches).toEqual([[routeWeatherKey(routeWeatherPrefix('gfs', Z))]]);
  expect(failing.bytes(routeWeatherKey(routeWeatherPrefix('gfs', Z), 0))).toBeDefined();
  expect(failing.bytes(`${routeWeatherPrefix('gfs', Z)}/nested/index.bin`)).toBeDefined();

  // Abort between deletion phases removes only the top-level index; retry finishes parts and preserves unrelated prefixes.
  const interrupted = new MemoryStorage();
  seed(interrupted);
  const batches: string[][] = [];
  const abortController = new AbortController();
  const baseDelete = interrupted.delete.bind(interrupted);
  interrupted.delete = async keys => {
    batches.push([...keys]);
    await baseDelete(keys);
    if (keys.includes(routeWeatherKey(routeWeatherPrefix('gfs', Z)))) abortController.abort(new Error('phase abort'));
  };
  await expect(pruneRouteWeather(interrupted, pointer(B, [B, A]), pointer(B, [B, A]), B, abortController.signal)).rejects.toThrow('phase abort');
  expect(batches).toEqual([[routeWeatherKey(routeWeatherPrefix('gfs', Z))]]);
  expect(interrupted.bytes(routeWeatherKey(routeWeatherPrefix('gfs', Z)))).toBeUndefined();
  expect(interrupted.bytes(routeWeatherKey(routeWeatherPrefix('gfs', Z), 0))).toBeDefined();
  expect(interrupted.bytes(`${routeWeatherPrefix('gfs', Z)}/nested/index.bin`)).toBeDefined();

  interrupted.delete = async keys => { batches.push([...keys]); await baseDelete(keys); };
  expect(await pruneRouteWeather(interrupted, pointer(B, [B, A]), pointer(B, [B, A]), B)).toBe(2);
  expect(batches[1]).toEqual(expect.arrayContaining([
    routeWeatherKey(routeWeatherPrefix('gfs', Z), 0),
    `${routeWeatherPrefix('gfs', Z)}/nested/index.bin`
  ]));
  expect(batches[1]).toHaveLength(2);
  expect(interrupted.bytes(routeWeatherKey(routeWeatherPrefix('icon-eu', Z)))).toBeDefined();
  expect(interrupted.bytes(`series/v1/gfs/${Z}/index.json`)).toBeDefined();

  // Transitional v1 + v2 + v3 drain: prunes retired builds across v3 and legacy v2/v1 while keeping retained copies and other models.
  const dual = new MemoryStorage();
  const [v2Gfs, v1Gfs] = [
    (id: string) => legacyRouteWeatherPrefixes('gfs', id)[0],
    (id: string) => legacyRouteWeatherPrefixes('gfs', id)[1]
  ];
  for (const id of [Z, A, B]) {
    for (const pfx of [routeWeatherPrefix('gfs', id), v2Gfs(id), v1Gfs(id)]) {
      dual.set(routeWeatherKey(pfx), Uint8Array.of(1), { metadata: { sha256: 'b'.repeat(64) } });
      dual.set(routeWeatherKey(pfx, 0), Uint8Array.of(2));
    }
  }
  for (const pfx of legacyRouteWeatherPrefixes('icon-eu', Z)) dual.set(routeWeatherKey(pfx), Uint8Array.of(4));
  expect(await pruneRouteWeather(dual, pointer(B, [B, A]), pointer(B, [B, A]), B)).toBe(6);
  expect(dual.bytes(routeWeatherKey(routeWeatherPrefix('gfs', Z)))).toBeUndefined();
  expect(dual.bytes(routeWeatherKey(v2Gfs(Z)))).toBeUndefined();
  expect(dual.bytes(routeWeatherKey(v1Gfs(Z)))).toBeUndefined();
  expect(dual.bytes(routeWeatherKey(v1Gfs(Z), 0))).toBeUndefined();
  expect(dual.bytes(routeWeatherKey(routeWeatherPrefix('gfs', A)))).toBeDefined();
  expect(dual.bytes(routeWeatherKey(v2Gfs(A)))).toBeDefined();
  expect(dual.bytes(routeWeatherKey(v1Gfs(A)))).toBeDefined();
  for (const pfx of legacyRouteWeatherPrefixes('icon-eu', Z)) expect(dual.bytes(routeWeatherKey(pfx))).toBeDefined();
});

it('pruneRouteWeather protects retained builds across route-weather/v2 and legacy route-weather/v1 and drains v1 index-first on rotation', async () => {
  const [Z, A, B, C, D, E] = [
    '20261130T180000Z-z',
    '20261201T000000Z-a',
    '20261201T060000Z-b',
    '20261201T120000Z-c',
    '20261201T180000Z-d',
    '20261202T000000Z-e'
  ] as const;
  const pointer = (latestBuildId: string, retained: readonly string[]): StoredModelPointer => ({
    version: 1, model: 'gfs', latestBuildId,
    retained: retained.map(buildId => ({ buildId, manifestKey: `builds/gfs/${buildId}/manifest.json`, cycle: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-09T00:00:00.000Z' }))
  });
  const v1Prefix = (model: string, id: string) => `route-weather/v1/${model}/${id}`;
  const store = new MemoryStorage();
  for (const id of [Z, A, B, C]) {
    store.set(routeWeatherKey(v1Prefix('gfs', id)), Uint8Array.of(1), { metadata: { sha256: 'a'.repeat(64) } });
    store.set(routeWeatherKey(v1Prefix('gfs', id), 0), Uint8Array.of(2));
  }
  store.set(`${v1Prefix('gfs', Z)}/nested/index.bin`, Uint8Array.of(3));
  for (const id of [B, C, D]) {
    const p = routeWeatherPrefix('gfs', id);
    store.set(routeWeatherKey(p), Uint8Array.of(4), { metadata: { sha256: 'b'.repeat(64) } });
    store.set(routeWeatherKey(p, 0), Uint8Array.of(5));
  }
  store.set(routeWeatherKey(v1Prefix('icon-eu', Z)), Uint8Array.of(6));
  store.set(routeWeatherKey(routeWeatherPrefix('icon-eu', Z)), Uint8Array.of(7));

  const batches: string[][] = [];
  const baseDelete = store.delete.bind(store);
  store.delete = async keys => { batches.push([...keys]); await baseDelete(keys); };

  // Rollback C/CBA -> A/CBA while writing C protects {A, B, C} in both v2 and v1, retiring v2 D and v1 Z index-first.
  expect(await pruneRouteWeather(store, pointer(C, [C, B, A]), pointer(A, [C, B, A]), C)).toBe(5);
  expect(batches).toEqual([
    [routeWeatherKey(routeWeatherPrefix('gfs', D))],
    [routeWeatherKey(routeWeatherPrefix('gfs', D), 0)],
    [routeWeatherKey(v1Prefix('gfs', Z))],
    expect.arrayContaining([routeWeatherKey(v1Prefix('gfs', Z), 0), `${v1Prefix('gfs', Z)}/nested/index.bin`])
  ]);
  expect(batches[3]).toHaveLength(2);
  for (const id of [A, B, C]) {
    expect(store.bytes(routeWeatherKey(v1Prefix('gfs', id)))).toBeDefined();
    expect(store.bytes(routeWeatherKey(v1Prefix('gfs', id), 0))).toBeDefined();
  }
  for (const id of [B, C]) {
    expect(store.bytes(routeWeatherKey(routeWeatherPrefix('gfs', id)))).toBeDefined();
    expect(store.bytes(routeWeatherKey(routeWeatherPrefix('gfs', id), 0))).toBeDefined();
  }

  // Once pointers advance to E/[E, D] (beyond all v1 builds), v1 drains completely while retained v2 copies survive.
  for (const id of [D, E]) {
    const p = routeWeatherPrefix('gfs', id);
    store.set(routeWeatherKey(p), Uint8Array.of(8), { metadata: { sha256: 'c'.repeat(64) } });
    store.set(routeWeatherKey(p, 0), Uint8Array.of(9));
  }
  batches.length = 0;
  expect(await pruneRouteWeather(store, pointer(E, [E, D]), pointer(E, [E, D]), E)).toBe(10);
  expect(batches).toEqual([
    expect.arrayContaining([B, C].map(id => routeWeatherKey(routeWeatherPrefix('gfs', id)))),
    expect.arrayContaining([B, C].map(id => routeWeatherKey(routeWeatherPrefix('gfs', id), 0))),
    expect.arrayContaining([A, B, C].map(id => routeWeatherKey(v1Prefix('gfs', id)))),
    expect.arrayContaining([A, B, C].map(id => routeWeatherKey(v1Prefix('gfs', id), 0)))
  ]);
  expect((await store.list('route-weather/v1/gfs/')).map(o => o.key)).toEqual([]);
  expect((await store.list(routeWeatherPrefix('gfs', ''))).map(o => o.key).sort()).toEqual([
    routeWeatherKey(routeWeatherPrefix('gfs', D)),
    routeWeatherKey(routeWeatherPrefix('gfs', D), 0),
    routeWeatherKey(routeWeatherPrefix('gfs', E)),
    routeWeatherKey(routeWeatherPrefix('gfs', E), 0)
  ].sort());
  expect(store.bytes(routeWeatherKey(v1Prefix('icon-eu', Z)))).toBeDefined();
  expect(store.bytes(routeWeatherKey(routeWeatherPrefix('icon-eu', Z)))).toBeDefined();
});
