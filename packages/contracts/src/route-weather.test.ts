import { expect, it } from 'vitest';
import { fixtureManifestV5 } from '~tests/forecast-fixture.js';
import { mapFrameCount, PRODUCTS } from './products.js';
import {
  encodeRouteWeatherIndex, legacyRouteWeatherPrefixes, parseRouteWeatherIndex, routeWeatherLayout,
  routeWeatherPrefix, ROUTE_INDEX_LIMIT
} from './route-weather.ts';

it.each(PRODUCTS)('fits every rendered hour of $modelId in bounded route records and one index', product => {
  const base = fixtureManifestV5({ model: product.modelId });
  const frames = Array.from({ length: mapFrameCount(product) }, (_, i) => ({ ...base.frames[0]!, id: `f${i}` }));
  const m = { ...base, frames, mapFrameCount: frames.length };
  const layout = routeWeatherLayout(m)!;
  expect(layout).toBeDefined();
  const { columns, rows, windows, parts, tilesPerPart, recordBytes, maxRecord } = layout;
  expect(recordBytes).toBeLessThan(maxRecord);
  expect(maxRecord).toBeLessThanOrEqual(512 * 1024);
  const count = columns * rows * windows, perPart = tilesPerPart * windows;
  const ref = { bytes: maxRecord, sha256: 'a'.repeat(64) };
  const shards = Array.from({ length: parts }, (_, i) => ({
    ...ref, bytes: Math.min(perPart, count - i * perPart) * maxRecord
  }));
  const bytes = encodeRouteWeatherIndex(m, base.mapData!, shards, Array.from({ length: count }, () => ref));
  expect(bytes.byteLength).toBeLessThanOrEqual(ROUTE_INDEX_LIMIT);
  const last = parseRouteWeatherIndex(bytes, m, base.mapData!)(columns * rows - 1, windows - 1);
  expect(last.offset + last.bytes).toBe(shards.at(-1)!.bytes);
});

it('keeps the published GFS layout at 72 map frames and fits 103 in five windows', () => {
  const base = fixtureManifestV5(), size = (frameCount: number) => {
    const frames = Array.from({ length: frameCount }, (_, i) => ({ ...base.frames[0]!, id: `f${i}` }));
    const m = { ...base, frames, mapFrameCount: frameCount }, { windows, tilesPerPart, parts, columns, rows } = routeWeatherLayout(m)!;
    const count = columns * rows * windows, perPart = tilesPerPart * windows, ref = { bytes: 1, sha256: 'a'.repeat(64) };
    const shards = Array.from({ length: parts }, (_, i) => ({ ...ref, bytes: Math.min(perPart, count - i * perPart) }));
    const bytes = encodeRouteWeatherIndex(m, base.mapData!, shards, Array.from({ length: count }, () => ref)).byteLength;
    return [windows, tilesPerPart, parts, bytes];
  };
  expect(size(72)).toEqual([3, 32, 130, 454_668]);
  expect(size(103)).toEqual([5, 25, 166, 755_132]);
  expect(size(103)[3]).toBeLessThanOrEqual(ROUTE_INDEX_LIMIT);
});

it('addresses every GFS record across part boundaries and binds the window to the published source', () => {
  const base = fixtureManifestV5(), map = base.mapData!;
  const frames = Array.from({ length: 72 }, (_, i) => ({ ...base.frames[0]!, id: `f${i}` }));
  const m = { ...base, frames, mapFrameCount: frames.length };
  expect(routeWeatherLayout({ ...m, mapData: undefined, surfaces: m.surfaces.filter(s => s.kind === 'native') })).toBeUndefined();
  const { columns, rows, windows, parts, tilesPerPart } = routeWeatherLayout(m)!;
  expect([columns, rows, windows, parts]).toEqual([90, 46, 3, 130]);
  const records = Array.from({ length: rows * columns * windows }, (_, i) =>
    ({ bytes: 100 + i, sha256: i.toString(16).padStart(64, '0') }));
  const perPart = tilesPerPart * windows;
  const shards = Array.from({ length: parts }, (_, i) => ({
    bytes: records.slice(i * perPart, (i + 1) * perPart).reduce((sum, record) => sum + record.bytes, 0),
    sha256: 'a'.repeat(64)
  }));
  const bytes = encodeRouteWeatherIndex(m, map, shards, records);
  expect(routeWeatherPrefix(m.model, m.buildId)).toBe(`route-weather/v4/${m.model}/${m.buildId}`);
  expect(new TextDecoder().decode(bytes.subarray(0, 19))).toBe('["route-weather/v4"');
  for (const ch of ['1', '2', '3'] as const) {
    const legacy = bytes.slice();
    legacy[17] = ch.charCodeAt(0);
    expect(() => parseRouteWeatherIndex(legacy, m, map)).toThrow('Wrong route weather index');
  }
  expect(bytes.length).toBeLessThan(ROUTE_INDEX_LIMIT);
  const read = parseRouteWeatherIndex(bytes, m, map);
  expect(read(0, 0)).toEqual({ part: 0, stored: shards[0], offset: 0, ...records[0] });
  expect(read(32, 0)).toEqual({ part: 1, stored: shards[1], offset: 0, ...records[96] });
  expect(read(4139, 2)).toEqual({ part: 129, stored: shards.at(-1), offset: shards.at(-1)!.bytes - records.at(-1)!.bytes, ...records.at(-1) });
  expect(() => read(0, 3)).toThrow();
  expect(() => read(4140, 0)).toThrow();
  expect(() => parseRouteWeatherIndex(bytes, { ...m, frames: frames.toReversed() }, map)).toThrow();
  expect(() => parseRouteWeatherIndex(bytes, { ...m, buildId: 'other' }, map)).toThrow();
  expect(() => parseRouteWeatherIndex(bytes, m, { ...map, sha256: 'b'.repeat(64) })).toThrow();
  expect(() => parseRouteWeatherIndex(bytes, m, { ...map, bytes: map.bytes + 1 })).toThrow();
  expect(() => parseRouteWeatherIndex(bytes, { ...m, mapData: { ...map, sha256: 'b'.repeat(64) } }, map)).toThrow('Route weather identity mismatch');
  expect(() => parseRouteWeatherIndex(bytes, { ...m, mapData: { ...map, bytes: map.bytes + 1 } }, map)).toThrow('Route weather identity mismatch');
  expect(parseRouteWeatherIndex(bytes, { ...m, mapData: undefined }, map)(0, 0)).toEqual({ part: 0, stored: shards[0], offset: 0, ...records[0] });
  expect(routeWeatherPrefix('gfs', 'b1')).toBe('route-weather/v4/gfs/b1');
  expect(legacyRouteWeatherPrefixes('gfs', 'b1')).toEqual(['route-weather/v3/gfs/b1', 'route-weather/v2/gfs/b1', 'route-weather/v1/gfs/b1']);
  expect(() => parseRouteWeatherIndex(bytes.subarray(0, -1), m, map)).toThrow();
  bytes.fill(0, bytes.length - 36);
  expect(() => parseRouteWeatherIndex(bytes, m, map)).toThrow();
});
