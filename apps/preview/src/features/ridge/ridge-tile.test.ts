import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { decodeRidgeTile } from './ridge-tile';

const dir = new URL('../../../../batch/src/ridge/', import.meta.url);
const golden = JSON.parse(readFileSync(new URL('golden.json', dir), 'utf8')) as { x: number; y: number; samples: Record<string, [number, number, number, number]> };

it('decodes the golden tile to the builder\'s samples, each at its plane\'s own resolution', async () => {
  const tile = await decodeRidgeTile(new Uint8Array(readFileSync(new URL('golden.ridge', dir))));
  const planes = [Float32Array.from(tile.east, c => c * tile.step), Float32Array.from(tile.north, c => c * tile.step), tile.relief, tile.rix], sides = [512, 512, 128, 32];
  expect([tile.x, tile.y]).toEqual([golden.x, golden.y]);
  for (const [plane, row, col, value] of Object.values(golden.samples)) expect(planes[plane]![row * sides[plane]! + col]).toBeCloseTo(value, 3);
});

it('refuses another file', async () => {
  await expect(decodeRidgeTile(new Uint8Array(64))).rejects.toThrow('Not a ridge tile');
});
