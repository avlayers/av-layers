import { expect, it } from 'vitest';
import { compass } from '@av/sky/math';
import { mapStyle } from '@av/tokens';
import { RecordedPath, recordingCanvas } from '../test/canvas.ts';
import { drawBarb } from './winds.ts';

Object.assign(globalThis, { Path2D: RecordedPath });
const AT = [100, 200] as const;
/** The points of a barb, relative to its place, with north up. */
function barb(from: number, speed = 10, isSouth = false) {
  const { c, ink } = recordingCanvas();
  drawBarb(c, AT, { speed, from }, { stroke: mapStyle.light.barb, half: 2.5, isSouth });
  return ink[0]!.points.map(([x, y]) => [x - AT[0], AT[1] - y] as const);
}

it.each([0, 45, 90, 180, 270, 300])('points to where the wind comes from, %s°', from => {
  const [, end] = barb(from);
  expect(compass(...end!)).toBeCloseTo(from, 5);
});
it('has its feathers on the other side south of the equator', () => {
  const [north, south] = [false, true].map(isSouth => barb(0, 10, isSouth).at(-1)!);
  expect(north![0]).toBeGreaterThan(5);
  expect(south![0]).toBeCloseTo(-north![0], 5);
});
it('is a ring in calm air', () => {
  expect(barb(90, 0.5)).toEqual([[0, 0]]);
});
