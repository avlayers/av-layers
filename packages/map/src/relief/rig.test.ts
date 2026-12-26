// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { xy, type Pos } from '@av/pilot';
import type { Vec3 } from './gl.ts';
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
const LAUNCH = { at: AT, z: 1800 };

function openRig({ isStill = false } = {}) {
  const world = worldAt(AT);
  const fades: number[] = [];
  const rig: Rig = new Rig({
    flat: () => ({ x: AT[0], y: AT[1], k: 1.5 }),
    size: () => ({ h: 600 }),
    isStill: () => isStill,
    isOnPage: () => true,
    draw: () => void rig.poseIn(world, null),
    fade: opacity => fades.push(opacity)
  });
  const pose = () => rig.poseIn(world, null);
  /** 1 looks straight down, 0 to the horizon. */
  const down = (): number => pose().axes.z[1];
  return { rig, world, fades, pose, down };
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
it('turns the camera outside, and the view on launch', () => {
  const { rig, world, pose } = openRig();
  rig.goTo(SUBJECT, world, null);
  const { eye } = pose();
  rig.turn(100, 0);
  const moved = pose().eye;
  expect(Math.hypot(...moved.map((value, i) => value - eye[i]!))).toBeGreaterThan(3);
  const stand = rig.poseIn(world, LAUNCH).eye;
  const outside = rig.yaw;
  rig.turn(100, 0);
  rig.pan(world, 50, 50);
  expect(rig.poseIn(world, LAUNCH).eye).toEqual(stand);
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
  expect(pose().zoom).toBe(40);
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
  rig.poseIn(world, null);
  rig.north();
  vi.advanceTimersByTime(400);
  expect(Math.cos(rig.yaw)).toBeCloseTo(1, 9);
  /* from launch the pilot turns, the camera outside stays */
  const outside = rig.poseIn(world, null).axes;
  rig.poseIn(world, LAUNCH);
  rig.turn(300, 0);
  expect(Math.cos(rig.yaw)).toBeLessThan(0.99);
  rig.north();
  vi.advanceTimersByTime(400);
  expect(Math.cos(rig.yaw)).toBeCloseTo(1, 9);
  expect(rig.poseIn(world, null).axes).toEqual(outside);
});

const PATH = Array.from({ length: 20 }, (_, i): Vec3 => [AT[0] + i * 6, AT[1], 2200 - i * 20]);
it('follows a flight, and calls back once at its end', () => {
  const { rig, world } = openRig();
  const step = vi.fn();
  const done = vi.fn();
  rig.follow(PATH, 1000, 1.7, step, done);
  vi.advanceTimersByTime(500);
  /* to the east */
  expect(rig.yaw).toBeCloseTo(-Math.PI / 2, 2);
  expect(rig.flightPosition![0]).toBeGreaterThan(PATH[7]![0]);
  /* the place in the list of 20 points */
  expect(step.mock.lastCall![0]).toBeCloseTo(9.5, 0);
  vi.advanceTimersByTime(600);
  expect([rig.flightPosition, done.mock.calls.length]).toEqual([null, 1]);
  rig.stop();
  expect(done).toHaveBeenCalledOnce();
  expect(rig.poseIn(world, null).isFromLaunch).toBe(false);
});
it('calls back when a flight is stopped or replaced', () => {
  const { rig } = openRig();
  const [first, second] = [vi.fn(), vi.fn()];
  rig.follow(PATH, 1000, 1.7, () => {}, first);
  vi.advanceTimersByTime(100);
  rig.follow(PATH, 1000, 1.7, () => {}, second);
  expect([first.mock.calls.length, second.mock.calls.length]).toEqual([1, 0]);
  rig.stop();
  vi.advanceTimersByTime(2000);
  expect([first.mock.calls.length, second.mock.calls.length]).toEqual([1, 1]);
});
it('jumps with reduced motion', () => {
  const { rig, world, pose, fades } = openRig({ isStill: true });
  rig.goTo(SUBJECT, world, world);
  expect(pose().zoom).toBe(SUBJECT.far);
  rig.north();
  expect(Math.cos(rig.yaw)).toBeCloseTo(1, 9);
  const done = vi.fn();
  rig.follow(PATH, 1000, 1.7, () => {}, done);
  expect([rig.flightPosition, done.mock.calls.length, fades.at(-1)]).toEqual([null, 1, 1]);
});
