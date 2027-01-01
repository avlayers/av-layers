// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import type { GlideMap } from '@av/pilot';
import { S } from '@av/state';
import { ARRIVAL_TOP_M, arrivalRamp } from '@av/tokens/arrival';
import { furnish, imagesOn } from '../../../test/pens.ts';
import { linesOf, pictureOf } from './picture.ts';

furnish({ w: 390, h: 844 });
const RAMP = arrivalRamp();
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
  ['m', 0],
  ['ft', 0],
  ['m', 400],
  ['m', 1200],
  ['ft', 1200],
  ['m', 3000]
] as const)('in %s a height of %i m has the colour and opacity of the arrival ramp', (unit, height) => {
  S.units = { ...S.units, height: unit };
  const [{ width, data }] = imagesOn(pictureOf(reachedAt(() => height))) as [ImageData];
  const middle = ((width * width - 1) / 2) * 4;
  const at = Math.min(height, ARRIVAL_TOP_M) * 4;
  expect([...data.slice(middle, middle + 4)]).toEqual([...RAMP.slice(at, at + 4)]);
});
it('is red where the glide arrives at the ground and blue high above it', () => {
  const [low, high] = [0, 1000].map(m => RAMP.slice(m * 4, m * 4 + 3)) as [Uint8Array, Uint8Array];
  expect([low[0]! > 150 && low[2]! < 80, high[2]! > 150 && high[0]! < 80]).toEqual([true, true]);
});
it('throws a shadow on the land beside it, and leaves the land farther away as it is', () => {
  const [{ width, data }] = imagesOn(pictureOf(reachedAt(column => (column < 6 ? 400 : NaN), 1000))) as [ImageData];
  const opacityAt = (column: number): number =>
    data[(Math.floor(width / 2) * width + Math.round((column * width) / N)) * 4 + 3]!;
  const [inside, near, next, far] = [3, 6.5, 7.5, 12].map(opacityAt);
  expect([inside, far, near! > next!, next! > 0]).toEqual([RAMP[400 * 4 + 3], 0, true, true]);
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
