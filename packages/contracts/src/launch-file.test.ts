import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { LAUNCH_FILE_WIND_AGL_M, LAUNCH_HEAD_BYTES, LAUNCH_READ, decodeLaunchTile, encodeLaunchFile, encodeLaunchTile, launchTileAt, parseLaunchFile, type LaunchTile } from './launch-file.js';

const header = { model: 'gfs', buildId: 'build', sites: 'a1', frames: ['f0', 'f1'] };
const tile: LaunchTile = { ...header, layers: ['wind-10m-u', 'star-rating'], pge: 1, osm: 1,
  latE5: Int32Array.of(4655010, -3300000), lonE5: Int32Array.of(704421, -7000000), groundM: Float32Array.of(1200.5, NaN),
  aloftMps: Float32Array.of(1, 2, 3, NaN), aloftFromDeg: Float32Array.of(10, 20, 359.5, NaN),
  values: [Float32Array.of(1.1, -2, NaN, 0), Float32Array.of(4, 3, 0, NaN)], states: [Uint8Array.of(0, 1, 2, 3), Uint8Array.of(0, 0, 0, 2)], marks: [new Uint8Array(4).fill(LAUNCH_READ), new Uint8Array(4)] };
const stored = (x: number, bytes: Uint8Array) => ({ x, y: 90, bytes, sha256: createHash('sha256').update(bytes).digest('hex') });

it('reads back a tile, and finds it in the file', async () => {
  const bytes = deflateRawSync(encodeLaunchTile(tile)), file = encodeLaunchFile(header, [stored(133, bytes), stored(134, Uint8Array.of(1))]);
  const index = parseLaunchFile(file.subarray(0, LAUNCH_HEAD_BYTES)), row = index.tile(133, 90)!;
  expect(index.header).toEqual(header);
  expect(index.tile(133, 91)).toBeUndefined();
  expect(row.sha256).toBe(stored(133, bytes).sha256);
  expect(await decodeLaunchTile(file.slice(row.offset, row.offset + row.bytes))).toEqual(tile);
});

it('keeps no part of the inflated tile beyond its own arrays (#2084)', async () => {
  const { latE5, lonE5, groundM, aloftMps, aloftFromDeg, values, states, marks } = await decodeLaunchTile(deflateRawSync(encodeLaunchTile(tile)));
  for (const array of [latE5, lonE5, groundM, aloftMps, aloftFromDeg, ...values, ...states, ...marks]) expect(array.buffer.byteLength).toBe(array.byteLength);
});

it('owns only the launch directory copied from an offset view', () => {
  const tiles = [stored(133, Uint8Array.of(1, 2)), stored(134, Uint8Array.of(3))];
  const file = encodeLaunchFile(header, tiles);
  for (const buffer of [new Uint8Array(file.length + 17), Buffer.alloc(file.length + 17)]) {
    const input = buffer.subarray(17);
    input.set(file);
    const index = parseLaunchFile(input);
    input.fill(0);
    expect(index.bytes).toBe(88);
    expect(index.tile(134, 90)).toEqual({ offset: file.length - 1, bytes: 1, sha256: tiles[1]!.sha256 });
  }
});

it('uses the first matching launch in an unordered directory and checks every row', () => {
  const tiles = [stored(255, Uint8Array.of(1)), stored(0, Uint8Array.of(2)), stored(255, Uint8Array.of(3))];
  const file = encodeLaunchFile(header, tiles), end = file.length - 3;
  const index = parseLaunchFile(file.subarray(0, end));
  expect(index.tile(255, 90)?.sha256).toBe(tiles[0]!.sha256);
  expect(index.tile(0, 90)?.sha256).toBe(tiles[1]!.sha256);
  expect(index.tile(255, 91)).toBeUndefined();
  for (const [field, value] of [[4, end], [8, 0], [8, 2 * 1024 * 1024 + 1]] as const) {
    const bad = file.slice();
    new DataView(bad.buffer).setUint32(end - 44 + field, value, true);
    expect(() => parseLaunchFile(bad)).toThrow('Invalid launch file index');
  }
});

it('keeps the stored layout', () => {
  // Retained files and deployed readers hold these bytes: a change here is a new version.
  expect(LAUNCH_FILE_WIND_AGL_M).toBe(750);
  const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  expect(digest(encodeLaunchTile(tile))).toBe('61d287c0bf48a1fb0b74d9c0f4cc1530a08c7874424101725517653068003570');
  expect(digest(encodeLaunchFile(header, [stored(133, Uint8Array.of(1, 2)), stored(134, Uint8Array.of(3))]))).toBe('f177bc83b4e33c986bf44eb0d401f1341233c3318feb4539c6d12ad8f25714b7');
});

it('refuses a damaged file or tile', async () => {
  const raw = encodeLaunchTile(tile), file = encodeLaunchFile(header, [stored(133, deflateRawSync(raw))]);
  expect(() => parseLaunchFile(file.subarray(0, 8))).toThrow('Not a launch file');
  expect(() => parseLaunchFile(file.subarray(0, 80))).toThrow('cut short');
  const moved = file.slice(), json = new DataView(moved.buffer).getUint32(4, true);
  moved[12 + json + 4]!++;
  expect(() => parseLaunchFile(moved)).toThrow('Invalid launch file index');
  await expect(decodeLaunchTile(deflateRawSync(raw.subarray(0, -1)))).rejects.toThrow('Invalid Launch tile');
  await expect(decodeLaunchTile(deflateRawSync(raw).subarray(0, 40))).rejects.toThrow();
  // A valid header alone suffices to reject an oversized body.
  const large = new TextEncoder().encode(JSON.stringify({ ...header, layers: tile.layers, pge: 100_000, osm: 100_000, frames: Array.from({ length: 10 }, (_, i) => 'f' + i) }));
  const prefix = new Uint8Array(4 + large.length);
  new DataView(prefix.buffer).setUint32(0, large.length, true);
  prefix.set(large, 4);
  await expect(decodeLaunchTile(deflateRawSync(prefix))).rejects.toThrow('exceeds its budget');
  await expect(decodeLaunchTile(deflateRawSync(new Uint8Array(17 * 1024 * 1024)))).rejects.toThrow();
  expect(() => encodeLaunchTile({ ...tile, marks: [] })).toThrow('differ from its header');
});

it('puts a launch in its web map tile', () => {
  expect(launchTileAt(46.5501, 7.04421)).toEqual({ x: 133, y: 90 });
  expect(launchTileAt(-89.9, 180)).toEqual({ x: 255, y: 255 });
});
