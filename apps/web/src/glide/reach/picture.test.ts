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
/** A map on which every place is reached. `heightAt`: m above the ground, by column. */
function reachedAt(heightAt: (column: number) => number): GlideMap {
  const cells = (valueAt: (column: number) => number) =>
    Float32Array.from({ length: N * N }, (_, i) => GROUND + valueAt(i % N));
  const ground = { n: N, cell: 100, z: cells(() => 0) };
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
