/** Flies a line in time: every kilometre is checked at the hour you get there. */
import type { Hour } from '@av/sky';
import { distance, inRing, type Pos } from './geo.ts';
import { kmh, type Limits } from './limits.ts';
import { stormCheck, type Verdict } from './call.ts';

/** The air over one point of a route. Heights above sea level, m; speeds m/s. null where the forecast has nothing. */
export interface RouteAir {
  readonly ground: number;
  /** Valley floor near by: ground well above it needs working height. */
  readonly floor: number;
  readonly top: number | null;
  readonly climb: number | null;
  readonly base: number | null;
  /** Wind towards the east and the north at a height above the sea. */
  wind(z: number): readonly [east: number, north: number] | null;
  readonly rain: number | null;
  readonly storm: Hour['storm'];
  readonly risks: Hour['risks'];
  readonly dark: boolean;
}
type RouteAirAt = (at: Pos, t: number) => RouteAir | null;
/** Airspace a line can run into. */
export interface RouteZone {
  readonly name: string;
  readonly low: number;
  readonly high: number;
  readonly rings: readonly (readonly Pos[])[];
}
type RouteReason = 'no-lift' | 'low-top' | 'airspace' | 'headwind' | 'wind' | 'storm' | 'rain' | 'dark';

interface Stretch {
  readonly from: Pos;
  readonly to: Pos;
  readonly middle: Pos;
  /** Which leg, from 1, and metres flown before it. */
  readonly leg: number;
  readonly metres: number;
  /** Hour it is flown at, and the speed over the ground, m/s. */
  readonly t: number;
  readonly speed: number;
  readonly air: RouteAir | null;
  /** Wind at flying height, and how much of it pushes along the line. */
  readonly wind: readonly [number, number] | null;
  readonly push: number;
  readonly zone: RouteZone | null;
  readonly verdict: Verdict;
  readonly reason: RouteReason | null;
}
export interface Flight {
  readonly stretches: readonly Stretch[];
  /** Hour at each turnpoint, the start included. */
  readonly times: readonly number[];
  readonly metres: number;
  readonly minutes: number;
  readonly verdict: Verdict;
  readonly reason: RouteReason | null;
  /** The stretch the verdict comes from. */
  readonly worst: Stretch | null;
}
export interface RouteOptions {
  /** Average speed, m/s: through the air, or over the ground when `overGround`. */
  readonly speed: number;
  readonly overGround: boolean;
  readonly limits: Limits;
  readonly zones: readonly RouteZone[];
}

const STRETCH_M = 900;
/** Working height that has to be left free of airspace, m. */
const ROOM = 320;
const HEADWIND = kmh(13);
const OVER = kmh(8);
const FAR_OVER = kmh(4);
const SLOWEST = kmh(3);
/** Strong climbs cost less time than weak ones: the share of the average speed a pilot makes, full at 2.25 m/s. */
const paceIn = (climb: number): number => Math.max(0.5, Math.min(1.15, 0.55 + climb * 0.2));
/** The most telling reason first when several stretches need care. */
const TELLING: readonly RouteReason[] = ['storm', 'wind', 'airspace', 'headwind', 'no-lift', 'low-top'];

/** The zone that takes the working height between 200 m over the ground and just under the top of lift. */
function blocked(at: Pos, ground: number, top: number, zones: readonly RouteZone[]): RouteZone | null {
  const low = ground + 200;
  const high = Math.max(top - 100, low + 100);
  let free = high - low;
  let hit: RouteZone | null = null;
  for (const zone of zones) {
    const taken = Math.min(high, zone.high) - Math.max(low, zone.low);
    if (taken > 0 && zone.rings.some(ring => inRing(at, ring))) {
      free -= taken;
      hit = zone;
    }
  }
  return hit && free < ROOM ? hit : null;
}

export function flyRoute(points: readonly Pos[], start: number, options: RouteOptions, airAt: RouteAirAt): Flight {
  const { speed, overGround, limits, zones } = options;
  const stretches: Stretch[] = [];
  const times = [start];
  let t = start;
  let metres = 0;
  for (let leg = 1; leg < points.length; leg++) {
    const a = points[leg - 1]!;
    const b = points[leg]!;
    const length = distance(a, b);
    const count = Math.max(2, Math.ceil(length / STRETCH_M));
    const flat = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const east = (b[0] - a[0]) / flat;
    const north = (a[1] - b[1]) / flat;
    const on = (share: number): Pos => [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share];
    for (let i = 0; i < count; i++) {
      const middle = on((i + 0.5) / count);
      const air = airAt(middle, t);
      const landing = leg === points.length - 1 && i > count - 3;
      const top = air?.top ?? air?.ground ?? 0;
      const wind = air?.wind(Math.max(air.ground + 250, top - 350)) ?? null;
      const push = wind ? wind[0] * east + wind[1] * north : 0;
      const zone = air ? blocked(middle, air.ground, top, zones) : null;
      let verdict: Verdict = 'ok';
      let reason: RouteReason | null = null;
      const say = (is: 'care' | 'no', why: RouteReason) => {
        if (is === 'no' || verdict === 'ok') {
          verdict = is;
          reason = why;
        }
      };
      if (!air) verdict = 'unknown';
      else {
        if (zone) say('care', 'airspace');
        if (!landing && air.climb !== null && air.climb < 0.5) say(air.climb < 0.25 ? 'no' : 'care', 'no-lift');
        else if (!landing && top - air.ground < 550 && air.ground > air.floor + 500) say('care', 'low-top');
        if (push < -HEADWIND) say('care', 'headwind');
        if (wind && Math.hypot(...wind) > limits.wind + OVER)
          say(Math.hypot(...wind) > limits.gust + FAR_OVER ? 'no' : 'care', 'wind');
        const storm = stormCheck(air).verdict;
        if (storm === 'no' || storm === 'care') say(storm, 'storm');
        if (storm !== 'no' && (air.rain ?? 0) > 1) say('no', 'rain');
        if (air.dark) say('no', 'dark');
      }
      const over = overGround ? speed : Math.max(SLOWEST, speed * paceIn(air?.climb ?? 2) + push);
      stretches.push({
        from: on(i / count),
        to: on((i + 1) / count),
        middle,
        leg,
        metres,
        t,
        speed: over,
        air,
        wind,
        push,
        zone,
        verdict,
        reason
      });
      t += length / count / over / 3600;
      metres += length / count;
    }
    times.push(t);
  }
  const no = stretches.find(item => item.verdict === 'no');
  const unknown = stretches.find(item => item.verdict === 'unknown');
  const care =
    TELLING.map(why => stretches.find(item => item.verdict === 'care' && item.reason === why)).find(Boolean) ?? null;
  const worst = no ?? unknown ?? care;
  return {
    stretches,
    times,
    metres,
    minutes: (t - start) * 60,
    verdict: worst?.verdict ?? 'ok',
    reason: worst?.reason ?? null,
    worst
  };
}

export const ROUTE_REASONS = {
  'no-lift': { icon: 'sink', name: 'No lift' },
  'low-top': { icon: 'top', name: 'Low ceiling' },
  airspace: { icon: 'air', name: 'Airspace' },
  headwind: { icon: 'gust', name: 'Headwind' },
  wind: { icon: 'sock', name: 'Wind over limit' },
  storm: { icon: 'storm', name: 'Thunderstorm' },
  rain: { icon: 'rain', name: 'Rain' },
  dark: { icon: 'moon', name: 'Dark' }
} as const satisfies Record<RouteReason, { icon: string; name: string }>;

/** Straightens a hand-drawn line: keeps the points that stick out by more than `off` units. */
export function simplify(points: readonly Pos[], off: number): readonly Pos[] {
  if (points.length < 3) return points;
  const a = points[0]!;
  const b = points.at(-1)!;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  let most = 0;
  let at = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]!;
    const d = Math.abs((b[1] - a[1]) * p[0] - (b[0] - a[0]) * p[1] + b[0] * a[1] - b[1] * a[0]) / length;
    if (d > most) {
      most = d;
      at = i;
    }
  }
  return most > off
    ? [...simplify(points.slice(0, at + 1), off).slice(0, -1), ...simplify(points.slice(at), off)]
    : [a, b];
}
