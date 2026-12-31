/** The wind over the open launch: a mast with an arrow at every height, or in the view from launch one arrow ahead. */
import { arrow, line, type FrameContext, type Vec3 } from '@av/map/relief';
import { isLifting, type Spot, type Verdict } from '@av/pilot';
import { isCalm, isLight, type Wind } from '@av/air';
import { KMH, vector } from '@av/air/math';
import { verdictAloft, verdictAtLaunch } from '@av/state';
import { liftColor, objects3d } from '@av/tokens';
import { momentOf, windBetween } from '@av/charts';
import { forecastOf } from '../../paint/forecast.ts';
import type { Weather } from '../weather/index.ts';
import { inked, windInk, type SceneObjects } from './shared.ts';

const { mast: look } = objects3d;
const INK = { halo: inked(look.halo), line: inked(look.line) };

/** Height of a launch on the ground as it is drawn, m. */
export const footOf = ({ world }: Pick<FrameContext, 'world'>, spot: Spot): number =>
  Math.max(spot.alt, world.land(...spot.at));

/** Least height of the mast, and its height above the lift, m. */
const MIN = 1200;
const OVER_LIFT = 350;
/** The heights of the arrows. The lowest one is that of the wind at launch. */
function heightsOf(foot: number, top: number): readonly number[] {
  const step = top - foot > 2300 ? 500 : 400;
  const heights = [foot + 60];
  for (let z = Math.ceil((foot + 250) / step) * step; z < top - 60; z += step) heights.push(z);
  return heights;
}
/** Length of an arrow, km at 1 km distance: without wind, for each km/h, and up to this many km/h. */
const ARROW = { min: 0.07, perKmh: 0.0024, max: 60 };
/** The wind at a height of the mast. */
interface Blowing {
  readonly z: number;
  readonly wind: Wind;
  readonly verdict: Verdict;
}
/** An arrow that starts on the mast, and its number. A calm wind has only the number. */
function blow({ flat, marks }: SceneObjects, context: FrameContext, at: Vec3, { z, wind, verdict }: Blowing): void {
  const { speed } = wind;
  const long = isCalm(speed) ? 0 : context.zoom * (ARROW.min + ARROW.perKmh * Math.min(speed * KMH, ARROW.max));
  const [east, north] = vector({ ...wind, speed: 1 });
  if (long) arrow(flat, at, [east, north], long, windInk(verdict), context);
  marks.push({ kind: 'wind', at, z, speed, verdict, head: [at[0] + east * long, at[1], at[2] - north * long] });
}
export function mast(out: SceneObjects, context: FrameContext, spot: Spot, t: number, { air }: Weather): void {
  const { flat, marks } = out;
  const { world } = context;
  const forecast = forecastOf(spot);
  const moment = momentOf(forecast, t);
  const { climb, top: liftTop, base } = moment;
  const foot = footOf(context, spot);
  const lifts = isLifting(moment);
  const top = Math.max(foot + MIN, lifts ? liftTop + OVER_LIFT : 0);
  const put = (z: number): Vec3 => world.toPoint(...spot.at, z);
  for (const ink of [INK.halo, INK.line]) line(flat, put(foot), put(top), ink, context);
  const [lowest, ...others] = heightsOf(foot, top);
  const { wind: own, gust } = moment;
  if (own) blow(out, context, put(lowest!), { z: lowest!, wind: own, verdict: verdictAtLaunch(own.speed, gust) });
  for (const z of others) {
    const wind = windBetween(forecast, z, t);
    if (wind) blow(out, context, put(z), { z, wind, verdict: verdictAloft(wind.speed) });
  }
  if (lifts) {
    marks.push({ kind: 'top', at: put(liftTop), z: liftTop });
    line(flat, put(foot), put(liftTop), inked({ ...look.lift, color: liftColor(climb) }), context);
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
export function launchWind({ free, marks }: SceneObjects, context: FrameContext, spot: Spot, t: number): void {
  const { wind, gust } = momentOf(forecastOf(spot), t);
  if (!wind) return;
  const { speed } = wind;
  const { eye, axes } = context;
  /* on the same level as the camera, also if it looks up or down */
  const [backEast, , backSouth] = axes.z;
  const level = Math.hypot(backEast, backSouth) || 1;
  const at: Vec3 = [eye[0] - (backEast / level) * AHEAD, eye[1] - UNDER, eye[2] - (backSouth / level) * AHEAD];
  const verdict = verdictAtLaunch(speed, gust);
  if (!isLight(speed)) {
    const [east, north] = vector({ ...wind, speed: 1 });
    const long = LAUNCH_ARROW.min + LAUNCH_ARROW.perKmh * Math.min(speed * KMH, LAUNCH_ARROW.max);
    const from: Vec3 = [at[0] - (east * long) / 2, at[1], at[2] + (north * long) / 2];
    arrow(free, from, [east, north], long, windInk(verdict), context);
  }
  marks.push({ kind: 'launch', at: [at[0], at[1] - 0.03, at[2]], z: 0, speed, gust, verdict });
}
