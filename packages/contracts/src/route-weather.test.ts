import { expect, it } from 'vitest';
import { fixtureManifestV5 } from '~tests/forecast-fixture.js';
import {
  encodeRouteWeatherIndex, parseRouteWeatherIndex, routeWeatherLayout, ROUTE_INDEX_LIMIT, ROUTE_TILES_PER_PART
} from './route-weather.ts';

it('addresses every GFS record across part boundaries and binds the window to the published source', () => {
  const base = fixtureManifestV5(), map = base.mapData!;
  const frames = Array.from({ length: 72 }, (_, i) => ({ ...base.frames[0]!, id: `f${i}` }));
  const m = { ...base, frames, mapFrameCount: frames.length };
  expect(routeWeatherLayout({ ...m, mapData: undefined, surfaces: m.surfaces.filter(s => s.kind === 'native') })).toBeUndefined();
  const { columns, rows, windows, parts } = routeWeatherLayout(m)!;
  expect([columns, rows, windows, parts]).toEqual([90, 46, 3, 130]);
  const records = Array.from({ length: rows * columns * windows }, (_, i) =>
    ({ bytes: 100 + i, sha256: i.toString(16).padStart(64, '0') }));
  const perPart = ROUTE_TILES_PER_PART * windows;
  const shards = Array.from({ length: parts }, (_, i) => ({
    bytes: records.slice(i * perPart, (i + 1) * perPart).reduce((sum, record) => sum + record.bytes, 0),
    sha256: 'a'.repeat(64)
  }));
  const bytes = encodeRouteWeatherIndex(m, map, shards, records);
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
  expect(() => parseRouteWeatherIndex(bytes.subarray(0, -1), m, map)).toThrow();
  bytes.fill(0, bytes.length - 36);
  expect(() => parseRouteWeatherIndex(bytes, m, map)).toThrow();
});
