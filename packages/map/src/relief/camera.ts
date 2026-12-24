/** Where the eye is: around the mountains, on launch, or behind a rider. */
import { bearing, metresPerUnit, type Pos } from '@av/pilot';
import { clamp, mix } from '@av/sky/math';
import { axes, type Axes, type Vec3 } from './gl.ts';
import type { ReliefScene } from './scene.ts';
import type { World } from './world.ts';

/** Turned by yaw and pitch around a point, `d` kilometres away from it. */
export interface Orbit {
  readonly yaw: number;
  readonly pitch: number;
  readonly d: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}
/** Turning on launch. */
export interface Gaze {
  readonly yaw: number;
  readonly pitch: number;
  readonly zoom: number;
}
/** Somebody who is followed: where, looking which way (radians), and how many kilometres ahead of the camera. */
export interface Rider {
  readonly now: Vec3;
  readonly head: number;
  readonly back: number;
}
export interface Pose {
  readonly axes: Axes;
  readonly eye: Vec3;
  /** Half the height of the picture at distance one. */
  readonly tan: number;
  /** Kilometres to what the picture is about. */
  readonly zoom: number;
  readonly standing: boolean;
}
/** Half the height of the picture at distance one, outside and on launch. */
const LENS = 0.447;
const OPEN = 0.66;
const NEAREST = 2.5;
const FARTHEST = 40;
/** The eye stands this high over the launch, and keeps this far from the ground outside and behind a rider, m. */
const EYE = 26;
const ROOM = 160;
const ROOM_BEHIND = 90;
export const TURN = Math.PI * 2;
export const DEG = 180 / Math.PI;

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
/** The yaw that looks along a compass direction, on the shorter way from the one now. */
export function yawTowards(degrees: number, now: number): number {
  const yaw = -degrees / DEG;
  return yaw + TURN * Math.round((now - yaw) / TURN);
}

/** A point `far` behind the one looked at, never closer than `room` metres to the ground. */
function eyeBehind(world: World, [x, y, z]: Vec3, { z: back }: Axes, far: number, room: number): Vec3 {
  const eye: Vec3 = [x + back[0] * far, y + back[1] * far, z + back[2] * far];
  const [east, south] = world.back(eye);
  const lowest = world.at(east, south, world.land(east, south) + room)[1];
  return [eye[0], Math.max(eye[1], lowest), eye[2]];
}
export function poseOf(world: World, orbit: Orbit, gaze: Gaze, stand: ReliefScene['stand'], rider: Rider | null): Pose {
  if (rider) {
    const own = axes(-rider.head, 0.3);
    const eye = eyeBehind(world, world.at(...rider.now), own, rider.back, ROOM_BEHIND);
    return { axes: own, eye, tan: OPEN * 0.8, zoom: 1.4, standing: false };
  }
  if (stand) {
    const eye = world.at(...stand.at, stand.z + EYE);
    return { axes: axes(gaze.yaw, gaze.pitch), eye, tan: OPEN / gaze.zoom, zoom: 1.7, standing: true };
  }
  const own = axes(orbit.yaw, orbit.pitch);
  const eye = eyeBehind(world, [orbit.x, orbit.y, orbit.z], own, orbit.d, ROOM);
  return { axes: own, eye, tan: LENS, zoom: orbit.d, standing: false };
}
/** The orbit that shows what a flat map shows: straight down on `at`, with `k` pixels to a unit. */
export function flatOrbit(world: World, at: Pos, k: number, height: number, now: Orbit): Orbit {
  const middle = world.at(...at, 0);
  return {
    yaw: TURN * Math.round(now.yaw / TURN),
    pitch: 1.5,
    d: ((height / 2 / LENS) * metresPerUnit(at[1])) / (k * 1000),
    x: middle[0],
    y: now.y || 1,
    z: middle[2]
  };
}

/* ---- what fingers do to it ---- */
export const zoomed = (orbit: Orbit, by: number): Orbit => ({ ...orbit, d: clamp(orbit.d / by, NEAREST, FARTHEST) });
export const turned = (orbit: Orbit, dx: number, dy: number): Orbit => ({
  ...orbit,
  yaw: orbit.yaw - dx * 0.006,
  pitch: clamp(orbit.pitch + dy * 0.005, 0.06, 1.45)
});
/** Moves over the ground with the fingers, `height` pixels of picture, and settles towards its height there. */
export function panned(world: World, orbit: Orbit, dx: number, dy: number, height: number): Orbit {
  const kilometres = (orbit.d * LENS * 2) / height;
  const { x: right, z: back } = axes(orbit.yaw, 0);
  const rim = world.half * 0.8;
  const moved = (i: 0 | 2, from: number) => clamp(from - (right[i] * dx + back[i] * dy * 1.4) * kilometres, -rim, rim);
  const [x, z] = [moved(0, orbit.x), moved(2, orbit.z)];
  const [east, south] = world.back([x, 0, z]);
  return { ...orbit, x, z, y: mix(orbit.y, world.at(east, south, world.land(east, south))[1], 0.2) };
}
export const gazeZoomed = (gaze: Gaze, by: number): Gaze => ({ ...gaze, zoom: clamp(gaze.zoom * by, 0.8, 4) });
export const gazeTurned = (gaze: Gaze, dx: number, dy: number): Gaze => ({
  ...gaze,
  yaw: gaze.yaw + (dx * 0.0042) / gaze.zoom,
  pitch: clamp(gaze.pitch - (dy * 0.0042) / gaze.zoom, -0.9, 1.1)
});

/** Metres that count for the course: this far ahead and behind. */
const AHEAD_M = 700;
const BEHIND_M = 250;
/** A path to ride along: where somebody is after a share of it, and which way the path runs there, radians. */
export function pathOf(points: readonly Vec3[]): (share: number) => { readonly at: Vec3; readonly course: number } {
  const metres = [0];
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1]!, points[i]!];
    metres.push(metres[i - 1]! + Math.hypot(b[0] - a[0], b[1] - a[1]) * metresPerUnit(b[1]));
  }
  const all = metres.at(-1)!;
  const spot = (far: number): Vec3 => {
    let i = 1;
    while (i < metres.length - 1 && metres[i]! < far) i++;
    const [from, to] = [metres[i - 1]!, metres[i]!];
    return blend(points[i - 1]!, points[i]!, clamp((far - from) / (to - from || 1)));
  };
  return share => {
    const far = share * all;
    const [ax, ay] = spot(Math.max(0, far - BEHIND_M));
    const [bx, by] = spot(Math.min(all, far + AHEAD_M));
    return { at: spot(far), course: bearing([ax, ay], [bx, by]) / DEG };
  };
}
/** Turns a little of the way towards a course, on the shorter side. */
export const steered = (head: number, course: number): number =>
  head + Math.atan2(Math.sin(course - head), Math.cos(course - head)) * 0.06;
