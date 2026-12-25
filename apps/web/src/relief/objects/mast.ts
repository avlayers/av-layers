/** The wind over the open launch: a mast with an arrow at every height, or in the view from launch one arrow ahead. */
import { arrow, band, type FrameContext, type Vec3 } from '@av/map/relief';
import { windVerdict, type Spot, type Wind } from '@av/pilot';
import { rises } from '@av/sky';
import { KMH, vector } from '@av/sky/math';
import { liftColor, objects3d } from '@av/tokens';
import { limitsNow } from '../../core/limits.ts';
import { momentOf, windBetween } from '../../paint/moment.ts';
import type { Weather } from '../weather/index.ts';
import { CALM, HALO, shade, windShade, type HeightMark, type SceneObjects } from './shared.ts';

const MAST = shade(objects3d.mast);

/** Height of a launch on the ground as it is drawn, m. */
export const footOf = ({ world }: Pick<FrameContext, 'world'>, spot: Spot): number =>
  Math.max(spot.alt, world.land(...spot.at));

/** Least height of the mast, and its height above the lift, m. */
const MIN = 1200;
const OVER_LIFT = 350;
/** The heights of the arrows. */
function heightsOf(foot: number, top: number): readonly number[] {
  const step = top - foot > 2300 ? 500 : 400;
  const heights = [foot + 60];
  for (let z = Math.ceil((foot + 250) / step) * step; z < top - 60; z += step) heights.push(z);
  return heights;
}
/** Length of an arrow, km at 1 km distance: without wind, for each km/h, and up to this many km/h. */
const ARROW = { min: 0.07, perKmh: 0.0024, max: 60 };
function windMark(at: Vec3, z: number, wind: Wind): HeightMark {
  const [east, north] = vector({ ...wind, speed: 1 });
  return {
    kind: 'wind',
    at,
    z,
    speed: wind.speed,
    verdict: windVerdict(limitsNow(), wind.speed),
    tip: [at[0] + east, at[1], at[2] - north]
  };
}
export function mast(
  { flat, marks }: SceneObjects,
  context: FrameContext,
  spot: Spot,
  t: number,
  { air }: Weather
): void {
  const { world, axes, zoom } = context;
  const back = axes.z;
  const { climb, top: liftTop, base } = momentOf(spot, t);
  const foot = footOf(context, spot);
  const lifts = rises(climb);
  const top = Math.max(foot + MIN, lifts ? liftTop + OVER_LIFT : 0);
  const put = (z: number): Vec3 => world.toPoint(...spot.at, z);
  band(flat, put(foot), put(top), zoom * 0.0042, HALO, 0.95, back);
  band(flat, put(foot), put(top), zoom * 0.0018, MAST, 1, back);
  for (const z of heightsOf(foot, top)) {
    const wind = windBetween(spot, z, t);
    if (!wind) continue;
    const at = put(z);
    const long = zoom * (ARROW.min + ARROW.perKmh * Math.min(wind.speed * KMH, ARROW.max));
    if (wind.speed > CALM) arrow(flat, at, vector(wind), long, windShade(windVerdict(limitsNow(), wind.speed)), back);
    marks.push(windMark(at, z, wind));
  }
  if (lifts) {
    marks.push({ kind: 'top', at: put(liftTop), z: liftTop, climb });
    band(flat, put(foot), put(liftTop), zoom * 0.012, shade(liftColor(climb)), 0.5, back, zoom * 0.02);
  }
  if (base !== null && base > foot && base < top + 700) marks.push({ kind: 'base', at: put(base), z: base });
  const freeze = air?.freezingLevel ?? 0;
  if (freeze > foot + 150 && freeze < top + 100) marks.push({ kind: 'freeze', at: put(freeze), z: freeze });
}

/** The arrow in the view from launch: its distance ahead of and below the camera, and its length, km. */
const AHEAD = 0.42;
const UNDER = 0.085;
const LAUNCH_ARROW = { min: 0.08, perKmh: 0.0022, max: 50 };
/** The wind at launch as one arrow ahead of the camera. */
export function launchWind(
  { free, marks }: SceneObjects,
  { eye, axes }: FrameContext,
  spot: Spot,
  t: number,
  yaw: number
): void {
  const { wind, gust } = momentOf(spot, t);
  if (!wind) return;
  const { speed } = wind;
  const at: Vec3 = [eye[0] - Math.sin(yaw) * AHEAD, eye[1] - UNDER, eye[2] - Math.cos(yaw) * AHEAD];
  const verdict = windVerdict(limitsNow(), speed, gust);
  if (speed > CALM) {
    const [east, north] = vector({ ...wind, speed: 1 });
    const long = LAUNCH_ARROW.min + LAUNCH_ARROW.perKmh * Math.min(speed * KMH, LAUNCH_ARROW.max);
    const from: Vec3 = [at[0] - (east * long) / 2, at[1], at[2] + (north * long) / 2];
    arrow(free, from, [east, north], long, windShade(verdict), axes.z);
  }
  marks.push({ kind: 'launch', at: [at[0], at[1] - 0.03, at[2]], z: 0, speed, gust, verdict });
}
