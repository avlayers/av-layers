/** Wind over the open place: a mast with an arrow at every height, or on launch one big arrow in front of you. */
import { arrow, band, WHITE, type Kit, type Vec3 } from '@av/map/relief';
import { windVerdict, type Blow, type Spot } from '@av/pilot';
import { liftTone, RULES } from '@av/sky';
import { KMH, vector } from '@av/sky/math';
import { limitsNow } from '../../core/world.ts';
import { momentOf, windBetween } from '../../paint/moment.ts';
import type { Weather } from '../weather/index.ts';
import { CALM, INK, shade, windInk, type HeightMark, type Things } from './shared.ts';

/** The eye on launch, and the mast, stand on the ground as it is drawn. */
export const footOf = ({ world }: Pick<Kit, 'world'>, spot: Spot): number => Math.max(spot.alt, world.land(...spot.at));

/** The mast is at least this high, and this much higher than the lift, m. */
const LEAST = 1200;
const OVER_LIFT = 350;
/** Arrows are this far apart, on a tall mast farther, m. */
function heightsOf(foot: number, top: number): readonly number[] {
  const step = top - foot > 2300 ? 500 : 400;
  const heights = [foot + 60];
  for (let z = Math.ceil((foot + 250) / step) * step; z < top - 60; z += step) heights.push(z);
  return heights;
}
/** Lengths of an arrow, km for a kilometre to the subject: without wind, for each km/h, and up to how many of them. */
const ARROW = { least: 0.07, perKmh: 0.0024, most: 60 };
function windMark(at: Vec3, z: number, blow: Blow): HeightMark {
  const [east, north] = vector({ ...blow, speed: 1 });
  return {
    kind: 'wind',
    at,
    z,
    speed: blow.speed,
    verdict: windVerdict(limitsNow(), blow.speed),
    tip: [at[0] + east, at[1], at[2] - north]
  };
}
export function mast({ flat, marks }: Things, kit: Kit, spot: Spot, t: number, { air }: Weather): void {
  const { world, axes, zoom } = kit;
  const back = axes.z;
  const { climb, top: liftTop, base } = momentOf(spot, t);
  const foot = footOf(kit, spot);
  const lifts = climb >= RULES.climbMin;
  const top = Math.max(foot + LEAST, lifts ? liftTop + OVER_LIFT : 0);
  const put = (z: number): Vec3 => world.at(...spot.at, z);
  band(flat, put(foot), put(top), zoom * 0.0042, WHITE, 0.95, back);
  band(flat, put(foot), put(top), zoom * 0.0018, INK, 1, back);
  for (const z of heightsOf(foot, top)) {
    const blow = windBetween(spot, z, t);
    if (!blow) continue;
    const at = put(z);
    const long = zoom * (ARROW.least + ARROW.perKmh * Math.min(blow.speed * KMH, ARROW.most));
    if (blow.speed > CALM) arrow(flat, at, vector(blow), long, windInk(windVerdict(limitsNow(), blow.speed)), back);
    marks.push(windMark(at, z, blow));
  }
  if (lifts) {
    marks.push({ kind: 'top', at: put(liftTop), z: liftTop, climb });
    band(flat, put(foot), put(liftTop), zoom * 0.012, shade(liftTone(climb)), 0.5, back, zoom * 0.02);
  }
  if (base !== null && base > foot && base < top + 700) marks.push({ kind: 'base', at: put(base), z: base });
  const freeze = air?.freeze ?? 0;
  if (freeze > foot + 150 && freeze < top + 100) marks.push({ kind: 'freeze', at: put(freeze), z: freeze });
}

/** The arrow of the launch: how far in front of the eye and under it, and how long, km. */
const AHEAD = 0.42;
const UNDER = 0.085;
const GALE = { least: 0.08, perKmh: 0.0022, most: 50 };
/** Standing on launch: the wind as one big arrow in front of you. `yaw` is where the eye looks. */
export function gale({ free, marks }: Things, { eye, axes }: Kit, spot: Spot, t: number, yaw: number): void {
  const { wind, gust } = momentOf(spot, t);
  if (!wind) return;
  const { speed } = wind;
  const at: Vec3 = [eye[0] - Math.sin(yaw) * AHEAD, eye[1] - UNDER, eye[2] - Math.cos(yaw) * AHEAD];
  const verdict = windVerdict(limitsNow(), speed, gust);
  if (speed > CALM) {
    const [east, north] = vector({ ...wind, speed: 1 });
    const long = GALE.least + GALE.perKmh * Math.min(speed * KMH, GALE.most);
    const from: Vec3 = [at[0] - (east * long) / 2, at[1], at[2] + (north * long) / 2];
    arrow(free, from, [east, north], long, windInk(verdict), axes.z);
  }
  marks.push({ kind: 'gale', at: [at[0], at[1] - 0.03, at[2]], z: 0, speed, gust, verdict });
}
