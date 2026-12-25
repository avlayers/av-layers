import { expect, it } from 'vitest';
import { compass } from '@av/sky/math';
import { mapStyle } from '@av/tokens';
import { RecordedPath, recordingCanvas } from '../test/canvas.ts';
import { drawWind } from './winds.ts';

Object.assign(globalThis, { Path2D: RecordedPath });
const AT = [100, 200] as const;
/** The points of a mark, relative to its place, with north up. */
function drawn(kind: 'barb' | 'arrow', from: number, speed = 10, isSouth = false) {
  const { c, ink } = recordingCanvas();
  drawWind(c, ...AT, { speed, from }, mapStyle.light, { kind, isSouth });
  return ink.at(-1)!.points.map(([x, y]) => [x - AT[0], AT[1] - y] as const);
}
const farthest = (points: ReturnType<typeof drawn>) =>
  points.reduce((a, b) => (Math.hypot(...b) > Math.hypot(...a) ? b : a));

it.each([0, 45, 90, 180, 270, 300])('points a barb to where the wind comes from, %s°', from => {
  /* without feathers nothing is farther out than the end of the shaft */
  const { c, ink } = recordingCanvas();
  drawWind(c, ...AT, { speed: 10, from }, mapStyle.light, { kind: 'barb', isSouth: false });
  const [, end] = ink[0]!.points;
  expect(compass(end![0] - AT[0], AT[1] - end![1])).toBeCloseTo(from, 5);
});
it.each([0, 45, 90, 180, 270, 300])('points an arrow to where a wind from %s° blows', from => {
  const [tail, tip, left, again, right] = drawn('arrow', from);
  expect(compass(...tip!)).toBeCloseTo((from + 180) % 360, 5);
  expect(compass(...tail!)).toBeCloseTo(from, 5);
  expect(again).toEqual(tip);
  /* the head is at the tip */
  for (const side of [left!, right!]) expect(Math.hypot(side[0] - tip![0], side[1] - tip![1])).toBeLessThan(12);
});
it('puts the feathers on the other side south of the equator', () => {
  const [north, south] = [false, true].map(isSouth => farthest(drawn('barb', 0, 10, isSouth)));
  expect(north![0]).toBeGreaterThan(5);
  expect(south![0]).toBeCloseTo(-north![0], 5);
});
it('draws calm air as a ring', () => {
  expect(drawn('barb', 90, 0.5)).toEqual([[0, 0]]);
  expect(drawn('arrow', 90, 0.5)).toEqual([[0, 0]]);
});
