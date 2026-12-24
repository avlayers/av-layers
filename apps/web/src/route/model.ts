/** The route, flown in time: every kilometre is checked at the hour you get there. The flying is @av/pilot's; this file gives it the air, the ground and the airspace. */
import { valueOf, type Airspace, type Along, type Box, type Reading } from '@av/feed';
import {
  distance,
  flyRoute,
  latLon,
  range,
  ROUTE_REASONS,
  windOver,
  type Flight,
  type Pos,
  type Relief,
  type RouteAir
} from '@av/pilot';
import { solarPosition } from '@av/solar';
import type { Hour } from '@av/sky';
import { clamp } from '@av/sky/math';
import { NO_BAR, NO_BARS, type Bar, type Bars } from '../paint/hills.ts';
import { ownHours, OUTLOOK } from '../core/bars.ts';
import { render } from '../core/run.ts';
import { S } from '../core/state.ts';
import { HOURS } from '../core/time.ts';
import { chosen, feed, feedVersion } from '../core/world.ts';

/** Legal light ends 6° under the horizon. Ground is known every 90 m; the valley floor is looked for this far around. */
const TWILIGHT_DEG = -6;
const GRID = 90;
const FLOOR_M = 2500;
const MARGIN = 60;

const boxOf = (points: readonly Pos[]): Box => {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  return [Math.min(...xs) - MARGIN, Math.min(...ys) - MARGIN, Math.max(...xs) + MARGIN, Math.max(...ys) + MARGIN];
};
export const reliefOf = (points: readonly Pos[]): Reading<Relief> => feed().relief(boxOf(points), GRID);
/** What a pilot flies through; a notice changes nothing. */
export const zonesOf = (points: readonly Pos[]): readonly Airspace[] =>
  (valueOf(feed().airspace(boxOf(points))) ?? []).filter(({ kind }) => kind !== 'notice');

type Air = Omit<RouteAir, 'ground' | 'floor'>;
let airs = new WeakMap<Hour, Air>();
const airIn = (hour: Hour, at: Pos): Air => {
  let air = airs.get(hour);
  if (!air) {
    const { lat, lon } = latLon(at);
    const { top, climb, base } = hour.lift;
    air = {
      top,
      climb,
      base,
      rain: hour.rain,
      storm: hour.storm,
      risks: hour.risks,
      dark: !solarPosition(lat, lon, hour.at, TWILIGHT_DEG).isDaylight,
      wind(z) {
        const blow = windOver(hour, z);
        const to = blow ? ((blow.from + 180) * Math.PI) / 180 : 0;
        return blow && [Math.sin(to) * blow.speed, Math.cos(to) * blow.speed];
      }
    };
    airs.set(hour, air);
  }
  return air;
};
const floors = new Map<string, number>();
const floorAt = (relief: Relief, at: Pos, ground: number): number => {
  const key = `${Math.round(at[0] / 8)},${Math.round(at[1] / 8)}`;
  let low = floors.get(key);
  if (low === undefined) {
    low = range(relief, at, FLOOR_M)?.low;
    if (low === undefined) return ground;
    if (floors.size > 4000) floors.clear();
    floors.set(key, low);
  }
  return low;
};

const flights = new Map<string, Flight>();
/** A line flown from an hour on. null while the ground or the forecast is on its way, or where there is none. */
export function flight(points: readonly Pos[], start: number, speed = S.route.speed): Flight | null {
  if (points.length < 2) return null;
  const { overGround } = S.route;
  const { wind, gust, land, climb, gap } = S.limits;
  const key = [
    points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(';'),
    start.toFixed(2),
    speed.toFixed(2),
    overGround,
    S.model,
    wind,
    gust,
    land,
    climb,
    gap,
    feedVersion()
  ].join('|');
  let made = flights.get(key);
  if (!made) {
    const relief = valueOf(reliefOf(points));
    const air = valueOf(feed().along(points, chosen()));
    if (!relief || !air) return null;
    made = flyRoute(points, start, { speed, overGround, limits: S.limits, zones: zonesOf(points) }, (at, t) => {
      const hour = air.near(at)?.at(t);
      const ground = relief.at(...at);
      return hour && ground !== null ? { ...airIn(hour, at), ground, floor: floorAt(relief, at, ground) } : null;
    });
    if (flights.size > 500) flights.clear();
    flights.set(key, made);
  }
  return made;
}
export const routeNow = (): Flight | null => flight(S.route.points, S.t);
export const airAlongRoute = (points: readonly Pos[]): Reading<Along> => feed().along(points, chosen());
/** Nothing measured yet, but the line has a length. */
export const lengthOf = (points: readonly Pos[]): number =>
  points.reduce((sum, at, i) => (i ? sum + distance(points[i - 1]!, at) : 0), 0);

/* ---- start times: a hill where the whole flight stays clean, as high as its lift. One day at a time, the one on the screen first, and not while a finger pulls the line ---- */
let pulling = false;
export const setPulling = (on: boolean): void => {
  pulling = on;
};
const days = new Map<string, Bars>();
const jobs: (() => void)[] = [];
let last: { readonly days: Map<number, Bars> } = { days: new Map() };
const keyOf = (): string => {
  const { points, speed, overGround } = S.route;
  return [
    points.map(at => at.map(v => v.toFixed(1)).join()).join(';'),
    speed,
    overGround,
    S.model,
    JSON.stringify(S.limits),
    feedVersion()
  ].join('|');
};
function dayBars(day: number): Bars {
  return HOURS.map((hour): Bar => {
    const t = day * 24 + hour;
    const flown = flight(S.route.points, t);
    if (!flown || flown.verdict === 'unknown') return NO_BAR;
    const { stretches, verdict, reason } = flown;
    const first = stretches[0]!;
    const room =
      stretches.reduce((sum, { air }) => sum + Math.max(0, (air?.top ?? 0) - (air?.ground ?? 0)), 0) / stretches.length;
    const { storm = 0, rain = 0 } = first.air ?? {};
    return {
      verdict,
      soft: day >= OUTLOOK,
      height: verdict === 'no' ? 0 : 0.3 + 0.7 * clamp(room / 1900) ** 0.68,
      sky: (storm ?? 0) >= 2 ? 3 : (rain ?? 0) > 0.3 ? 2 : 0,
      sign: reason && verdict !== 'ok' ? ROUTE_REASONS[reason].icon : null,
      name: reason ? ROUTE_REASONS[reason].name : ''
    };
  });
}
function work(): void {
  jobs.shift()?.();
  if (jobs.length) setTimeout(work, 0);
  else render();
}
ownHours(
  'route',
  (day): Reading<Bars> => {
    const key = `${keyOf()}|${day}`;
    const held = days.get(key);
    if (held) {
      last.days.set(day, held);
      return { state: 'ready', value: held };
    }
    if (!flight(S.route.points, S.t)) return { state: 'loading' };
    const today = Math.floor(S.t / 24) === day;
    const make = () => {
      if (days.has(key) || !key.startsWith(keyOf())) return;
      if (days.size > 80) days.clear();
      days.set(key, dayBars(day));
    };
    if (today && !pulling) {
      make();
      return { state: 'ready', value: days.get(key)! };
    }
    if (!pulling) {
      jobs.push(make);
      if (jobs.length === 1) setTimeout(work, 30);
    }
    return { state: 'ready', value: last.days.get(day) ?? NO_BARS };
  },
  () => S.route.points.length > 1
);
/** A new line: bars of the old one say nothing about it. */
export function forgetDays(): void {
  last = { days: new Map() };
  jobs.length = 0;
  airs = new WeakMap();
}
