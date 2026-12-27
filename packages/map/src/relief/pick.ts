/** The land along a line of sight: what is at a point of the picture, and what a ridge hides. */
import type { Pos } from '@av/pilot';
import type { Point } from '../gestures.ts';
import { asideOf, blend, type Pose, type PictureSize } from './camera.ts';
import type { Vec3 } from './gl.ts';
import type { World } from './world.ts';

/** Range of a line of sight, km, the growth of its steps, and how often the last step is halved. */
const SIGHT = { from: 0.15, to: 60, growth: 1.02, halvings: 8 };
/** A ridge must rise this far over the line to hide a point, m, and it is found if it is wider than this, km. */
const COVER_M = 45;
const COVER_STEP_KM = 0.15;

/** The ground at a point of the picture, px. Null for the sky and beyond the known land. */
export function groundAt(world: World, { axes, eye, tan }: Pose, [px, py]: Point, size: PictureSize): Pos | null {
  const { w, h } = size;
  const right = ((px / w) * 2 - 1 + asideOf(size)) * tan * (w / h);
  const up = (1 - (py / h) * 2) * tan;
  const way = ([0, 1, 2] as const).map(i => axes.x[i] * right + axes.y[i] * up - axes.z[i]);
  const length = Math.hypot(...way);
  const [dx, dy, dz] = way.map(value => value / length) as [number, number, number];
  const at = (far: number): Vec3 => world.fromPoint([eye[0] + dx * far, eye[1] + dy * far, eye[2] + dz * far]);
  /** Height over the ground, null where it is not known. */
  const heightAt = (far: number): number | null => {
    const [x, y, z] = at(far);
    const ground = world.ground(x, y);
    return ground === null ? null : z - ground;
  };
  for (let far = SIGHT.from, last = 0; far < SIGHT.to; last = far, far *= SIGHT.growth) {
    const height = heightAt(far);
    if (height === null && far > 1) return null;
    if (height === null || height >= 0) continue;
    let [above, below] = [last, far];
    for (let i = 0; i < SIGHT.halvings; i++) {
      const half = (above + below) / 2;
      if ((heightAt(half) ?? 0) < 0) below = half;
      else above = half;
    }
    const [x, y] = at(below);
    return [x, y];
  }
  return null;
}
/** Whether a ridge covers a point. */
export function isHidden(world: World, eye: Vec3, point: Vec3): boolean {
  const steps = Math.ceil(Math.hypot(point[0] - eye[0], point[2] - eye[2]) / COVER_STEP_KM);
  for (let i = 1; i < steps; i++) {
    const [x, y, z] = world.fromPoint(blend(eye, point, i / steps));
    const ground = world.ground(x, y);
    if (ground !== null && ground > z + COVER_M) return true;
  }
  return false;
}
