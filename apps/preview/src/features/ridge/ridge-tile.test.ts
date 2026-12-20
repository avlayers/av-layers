import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { decodeRidgeTile, readRidgeManifest } from './ridge-tile';

const dir = new URL('../../../../batch/src/ridge/', import.meta.url);
const golden = JSON.parse(readFileSync(new URL('golden.json', dir), 'utf8')) as { x: number; y: number; samples: Record<string, [number, number, number, number]> };
const bytes = new Uint8Array(readFileSync(new URL('golden.ridge', dir)));

it('decodes the golden tile to the builder\'s samples, each at its plane\'s own resolution', async () => {
  const tile = await decodeRidgeTile(bytes, golden);
  const planes = [Float32Array.from(tile.east, c => c * tile.step), Float32Array.from(tile.north, c => c * tile.step), tile.relief, tile.rix], sides = [512, 512, 128, 32];
  expect([tile.x, tile.y]).toEqual([golden.x, golden.y]);
  for (const [plane, row, col, value] of Object.values(golden.samples)) expect(planes[plane]![row * sides[plane]! + col]).toBeCloseTo(value, 3);
});

it('refuses another file', async () => {
  await expect(decodeRidgeTile(new Uint8Array(64))).rejects.toThrow('Not a ridge tile');
});

it('rejects a tile for another address, including an invalid canonical address', async () => {
  const { x, y } = golden;
  await expect(decodeRidgeTile(bytes, { x: x + 1, y })).rejects.toThrow('address');
  await expect(decodeRidgeTile(bytes, { x, y: y + 1 })).rejects.toThrow('address');
  for (const [offset, value] of [[17, 9], [19, 4], [21, 4]]) {
    const bad = bytes.slice();
    bad[offset] = value;
    await expect(decodeRidgeTile(bad)).rejects.toThrow('address');
  }
});

it('rejects zero steps and an unrepresentable relief knee', async () => {
  for (const [offset, value] of [[23, 0], [25, 0], [27, 0], [29, 0], [27, 253], [27, 512]]) {
    const bad = bytes.slice();
    new DataView(bad.buffer).setUint16(offset, value, true);
    await expect(decodeRidgeTile(bad)).rejects.toThrow('steps');
  }
});

const header = new Uint8Array(32);
header.set([65, 86, 82, 77, 1]);
header.set([10, 0, 4], 17);

it('rejects a manifest for another zoom or side', async () => {
  for (const offset of [17, 19]) {
    const bad = header.slice();
    bad[offset] = 0;
    await expect(readRidgeManifest(bad)).rejects.toThrow('Not a ridge manifest');
  }
});

it('bounds inflated terrain planes and manifest bitmaps to their exact sizes', async () => {
  const packed = async (head: Uint8Array, size: number) => {
    const stream = new Blob([new Uint8Array(size)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return new Uint8Array([...head, ...new Uint8Array(await new Response(stream).arrayBuffer())]);
  };
  const tileBytes = 2 * 512 ** 2 + 128 ** 2 + 32 ** 2, manifestBytes = 2 * 1024 ** 2 / 8;
  const { built, stored } = await readRidgeManifest(await packed(header, manifestBytes));
  expect([built.length, stored.length]).toEqual([manifestBytes / 2, manifestBytes / 2]);
  for (const delta of [-1, 1]) {
    const error = delta < 0 ? 'Truncated' : 'Oversized';
    await expect(decodeRidgeTile(await packed(bytes.subarray(0, 64), tileBytes + delta))).rejects.toThrow(error);
    await expect(readRidgeManifest(await packed(header, manifestBytes + delta))).rejects.toThrow(error);
  }
});
