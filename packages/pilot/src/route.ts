/** Flies a line in time: every kilometre is checked at the hour you get there. */
import type { Hour } from '@av/sky';
import { by } from '@av/sky/math';
import { binds, isClosed, isUnder, roomOver, type AirZone } from './airspace.ts';
import { stormCheck, warns, type Verdict } from './call.ts';
import { distance, type Pos } from './geo.ts';
import { kmh, type Limits } from './limits.ts';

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
  readonly zone: AirZone | null;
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
  /** Something on the way could not be checked: airspace, or storms around it. */
  readonly soft: boolean;
  /** The stretch the verdict comes from. */
  readonly worst: Stretch | null;
}
export interface RouteOptions {
  /** Average speed, m/s: through the air, or over the ground when `overGround`. */
  readonly speed: number;
  readonly overGround: boolean;
  readonly limits: Limits;
  /** null while nobody knows them. */
  readonly zones: readonly AirZone[] | null;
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

type Room = ReturnType<typeof roomOver>;
/** Height between two limits that no zone takes, m. Zones may lie over each other. */
function freeIn([low, high]: Room, taken: readonly Room[]): number {
  let free = 0;
  let from = low;
  for (const [floor, ceiling] of [...taken].sort(by(room => room[0]))) {
    free += Math.max(0, Math.min(floor, high) - from);
    from = Math.max(from, ceiling);
  }
  return free + Math.max(0, high - from);
}
/** The zone that takes the working height between 200 m over the ground and just under the top of lift, a closed one before all others. */
function blocked(at: Pos, ground: number, top: number, zones: readonly AirZone[]): AirZone | null {
  const low = ground + 200;
  const high = Math.max(top - 100, low + 100);
  const met = zones.filter(zone => {
    const [floor, ceiling] = roomOver(zone, ground);
    return floor < high && ceiling > low && isUnder(zone, at);
  });
  const free = freeIn(
    [low, high],
    met.map(zone => roomOver(zone, ground))
  );
  return free < ROOM ? (met.find(isClosed) ?? met[0] ?? null) : null;
}

interface Leg {
  /** The leg cut into even pieces, and the length of one. */
  readonly pieces: number;
  readonly metres: number;
  /** The way it runs, a unit vector. */
  readonly east: number;
  readonly north: number;
  /** A point a share of the way along. */
  on(share: number): Pos;
}
function legOf(from: Pos, to: Pos): Leg {
  const metres = distance(from, to);
  const pieces = Math.max(2, Math.ceil(metres / STRETCH_M));
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const length = Math.hypot(dx, dy) || 1;
  return {
    pieces,
    metres: metres / pieces,
    east: dx / length,
    north: -dy / length,
    on: share => [from[0] + dx * share, from[1] + dy * share]
  };
}

/** Climbs that hardly carry a flight on, and that do not carry it at all, m/s. */
const WEAK = 0.5;
const NONE = 0.25;
type Problem = readonly [verdict: 'care' | 'no', reason: RouteReason];
/** Too little lift to stay up, or a ceiling too low over high ground. */
function liftProblem({ climb, top, ground, floor }: RouteAir): Problem | null {
  if (climb !== null && climb < WEAK) return [climb < NONE ? 'no' : 'care', 'no-lift'];
  return (top ?? ground) - ground < 550 && ground > floor + 500 ? ['care', 'low-top'] : null;
}
function windProblem(wind: Stretch['wind'], limits: Limits): Problem | null {
  const strength = wind ? Math.hypot(...wind) : 0;
  if (strength <= limits.wind + OVER) return null;
  return [strength > limits.gust + FAR_OVER ? 'no' : 'care', 'wind'];
}
function weatherProblem(air: RouteAir): Problem | null {
  const { verdict } = stormCheck(air);
  if (verdict !== 'no' && (air.rain ?? 0) > 1) return ['no', 'rain'];
  return warns(verdict) ? [verdict, 'storm'] : null;
}
/** Everything wrong with a stretch, in the order it is named. A glide in to land needs no lift. */
const problemsOf = (
  air: RouteAir,
  { wind, push, zone }: Pick<Stretch, 'wind' | 'push' | 'zone'>,
  limits: Limits,
  landing: boolean
): Problem[] =>
  [
    zone && ([isClosed(zone) ? 'no' : 'care', 'airspace'] as const),
    landing ? null : liftProblem(air),
    push < -HEADWIND ? (['care', 'headwind'] as const) : null,
    windProblem(wind, limits),
    weatherProblem(air),
    air.dark ? (['no', 'dark'] as const) : null
  ].filter(problem => problem !== null);
/** Lift, wind and rain have to be there before a stretch can be fine. */
function isKnown({ climb, top, rain }: RouteAir, wind: Stretch['wind'], landing: boolean): boolean {
  const lifts = climb !== null && (climb < WEAK || top !== null);
  return wind !== null && rain !== null && (landing || lifts);
}
/** The last thing that forbids it, then what nobody knows, then the first that asks for care. */
function judge(problems: readonly Problem[], known: boolean): Pick<Stretch, 'verdict' | 'reason'> {
  const worst = problems.findLast(([verdict]) => verdict === 'no') ?? (known ? problems[0] : undefined);
  if (worst) return { verdict: worst[0], reason: worst[1] };
  return { verdict: known ? 'ok' : 'unknown', reason: null };
}

/** The verdict of a whole flight comes from one stretch: one that forbids it, one nobody knows, or the most telling warning. */
function worstOf(stretches: readonly Stretch[]): Stretch | null {
  const first = (verdict: Verdict, reason?: RouteReason) =>
    stretches.find(stretch => stretch.verdict === verdict && (!reason || stretch.reason === reason));
  return first('no') ?? first('unknown') ?? TELLING.map(reason => first('care', reason)).find(Boolean) ?? null;
}

export function flyRoute(points: readonly Pos[], start: number, options: RouteOptions, airAt: RouteAirAt): Flight {
  const { speed, overGround, limits } = options;
  const zones = options.zones?.filter(binds) ?? [];
  const stretches: Stretch[] = [];
  const times = [start];
  let t = start;
  let metres = 0;
  const fly = (leg: Leg, index: number, piece: number): Stretch => {
    const middle = leg.on((piece + 0.5) / leg.pieces);
    const air = airAt(middle, t);
    const top = air?.top ?? air?.ground ?? 0;
    const wind = air?.wind(Math.max(air.ground + 250, top - 350)) ?? null;
    const push = wind ? wind[0] * leg.east + wind[1] * leg.north : 0;
    const zone = air ? blocked(middle, air.ground, top, zones) : null;
    const landing = index === points.length - 1 && piece > leg.pieces - 3;
    return {
      from: leg.on(piece / leg.pieces),
      to: leg.on((piece + 1) / leg.pieces),
      middle,
      leg: index,
      metres,
      t,
      speed: overGround ? speed : Math.max(SLOWEST, speed * paceIn(air?.climb ?? 2) + push),
      air,
      wind,
      push,
      zone,
      ...(air
        ? judge(problemsOf(air, { wind, push, zone }, limits, landing), isKnown(air, wind, landing))
        : { verdict: 'unknown' as const, reason: null })
    };
  };
  for (let index = 1; index < points.length; index++) {
    const leg = legOf(points[index - 1]!, points[index]!);
    for (let piece = 0; piece < leg.pieces; piece++) {
      const stretch = fly(leg, index, piece);
      stretches.push(stretch);
      t += leg.metres / stretch.speed / 3600;
      metres += leg.metres;
    }
    times.push(t);
  }
  const worst = worstOf(stretches);
  return {
    stretches,
    times,
    metres,
    minutes: (t - start) * 60,
    verdict: worst?.verdict ?? 'ok',
    reason: worst?.reason ?? null,
    soft: options.zones === null || stretches.some(({ air }) => air?.risks === null),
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
