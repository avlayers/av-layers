/** Wind as moving streaks, at the height selected on the map. */
import { band, FINE, type FrameContext, type World } from '@av/map/relief';
import type { Pos } from '@av/pilot';
import { KMH } from '@av/sky/math';
import { S } from '../../core/state.ts';
import { windNow } from '../../map/fields.ts';
import { fieldOver } from '../weather/index.ts';
import { HALO, type Things } from './shared.ts';

const COUNT = 260;
/** Lifetime of a streak, s. */
const LIFE = 2.6;
/** Height above the ground of the wind at launch height, m. */
const LOW = 90;
/** Length of a streak without wind, and for each km/h, km. */
const LONG = { min: 0.35, perKmh: 0.034 };
/** Speed of a streak in shares of the square per second, for each km/h. */
const RUN = 0.0021;
/** Least step of time, so streaks also age in a still picture, s. */
const TICK = 0.0001;

/** A streak: its start in shares of the square, and its age, s. */
interface Mote {
  x: number;
  y: number;
  age: number;
}
const born = (age: number): Mote => ({ x: Math.random(), y: Math.random(), age });
const motes: Mote[] = Array.from({ length: COUNT }, () => born(Math.random() * LIFE));
const isGone = ({ x, y, age }: Mote): boolean => age > LIFE || x < 0 || y < 0 || x > 1 || y > 1;
/** Opacity at an age: it fades in and out. */
const strength = (age: number): number => Math.min(1, age * 1.4, (LIFE - age) * 2);

/** Height of the wind of the map over a place, m above the sea; null where the ground is not known. */
function heightOver(world: World): (at: Pos) => number | null {
  const { height } = S.map;
  const tops = height.kind === 'top' ? fieldOver(world, 'top', S.t) : null;
  return at => {
    if (height.kind === 'sea') return height.metres;
    const ground = world.ground(...at);
    if (ground === null) return null;
    return tops?.at(...at) ?? ground + ('metres' in height ? height.metres : LOW);
  };
}
export function streaks(things: Things, kit: FrameContext): void {
  const windAt = S.map.wind ? windNow() : null;
  if (!windAt) return;
  const { world, axes, zoom, dt } = kit;
  const [west, north] = world.box(FINE);
  const heightAt = heightOver(world);
  const followsGround = S.map.height.kind === 'launch';
  for (const mote of motes) {
    mote.age += dt || TICK;
    if (isGone(mote)) Object.assign(mote, born(0));
    const at: Pos = [west + mote.x * FINE, north + mote.y * FINE];
    const wind = windAt(...at);
    const z = heightAt(at);
    if (!wind || z === null) {
      mote.age = LIFE + 1;
      continue;
    }
    const speed = Math.hypot(...wind);
    const long = (LONG.min + speed * KMH * LONG.perKmh) * strength(mote.age) * world.units;
    const to: Pos = [at[0] + (wind[0] / (speed || 1)) * long, at[1] - (wind[1] / (speed || 1)) * long];
    const end = followsGround ? world.land(...to) + LOW : z;
    band(things.flat, world.toPoint(...at, z), world.toPoint(...to, end), 0, HALO, 0.85, axes.z, zoom * 0.0021);
    mote.x += wind[0] * KMH * dt * RUN;
    mote.y -= wind[1] * KMH * dt * RUN;
  }
  things.moves = dt > 0;
}
