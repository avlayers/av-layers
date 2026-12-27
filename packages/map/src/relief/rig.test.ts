// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { xy, type Pos } from '@av/pilot';
import { asideOf, type PictureSize } from './camera.ts';
import { multiply, perspective, project, viewMatrix, type Vec3 } from './gl.ts';
import { Rig } from './rig.ts';
import type { Subject } from './scene.ts';
import { World } from './world.ts';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame'] });
});
afterEach(() => {
  vi.useRealTimers();
});
const AT = xy(47.1, 11.3);
const flat = { at: () => 1000 };
const worldAt = (at: Pos): World => new World(at, flat, flat);
const SUBJECT: Subject = { id: 'elfer', at: AT, far: 9, along: 90, pitch: 0.4 };
const OUTSIDE = { launchView: null, chase: null };
const LAUNCH = { launchView: { at: AT, z: 1800 }, chase: null };
/** A frame, s. */
const DT = 1 / 60;
const SIZE = { w: 400, h: 600 };

function openRig({ isStill = false, size = SIZE as PictureSize } = {}) {
  const world = worldAt(AT);
  const fades: number[] = [];
  /** For every frame, whether the camera flies. */
  const flights: boolean[] = [];
  const rig: Rig = new Rig({
    flat: () => ({ x: AT[0], y: AT[1], k: 1.5 }),
    size: () => size,
    isStill: () => isStill,
    isOnPage: () => true,
    draw() {
      flights.push(rig.isFlying);
      rig.poseIn(world, OUTSIDE, DT);
    },
    fade: opacity => fades.push(opacity)
  });
  const pose = () => rig.poseIn(world, OUTSIDE, DT);
  /** 1 looks straight down, 0 to the horizon. */
  const down = (): number => pose().axes.z[1];
  return { rig, world, fades, flights, pose, down };
}

it('starts as the flat map and ends at the subject', () => {
  const { rig, world, fades, pose, down } = openRig();
  rig.rise(SUBJECT, world);
  vi.advanceTimersByTime(17);
  expect(down()).toBeGreaterThan(0.99);
  expect(fades.at(-1)).toBeLessThan(0.2);
  vi.advanceTimersByTime(800);
  expect(pose().zoom).toBeCloseTo(SUBJECT.far, 9);
  expect(down()).toBeCloseTo(Math.sin(SUBJECT.pitch), 6);
  expect(rig.yaw).toBeCloseTo(-Math.PI / 2, 9);
  expect(fades.at(-1)).toBe(1);
});
it('ends as the flat map on the same place, and keeps yaw and pitch', () => {
  const { rig, world, fades, down } = openRig();
  rig.goTo(SUBJECT, world, null);
  const [yaw, pitch] = [rig.yaw, down()];
  const done = vi.fn(() => {
    expect(fades.at(-1)).toBe(0);
  });
  rig.sink(world, done);
  vi.advanceTimersByTime(690);
  expect([down() > 0.99, done.mock.calls.length]).toEqual([true, 0]);
  vi.advanceTimersByTime(40);
  expect(done).toHaveBeenCalledOnce();
  expect([rig.yaw, down()]).toEqual([yaw, pitch]);
  expect(rig.middleIn(world)).toEqual(AT.map(value => expect.closeTo(value, 6)));
});
it('continues from the current place when the subject changes', () => {
  const { rig, world } = openRig();
  rig.goTo(SUBJECT, world, null);
  const next: Pos = [AT[0] + 40, AT[1] - 25];
  const world2 = worldAt(next);
  rig.goTo({ ...SUBJECT, id: 'kreuz', at: next }, world2, world);
  expect(rig.middleIn(world2)).toEqual(AT.map(value => expect.closeTo(value, 6)));
  vi.advanceTimersByTime(700);
  expect(rig.middleIn(world2)).toEqual(next.map(value => expect.closeTo(value, 6)));
});
it('comes back to a subject as it was left, until the next time in 3D', () => {
  const { rig, world, pose } = openRig({ isStill: true });
  const turnAt = (): readonly number[] => [rig.yaw, pose().zoom];
  rig.goTo(SUBJECT, world, null);
  const first = turnAt();
  rig.turn(80, 0);
  rig.zoom(1.3);
  rig.pan(world, 40, 20);
  const [left, middle] = [turnAt(), rig.middleIn(world)];
  const next: Pos = [AT[0] + 40, AT[1] - 25];
  const world2 = worldAt(next);
  rig.goTo({ ...SUBJECT, id: 'glide', at: next, along: 10 }, world2, world);
  expect(turnAt()).not.toEqual(left);
  const again = worldAt(AT);
  rig.goTo(SUBJECT, again, world2);
  expect(turnAt()).toEqual(left);
  expect(rig.middleIn(again)).toEqual(middle.map(value => expect.closeTo(value, 6)));
  rig.rise(SUBJECT, world);
  expect(turnAt()).toEqual(first.map(value => expect.closeTo(value, 6)));
});
it('comes back to where it was going when a flight was cut short', () => {
  const { rig, world, pose } = openRig();
  const glide = { ...SUBJECT, id: 'glide', far: 14, along: 10 };
  const fly = (subject: Subject, ms: number): number => {
    rig.goTo(subject, world, world);
    vi.advanceTimersByTime(ms);
    return pose().zoom;
  };
  rig.goTo(SUBJECT, world, null);
  expect([fly(glide, 100) < 13, fly(SUBJECT, 100) > SUBJECT.far]).toEqual([true, true]);
  expect(fly(glide, 2000)).toBeCloseTo(14, 9);
  expect(fly(SUBJECT, 2000)).toBeCloseTo(SUBJECT.far, 9);
});
it('has ended a flight before its last frame', () => {
  const { rig, world, flights } = openRig();
  rig.goTo(SUBJECT, world, null);
  rig.goTo({ ...SUBJECT, id: 'glide', far: 14 }, world, world);
  vi.advanceTimersByTime(2000);
  expect([flights[0], flights.at(-1)]).toEqual([true, false]);
});
it('turns the camera outside, and the view on launch', () => {
  const { rig, world, pose } = openRig();
  rig.goTo(SUBJECT, world, null);
  const { eye } = pose();
  rig.turn(100, 0);
  const moved = pose().eye;
  expect(Math.hypot(...moved.map((value, i) => value - eye[i]!))).toBeGreaterThan(3);
  const stand = rig.poseIn(world, LAUNCH, DT).eye;
  const outside = rig.yaw;
  rig.turn(100, 0);
  rig.pan(world, 50, 50);
  expect(rig.poseIn(world, LAUNCH, DT).eye).toEqual(stand);
  expect(rig.yaw).not.toBe(outside);
  /* the camera outside has not moved */
  expect(pose().eye).toEqual(moved);
});
it('stays above the fine ground and in its range of distances', () => {
  const { rig, world, pose } = openRig();
  rig.goTo(SUBJECT, world, null);
  for (let i = 0; i < 60; i++) rig.pan(world, 400, 0);
  const [x] = rig.middleIn(world);
  expect(world.inside(x, AT[1])).toBe(true);
  for (let i = 0; i < 40; i++) rig.zoom(1.5);
  expect(pose().zoom).toBe(2.5);
  for (let i = 0; i < 40; i++) rig.zoom(1 / 1.5);
  expect(pose().zoom).toBe(60);
});
it('goes closer to a place, and not beyond the fine ground', () => {
  const { rig, world, pose } = openRig();
  rig.goTo(SUBJECT, world, null);
  const near: Pos = [AT[0] + 30, AT[1] - 20];
  rig.closer(world, near);
  vi.advanceTimersByTime(700);
  expect(pose().zoom).toBeLessThan(SUBJECT.far);
  expect(rig.middleIn(world)).toEqual(near.map(value => expect.closeTo(value, 6)));
  rig.closer(world, [AT[0] + 400, AT[1]]);
  vi.advanceTimersByTime(700);
  const [x, y] = rig.middleIn(world);
  expect([world.inside(x, y), x > AT[0] + 100]).toEqual([true, true]);
  /* the next movement starts there */
  rig.pan(world, 0, 0);
  expect(rig.middleIn(world)).toEqual([x, y].map(value => expect.closeTo(value, 6)));
});
it('does not go away from a place that two fingers have brought close', () => {
  const { rig, world, pose } = openRig();
  rig.goTo(SUBJECT, world, null);
  rig.zoom(100);
  const { zoom } = pose();
  rig.closer(world, AT);
  vi.advanceTimersByTime(700);
  expect(pose().zoom).toBe(zoom);
});
it('turns north up on the shorter side', () => {
  const { rig, world } = openRig();
  rig.goTo({ ...SUBJECT, along: 200 }, world, null);
  rig.poseIn(world, OUTSIDE, DT);
  rig.north();
  vi.advanceTimersByTime(400);
  expect(Math.cos(rig.yaw)).toBeCloseTo(1, 9);
  /* from launch the pilot turns, the camera outside stays */
  const outside = rig.poseIn(world, OUTSIDE, DT).axes;
  rig.poseIn(world, LAUNCH, DT);
  rig.turn(300, 0);
  expect(Math.cos(rig.yaw)).toBeLessThan(0.99);
  rig.north();
  vi.advanceTimersByTime(400);
  expect(Math.cos(rig.yaw)).toBeCloseTo(1, 9);
  expect(rig.poseIn(world, OUTSIDE, DT).axes).toEqual(outside);
});

it('flies to a wing and behind it, and stays there at the end of the flight', () => {
  const { rig, world, pose } = openRig();
  rig.goTo(SUBJECT, world, null);
  /* to the west, 1 m in every frame */
  const wingAt = (frame: number): Vec3 => [AT[0] - (frame / 1000) * world.units, AT[1], 2200];
  const fly = (frame: number) =>
    rig.poseIn(world, { launchView: null, chase: { at: wingAt(frame), course: 270, back: 1.7 } }, DT);
  const steps = Array.from({ length: 240 }, (_, frame) => fly(frame).zoom);
  /* closer in every frame, without a jump */
  expect(steps.every((zoom, i) => i === 0 || (zoom < steps[i - 1]! && zoom > steps[i - 1]! * 0.9))).toBe(true);
  expect(steps.at(-1)).toBeCloseTo(1.7, 1);
  expect(Math.sin(rig.yaw)).toBeCloseTo(1, 2);
  /* a few metres behind the wing */
  expect(rig.middleIn(world)[0]).toBeCloseTo(wingAt(239)[0], 0);
  const { eye, zoom } = pose();
  expect([pose().eye, pose().zoom]).toEqual([eye, zoom]);
});
it('ends a movement before it flies to a wing', () => {
  const { rig, world } = openRig();
  rig.rise(SUBJECT, world);
  vi.advanceTimersByTime(100);
  const chase = { at: [AT[0], AT[1], 2200] as Vec3, course: 0, back: 1.7 };
  const before = rig.poseIn(world, OUTSIDE, DT).zoom;
  expect(rig.poseIn(world, { launchView: null, chase }, DT).zoom).toBe(before);
  vi.advanceTimersByTime(800);
  expect(rig.poseIn(world, { launchView: null, chase }, DT).zoom).toBeLessThan(SUBJECT.far);
});
it('jumps with reduced motion', () => {
  const { rig, world, pose } = openRig({ isStill: true });
  rig.goTo(SUBJECT, world, world);
  expect(pose().zoom).toBe(SUBJECT.far);
  rig.north();
  expect(Math.cos(rig.yaw)).toBeCloseTo(1, 9);
});
it.each<[string, PictureSize]>([
  ['in the picture', SIZE],
  ['between two columns', { w: 700, h: 600, behind: { left: 100, right: 200 } }]
])('has every place of a subject %s, from any side', (_where, size) => {
  const { rig, world } = openRig({ size });
  const aside = asideOf(size);
  const free = size.w - (size.behind ? size.behind.left + size.behind.right : 0);
  const [x, y] = AT;
  const places: readonly Pos[] = [
    [x - 120, y + 20],
    [x + 90, y - 60],
    [x + 30, y + 110]
  ];
  for (const along of [0, 70, 200]) {
    rig.goTo({ ...SUBJECT, id: `round ${along}`, along, pitch: 0.55, places }, world, null);
    const { axes, eye, tan, zoom } = rig.poseIn(world, OUTSIDE, DT);
    const seen = multiply(perspective(tan, size.w / size.h, 0.1, 200, aside), viewMatrix(axes, eye));
    for (const place of places) {
      const [right, up] = project(seen, world.toPoint(...place, 1000))!;
      const fromMiddle = (Math.abs(right + aside) * size.w) / free;
      expect(Math.max(fromMiddle, Math.abs(up)), `${along}: ${place.join()}`).toBeLessThan(0.75);
    }
    expect(zoom).toBeGreaterThan(SUBJECT.far);
  }
});
