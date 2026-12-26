/** The camera of the 3D view: around a point on the land or a wing, or on launch. */
import { metresPerUnit, type Pos } from '@av/pilot';
import { clamp, mix, RAD } from '@av/sky/math';
import { NO_SIDES, type Sides } from '../camera.ts';
import { axes, dot, type Axes, type Vec3 } from './gl.ts';
import type { Chase, ReliefScene, Subject } from './scene.ts';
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
const MAX_DISTANCE = 60;
/** Height of the camera above launch, and its least distance from the ground from outside, m. */
const LAUNCH_EYE = 26;
const CLEARANCE = 160;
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
/** Of the picture, px. */
export interface PictureSize {
  readonly w: number;
  readonly h: number;
  /** Pixels behind columns at the sides. The camera looks at the middle of the rest. */
  readonly behind?: Sides;
}
/** How far that middle is to the left of the one of the picture, in halves of its width. */
export const asideOf = ({ w, behind = NO_SIDES }: PictureSize): number => (behind.right - behind.left) / w;
/** Share of the picture that is free of buttons. */
const FREE = 0.7;
/** The distance from which a place is in the free part of the picture around `middle`, km. */
function distanceFor(place: Vec3, middle: Vec3, { x, y, z }: Axes, { w, h, behind = NO_SIDES }: PictureSize): number {
  const way: Vec3 = [place[0] - middle[0], place[1] - middle[1], place[2] - middle[2]];
  const free = w - behind.left - behind.right;
  const aside = Math.max((Math.abs(dot(way, x)) * h) / free, Math.abs(dot(way, y)));
  return dot(way, z) + aside / (LENS * FREE);
}
/** The orbit around a subject, seen from the current one. */
export function orbitOf(subject: Subject, world: World, now: Orbit, size: PictureSize): Orbit {
  const { at, far, along, pitch, up = 0, places = [] } = subject;
  const onLand = (place: Pos): Vec3 => world.toPoint(...place, world.land(...place));
  const [x, ground, z] = onLand(at);
  const y = ground + up;
  const yaw = along === null ? now.yaw : yawTowards(along, now.yaw);
  const own = axes(yaw, pitch);
  const from = places.map(place => distanceFor(onLand(place), [x, y, z], own, size));
  return { yaw, pitch, d: Math.min(MAX_DISTANCE, Math.max(far, ...from)), x, y, z };
}
/** Pitch of the camera behind a wing, radians. */
const CHASE_PITCH = 0.3;
/** The camera comes this much closer to a wing in every second, as an exponent. */
const CLOSING = 3.5;
/** A step of `dt` seconds towards the place behind a wing, which looks the way it flies. */
export function chased({ at, course, back }: Chase, world: World, now: Orbit, dt: number): Orbit {
  const [x, y, z] = world.toPoint(...at);
  const goal = { yaw: yawTowards(course, now.yaw), pitch: CHASE_PITCH, d: back, x, y, z };
  return between(now, goal, 1 - Math.exp(-CLOSING * dt));
}

/** The camera of an orbit, clear of the ground. */
function eyeBehind(world: World, { x, y, z, d }: Orbit, { z: back }: Axes): Vec3 {
  const eye: Vec3 = [x + back[0] * d, y + back[1] * d, z + back[2] * d];
  const [east, south] = world.fromPoint(eye);
  const lowest = world.toPoint(east, south, world.land(east, south) + CLEARANCE)[1];
  return [eye[0], Math.max(eye[1], lowest), eye[2]];
}
export function poseOf(world: World, orbit: Orbit, gaze: Gaze, stand: ReliefScene['launchView']): Pose {
  if (stand) {
    const eye = world.toPoint(...stand.at, stand.z + LAUNCH_EYE);
    return { axes: axes(gaze.yaw, gaze.pitch), eye, tan: LAUNCH_LENS / gaze.zoom, zoom: 1.7, isFromLaunch: true };
  }
  const own = axes(orbit.yaw, orbit.pitch);
  const eye = eyeBehind(world, orbit, own);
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
