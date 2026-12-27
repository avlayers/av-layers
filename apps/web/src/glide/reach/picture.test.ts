// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import type { GlideMap } from '@av/pilot';
import { rgb, scales } from '@av/tokens';
import { furnish, imagesOn } from '../../../test/pens.ts';
import { S } from '../../core/state.ts';
import { linesOf, pictureOf } from './picture.ts';

furnish({ w: 390, h: 844 });
const GROUND = 1000;
const N = 17;
/** `heightAt`: m above the ground, by column; NaN where the glide does not get to. */
function reachedAt(heightAt: (column: number) => number, cell = 100): GlideMap {
  const cells = (valueAt: (column: number) => number) =>
    Float32Array.from({ length: N * N }, (_, i) => GROUND + valueAt(i % N));
  const ground = { n: N, cell, z: cells(() => 0) };
  return { ground, reach: { ground, height: cells(heightAt) } } as unknown as GlideMap;
}
it.each([
  ['m', 400, scales.reachMetres.colors[2]],
  ['ft', 400, scales.reachFeet.colors[2]],
  ['m', 1200, scales.reachMetres.colors[4]],
  ['ft', 1200, scales.reachFeet.colors[4]]
] as const)('in %s a height of %i m is %s', (unit, height, color) => {
  S.units = { ...S.units, height: unit };
  const [{ width, data }] = imagesOn(
    pictureOf(
      reachedAt(() => height),
      false
    )
  ) as [ImageData];
  const middle = ((width * width - 1) / 2) * 4;
  expect([...data.slice(middle, middle + 3)]).toEqual([...rgb(color)]);
});
it('throws a shadow on the land beside it, and leaves the colours farther away as they are', () => {
  const [{ width, data }] = imagesOn(
    pictureOf(
      reachedAt(column => (column < 6 ? 400 : NaN), 1000),
      true
    )
  ) as [ImageData];
  const opacityAt = (column: number): number =>
    data[(Math.floor(width / 2) * width + Math.round((column * width) / N)) * 4 + 3]!;
  const [inside, near, next, far] = [3, 6.5, 7.5, 12].map(opacityAt);
  expect([inside, far, near! > next!, next! > 0]).toEqual([0, 0, true, true]);
});
it('has a line where the height crosses a step of the scale', () => {
  S.units = { ...S.units, height: 'm' };
  const { heights } = linesOf(reachedAt(column => column * 60 + 20));
  const crossed = heights.map(({ height, pieces }) => [height, pieces[0]?.[0][0].toFixed(2)]);
  expect(crossed).toEqual([
    [100, undefined],
    [300, '4.67'],
    [600, '9.67'],
    [1000, undefined]
  ]);
});
