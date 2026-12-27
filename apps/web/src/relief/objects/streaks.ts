/** Wind as moving streaks, at the height selected on the map. */
import { SURFACE_M } from '@av/feed';
import { FINE, line, type Corners, type FrameContext, type World } from '@av/map/relief';
import type { Pos } from '@av/pilot';
import { KMH } from '@av/sky/math';
import { objects3d } from '@av/tokens';
import { S } from '../../core/state.ts';
import { windNow } from '../../map/fields.ts';
import { mapMoment } from '../../map/tools.ts';
import { fieldOver } from '../weather/index.ts';
import { inked } from './shared.ts';

const STREAK = inked(objects3d.streak);
const COUNT = 260;
/** Lifetime of a streak, s. */
const MAX_AGE_S = 2.6;
/** Length of a streak without wind, and for each km/h, km. */
const LONG = { min: 0.35, perKmh: 0.034 };
/** Speed of a streak in shares of the square per second, for each km/h. */
const RUN = 0.0021;
/** Least step of time, so streaks also age in a still picture, s. */
const TICK = 0.0001;

/** A streak: its start in shares of the square, and its age, s. */
interface Streak {
  x: number;
  y: number;
  age: number;
}
const newStreak = (age: number): Streak => ({ x: Math.random(), y: Math.random(), age });
const all: Streak[] = Array.from({ length: COUNT }, () => newStreak(Math.random() * MAX_AGE_S));
const isGone = ({ x, y, age }: Streak): boolean => age > MAX_AGE_S || x < 0 || y < 0 || x > 1 || y > 1;
/** Opacity at an age: it fades in and out. */
const strength = (age: number): number => Math.min(1, age * 1.4, (MAX_AGE_S - age) * 2);

/** Height of the wind of the map over a place, m above the sea; null where the ground is not known. */
function heightOver(world: World): (at: Pos) => number | null {
  const { height } = S.map;
  const tops = height.kind === 'top' ? fieldOver(world, 'top', mapMoment()) : null;
  return at => {
    if (height.kind === 'sea') return height.metres;
    const ground = world.ground(...at);
    if (ground === null) return null;
    return tops?.at(...at) ?? ground + (height.kind === 'ground' ? height.metres : SURFACE_M);
  };
}
/** The streaks `dt` seconds later. */
export function streaks(context: FrameContext, dt: number): Corners {
  const out: Corners = [];
  const windAt = S.map.wind ? windNow() : null;
  if (!windAt) return out;
  const { world } = context;
  const [west, north] = world.box(FINE);
  const heightAt = heightOver(world);
  const { height } = S.map;
  const above = height.kind === 'ground' ? height.metres : null;
  for (const streak of all) {
    streak.age += dt || TICK;
    if (isGone(streak)) Object.assign(streak, newStreak(0));
    const at: Pos = [west + streak.x * FINE, north + streak.y * FINE];
    const wind = windAt(...at);
    const z = heightAt(at);
    if (!wind || z === null) {
      streak.age = MAX_AGE_S + 1;
      continue;
    }
    const speed = Math.hypot(...wind);
    const long = (LONG.min + speed * KMH * LONG.perKmh) * strength(streak.age) * world.units;
    const to: Pos = [at[0] + (wind[0] / (speed || 1)) * long, at[1] - (wind[1] / (speed || 1)) * long];
    const end = above === null ? z : world.land(...to) + above;
    line(out, world.toPoint(...at, z), world.toPoint(...to, end), STREAK, context);
    streak.x += wind[0] * KMH * dt * RUN;
    streak.y -= wind[1] * KMH * dt * RUN;
  }
  return out;
}
