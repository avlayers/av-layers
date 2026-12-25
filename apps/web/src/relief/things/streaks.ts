/** Wind as streaks in the air, at the height chosen on the map. */
import { band, FINE, WHITE, type Kit, type World } from '@av/map/relief';
import type { Pos } from '@av/pilot';
import { KMH } from '@av/sky/math';
import { S } from '../../core/state.ts';
import { windNow } from '../../map/fields.ts';
import { fieldOver } from '../weather/index.ts';
import type { Things } from './shared.ts';

const COUNT = 260;
/** Seconds a streak lives. */
const LIFE = 2.6;
/** Over the ground where the wind at launch height is asked for, m. */
const LOW = 90;
/** Length of a streak without wind, and for each km/h, km. */
const LONG = { least: 0.35, perKmh: 0.034 };
/** Share of the square a streak crosses in a second for each km/h. */
const RUN = 0.0021;
/** The shortest step, so a streak grows older in a picture that stands still, s. */
const TICK = 0.0001;

/** Where a streak begins, as shares of the square, and how long it is there, s. */
interface Mote {
  x: number;
  y: number;
  age: number;
}
const born = (age: number): Mote => ({ x: Math.random(), y: Math.random(), age });
const motes: Mote[] = Array.from({ length: COUNT }, () => born(Math.random() * LIFE));
const isGone = ({ x, y, age }: Mote): boolean => age > LIFE || x < 0 || y < 0 || x > 1 || y > 1;
/** Fades in and out. */
const strength = (age: number): number => Math.min(1, age * 1.4, (LIFE - age) * 2);

/** Tells how high the wind of the map blows over a place, m; null where nobody knows the ground. */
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
export function streaks(things: Things, kit: Kit): void {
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
    const long = (LONG.least + speed * KMH * LONG.perKmh) * strength(mote.age) * world.units;
    const to: Pos = [at[0] + (wind[0] / (speed || 1)) * long, at[1] - (wind[1] / (speed || 1)) * long];
    const end = followsGround ? world.land(...to) + LOW : z;
    band(things.flat, world.at(...at, z), world.at(...to, end), 0, WHITE, 0.85, axes.z, zoom * 0.0021);
    mote.x += wind[0] * KMH * dt * RUN;
    mote.y -= wind[1] * KMH * dt * RUN;
  }
  things.moves = dt > 0;
}
