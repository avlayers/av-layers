// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import type { GlideMap } from '@av/pilot';
import { rgb } from '@av/tokens';
import { furnish, imagesOn } from '../../../test/pens.ts';
import { S } from '../../core/state.ts';
import { pictureOf, reachKey } from './picture.ts';

furnish({ w: 390, h: 844 });
const GROUND = 1000;
const N = 9;
/** A map on which every place is reached at the same height above the ground, m. */
function reachedAt(height: number): GlideMap {
  const flat = (z: number) => new Float32Array(N * N).fill(z);
  const ground = { n: N, cell: 100, z: flat(GROUND) };
  return { ground, reach: { ground, height: flat(GROUND + height) } } as unknown as GlideMap;
}
it.each([
  ['m', 400, 400],
  ['ft', 400, 1312],
  ['m', 1200, 1200],
  ['ft', 1200, 3937]
] as const)('in %s a height of %i m has the colour that the key has for %i', (unit, height, shown) => {
  S.units = { ...S.units, height: unit };
  const [{ width, data }] = imagesOn(pictureOf(reachedAt(height)).picture) as [ImageData];
  const middle = ((width * width - 1) / 2) * 4;
  const { color } = reachKey().findLast(({ from }) => from <= shown)!;
  expect([...data.slice(middle, middle + 3)]).toEqual([...rgb(color)]);
});
