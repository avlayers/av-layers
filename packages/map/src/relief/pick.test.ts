import { expect, it } from 'vitest';
import { xy, type Pos, type Relief } from '@av/pilot';
import { poseOf, type Orbit } from './camera.ts';
import { groundAt, isHidden } from './pick.ts';
import { World } from './world.ts';

const AT = xy(47.1, 11.3);
const SIZE = { w: 400, h: 600 };
/** Land at 1,000 m with a wall of 3,000 m, 60 to 64 units east of the middle. */
const land: Relief = { at: x => (x - AT[0] > 60 && x - AT[0] < 64 ? 3000 : 1000) };
const world = new World(AT, land, land);
const orbit: Orbit = { yaw: 0, pitch: 0.6, d: 8, x: 0, y: world.toPoint(...AT, 1000)[1], z: 0 };
const pose = poseOf(world, orbit, { yaw: 0, pitch: 0, zoom: 1 }, null);
const closeTo = (at: Pos): unknown => at.map(value => expect.closeTo(value, 1));

it('has the place the camera looks at in the middle of the picture', () => {
  expect(groundAt(world, pose, [200, 300], SIZE)).toEqual(closeTo(AT));
  const [x, y] = groundAt(world, pose, [260, 300], SIZE)!;
  expect([x > AT[0] + 5, Math.abs(y - AT[1]) < 3]).toEqual([true, true]);
  expect(groundAt(world, pose, [200, 200], SIZE)![1]).toBeLessThan(AT[1] - 10);
});
it('has that place in the middle of what columns at the sides leave free', () => {
  expect(groundAt(world, pose, [170, 300], { ...SIZE, behind: { left: 40, right: 100 } })).toEqual(closeTo(AT));
});
it('has no place in the sky and none beyond the known land', () => {
  const low = poseOf(world, { ...orbit, pitch: 0.1 }, { yaw: 0, pitch: 0, zoom: 1 }, null);
  expect(groundAt(world, low, [200, 10], SIZE)).toBeNull();
  const small: Relief = { at: (x, y) => (Math.hypot(x - AT[0], y - AT[1]) < 20 ? 1000 : null) };
  expect(groundAt(new World(AT, small, small), low, [200, 300], SIZE)).toBeNull();
});
it('hides what is behind a ridge', () => {
  const eye = world.toPoint(AT[0], AT[1], 1500);
  expect(isHidden(world, eye, world.toPoint(AT[0] + 40, AT[1], 1200))).toBe(false);
  expect(isHidden(world, eye, world.toPoint(AT[0] + 90, AT[1], 1200))).toBe(true);
  expect(isHidden(world, eye, world.toPoint(AT[0] + 90, AT[1], 5000))).toBe(false);
});
it('hides what is far behind a narrow ridge', () => {
  /* 300 m wide, 20 km away */
  const unit = world.units;
  const ridge: Relief = { at: x => (Math.abs((x - AT[0]) / unit - 20) < 0.15 ? 2500 : 1000) };
  const behind = new World(AT, ridge, ridge);
  const eye = behind.toPoint(AT[0], AT[1], 1500);
  expect(isHidden(behind, eye, behind.toPoint(AT[0] + 27 * unit, AT[1], 1500))).toBe(true);
  expect(isHidden(behind, eye, behind.toPoint(AT[0] + 19 * unit, AT[1], 1500))).toBe(false);
});
