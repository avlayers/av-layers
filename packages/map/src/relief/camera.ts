/** The camera of the 3D view: around the mountains, on launch, or behind a flight. */
import { bearing, metresPerUnit, type Pos } from '@av/pilot';
import { clamp, mix, RAD } from '@av/sky/math';
import { axes, type Axes, type Vec3 } from './gl.ts';
import type { ReliefScene, Subject } from './scene.ts';
import type { World } from './world.ts';

/** Looks at a point from `d` km away, turned by yaw and pitch. */
export interface Orbit {
  readonly yaw: number;
  readonly pitch: number;
  readonly d: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}
/** Looks around from launch. */
export interface Gaze {
  readonly yaw: number;
  readonly pitch: number;
  readonly zoom: number;
}
/** A flight to follow: its position, its direction in radians, and the distance of the camera behind it, km. */
export interface Chase {
  readonly at: Vec3;
  readonly heading: number;
  readonly distance: number;
}
export interface Pose {
  readonly axes: Axes;
  readonly eye: Vec3;
  /** Half the height of the picture at distance 1. */
  readonly tan: number;
  /** Distance to the subject, km. */
  readonly zoom: number;
  readonly isFromLaunch: boolean;
}
/** Thunderclouds closer to the camera than this are not drawn, km. They would hide the subject. */
export const nearestTower = ({ isFromLaunch, zoom }: Pick<Pose, 'isFromLaunch' | 'zoom'>): number =>
  isFromLaunch ? 3 : zoom * 1.12;
/** Half the height of the picture at distance 1, from outside and from launch. */
const LENS = 0.447;
const LAUNCH_LENS = 0.66;
const MIN_DISTANCE = 2.5;
const MAX_DISTANCE = 40;
/** Height of the camera above launch, and its least distance from the ground, from outside and behind a flight, m. */
const LAUNCH_EYE = 26;
const CLEARANCE = 160;
const CHASE_CLEARANCE = 90;
export const TURN = Math.PI * 2;

export const blend = (a: Vec3, b: Vec3, share: number): Vec3 => [
  mix(a[0], b[0], share),
  mix(a[1], b[1], share),
  mix(a[2], b[2], share)
];
export const between = (a: Orbit, b: Orbit, share: number): Orbit => ({
  yaw: mix(a.yaw, b.yaw, share),
  pitch: mix(a.pitch, b.pitch, share),
  d: mix(a.d, b.d, share),
  x: mix(a.x, b.x, share),
  y: mix(a.y, b.y, share),
  z: mix(a.z, b.z, share)
});
/** The yaw for a compass direction, the shorter way from the current one. */
export function yawTowards(degrees: number, now: number): number {
  const yaw = -degrees * RAD;
  return yaw + TURN * Math.round((now - yaw) / TURN);
}
/** The orbit around a subject, seen from the current one. */
export function orbitOf({ at, far, along, pitch, up = 0 }: Subject, world: World, now: Orbit): Orbit {
  const [x, y, z] = world.toPoint(...at, world.land(...at));
  return { yaw: along === null ? now.yaw : yawTowards(along, now.yaw), pitch, d: far, x, y: y + up, z };
}

/** A point `far` behind the subject, at least `room` metres above the ground. */
function eyeBehind(world: World, [x, y, z]: Vec3, { z: back }: Axes, far: number, room: number): Vec3 {
  const eye: Vec3 = [x + back[0] * far, y + back[1] * far, z + back[2] * far];
  const [east, south] = world.fromPoint(eye);
  const lowest = world.toPoint(east, south, world.land(east, south) + room)[1];
  return [eye[0], Math.max(eye[1], lowest), eye[2]];
}
export function poseOf(
  world: World,
  orbit: Orbit,
  gaze: Gaze,
  stand: ReliefScene['launchView'],
  rider: Chase | null
): Pose {
  if (rider) {
    const own = axes(-rider.heading, 0.3);
    const eye = eyeBehind(world, world.toPoint(...rider.at), own, rider.distance, CHASE_CLEARANCE);
    return { axes: own, eye, tan: LAUNCH_LENS * 0.8, zoom: 1.4, isFromLaunch: false };
  }
  if (stand) {
    const eye = world.toPoint(...stand.at, stand.z + LAUNCH_EYE);
    return { axes: axes(gaze.yaw, gaze.pitch), eye, tan: LAUNCH_LENS / gaze.zoom, zoom: 1.7, isFromLaunch: true };
  }
  const own = axes(orbit.yaw, orbit.pitch);
  const eye = eyeBehind(world, [orbit.x, orbit.y, orbit.z], own, orbit.d, CLEARANCE);
  return { axes: own, eye, tan: LENS, zoom: orbit.d, isFromLaunch: false };
}
/** Scale of the picture at the subject, px per km. `height` is that of the picture, px. */
export const scaleOf = ({ tan, zoom }: Pose, height: number): number => height / 2 / tan / zoom;
/** The camera with the view of the flat map: straight down on `at`, `k` px per unit. */
export function flatOrbit(world: World, at: Pos, k: number, height: number, now: Orbit): Orbit {
  const middle = world.toPoint(...at, 0);
  return {
    yaw: TURN * Math.round(now.yaw / TURN),
    pitch: 1.5,
    d: ((height / 2 / LENS) * metresPerUnit(at[1])) / (k * 1000),
    x: middle[0],
    y: now.y || 1,
    z: middle[2]
  };
}

/* ---- input ---- */
export const zoomed = (orbit: Orbit, by: number): Orbit => ({
  ...orbit,
  d: clamp(orbit.d / by, MIN_DISTANCE, MAX_DISTANCE)
});
export const turned = (orbit: Orbit, dx: number, dy: number): Orbit => ({
  ...orbit,
  yaw: orbit.yaw - dx * 0.006,
  pitch: clamp(orbit.pitch + dy * 0.005, 0.06, 1.45)
});
/** The orbit over another point of the fine ground, km, and at most this share of it away from its middle. */
const REACH = 0.8;
export function over(world: World, orbit: Orbit, east: number, south: number): Orbit {
  const rim = world.half * REACH;
  const [x, z] = [clamp(east, -rim, rim), clamp(south, -rim, rim)];
  const [across, down] = world.fromPoint([x, 0, z]);
  return { ...orbit, x, z, y: world.toPoint(across, down, world.land(across, down))[1] };
}
/** Moves over the ground; `height` is that of the picture, px. The height of the subject follows the ground slowly. */
export function panned(world: World, orbit: Orbit, dx: number, dy: number, height: number): Orbit {
  const kilometres = (orbit.d * LENS * 2) / height;
  const { x: right, z: back } = axes(orbit.yaw, 0);
  const moved = (i: 0 | 2, from: number) => from - (right[i] * dx + back[i] * dy * 1.4) * kilometres;
  const goal = over(world, orbit, moved(0, orbit.x), moved(2, orbit.z));
  return { ...goal, y: mix(orbit.y, goal.y, 0.2) };
}
export const gazeZoomed = (gaze: Gaze, by: number): Gaze => ({ ...gaze, zoom: clamp(gaze.zoom * by, 0.8, 4) });
export const gazeTurned = (gaze: Gaze, dx: number, dy: number): Gaze => ({
  ...gaze,
  yaw: gaze.yaw + (dx * 0.0042) / gaze.zoom,
  pitch: clamp(gaze.pitch - (dy * 0.0042) / gaze.zoom, -0.9, 1.1)
});

/** The course is measured over this distance ahead and behind, m. */
const AHEAD_M = 700;
const BEHIND_M = 250;
/** A place on a path: its position, its direction, radians, and its place in the list of points: 1.5 is halfway from the second to the third. */
interface PathPlace {
  readonly at: Vec3;
  readonly course: number;
  readonly point: number;
}
/** A path to fly along: the place after a share of its length. */
export function pathOf(points: readonly Vec3[]): (share: number) => PathPlace {
  const metres = [0];
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1]!, points[i]!];
    metres.push(metres[i - 1]! + Math.hypot(b[0] - a[0], b[1] - a[1]) * metresPerUnit(b[1]));
  }
  const all = metres.at(-1)!;
  const pointAt = (far: number): number => {
    let i = 1;
    while (i < metres.length - 1 && metres[i]! < far) i++;
    const [from, to] = [metres[i - 1]!, metres[i]!];
    return i - 1 + clamp((far - from) / (to - from || 1));
  };
  const placeOf = (point: number): Vec3 => {
    const i = Math.min(points.length - 2, Math.floor(point));
    return blend(points[i]!, points[i + 1]!, point - i);
  };
  return share => {
    const far = share * all;
    const point = pointAt(far);
    const [ax, ay] = placeOf(pointAt(Math.max(0, far - BEHIND_M)));
    const [bx, by] = placeOf(pointAt(Math.min(all, far + AHEAD_M)));
    return { at: placeOf(point), course: bearing([ax, ay], [bx, by]) * RAD, point };
  };
}
/** Turns part of the way towards a course, on the shorter side. */
export const steered = (head: number, course: number): number =>
  head + Math.atan2(Math.sin(course - head), Math.cos(course - head)) * 0.06;
