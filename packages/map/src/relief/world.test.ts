import { expect, it } from 'vitest';
import { xy, type Relief } from '@av/pilot';
import { FIELD_N, World } from './world.ts';

const AT = xy(47.1, 11.3);
const land: Relief = { at: () => 1000 };
const world = new World(AT, land, land);

it('has places for positions and heights, and the way back', () => {
  const place = [AT[0] + 40, AT[1] - 25, 2200] as const;
  expect(world.fromPoint(world.toPoint(...place))).toEqual(place.map(value => expect.closeTo(value, 6)));
});
it('has no line on any slope where a height is missing', () => {
  const bytes = world.field(x => [x < AT[0] ? 2000 : null, 0, 4000]);
  const [west, east] = [0, (FIELD_N - 1) * 3];
  expect(bytes.length).toBe(FIELD_N * FIELD_N * 3);
  expect([bytes[west], bytes[east], bytes[east + 1]]).toEqual([Math.floor((2000 / 8500) * 255), 255, 0]);
});
it('knows the ground of the fine square, or else of the wide one', () => {
  const near: Relief = { at: x => (Math.abs(x - AT[0]) < 180 ? 1000 : null) };
  const far: Relief = { at: x => (Math.abs(x - AT[0]) < 500 ? 800 : null) };
  const both = new World(AT, near, far);
  expect([0, 300, 600].map(east => both.ground(AT[0] + east, AT[1]))).toEqual([1000, 800, null]);
  expect([both.inside(AT[0] + 100, AT[1]), both.inside(AT[0] + 200, AT[1])]).toEqual([true, false]);
});
