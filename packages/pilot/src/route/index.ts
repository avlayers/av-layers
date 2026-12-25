/** Flies a line in time: every kilometre is checked at the hour you get there. */
import { windAt, type Air } from '@av/sky';
import { binds, type AirZone } from '../airspace.ts';
import type { Verdict } from '../call/judge.ts';
import { stormCheck } from '../call/weather.ts';
import { distance, type Pos } from '../geo.ts';
import { kmh, type Limits } from '../limits.ts';
import { blocked, judge, onGround, ORDER, worstZone, type RouteAir, type RouteReason } from './judge.ts';

export { ROUTE_REASONS, type RouteAir } from './judge.ts';

type RouteAirAt = (at: Pos, t: number) => RouteAir | null;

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
  /** The air over its middle and the ground there; null where one of them is not known. */
  readonly air: Air | null;
  readonly ground: number | null;
  /** Top of the lift one can use, m above the sea; null for none, or where nobody knows. */
  readonly top: number | null;
  /** Wind at flying height towards the east and the north, m/s, and how much of it pushes along the line. */
  readonly wind: readonly [east: number, north: number] | null;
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
  /** Something on the way could not be checked, airspace or storms around it, or the forecast is only a rough one. */
  readonly soft: boolean;
  /** The stretch the verdict comes from. */
  readonly worst: Stretch | null;
}
export interface RouteOptions {
  /** Average speed, m/s: through the air, or over the ground when `overGround`. */
  readonly speed: number;
  readonly overGround: boolean;
  readonly limits: Limits;
  readonly zones: readonly AirZone[];
  /** False while some of the airspace is not here. */
  readonly hasAllZones: boolean;
}

const STRETCH_M = 900;
const SLOWEST = kmh(3);
/** Strong climbs cost less time than weak ones: the share of the average speed a pilot makes, full at 2.25 m/s. */
const paceIn = (climb: number): number => Math.max(0.5, Math.min(1.15, 0.55 + climb * 0.2));
const USUAL_CLIMB = 2;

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

/** The verdict of a whole flight comes from one stretch: the first that forbids it, or nobody knows, or the most telling warning. */
function worstOf(stretches: readonly Stretch[]): Stretch | null {
  const first = (verdict: Verdict, reason?: RouteReason) =>
    stretches.find(stretch => stretch.verdict === verdict && (!reason || stretch.reason === reason));
  return first('no') ?? first('unknown') ?? ORDER.map(reason => first('care', reason)).find(Boolean) ?? null;
}
/** Nobody checked for storms there, or the forecast is only a rough one. */
const isUnsure = ({ air }: Stretch): boolean =>
  air !== null && (air.hour.rough || stormCheck(air.hour).verdict === 'unknown');

export function flyRoute(points: readonly Pos[], start: number, options: RouteOptions, airAt: RouteAirAt): Flight {
  const { speed, overGround, limits } = options;
  const zones = options.zones.filter(binds);
  const stretches: Stretch[] = [];
  const times = [start];
  let t = start;
  let metres = 0;
  const fly = (leg: Leg, index: number, piece: number): Stretch => {
    const middle = leg.on((piece + 0.5) / leg.pieces);
    const isLastLeg = index === points.length - 1;
    const place = {
      from: leg.on(piece / leg.pieces),
      to: leg.on((piece + 1) / leg.pieces),
      middle,
      leg: index,
      metres,
      t
    };
    const over = airAt(middle, t);
    if (!over) {
      const nothing = { air: null, ground: null, top: null, wind: null, push: 0, zone: null };
      return { ...place, ...nothing, speed: speed * paceIn(USUAL_CLIMB), verdict: 'unknown', reason: null };
    }
    const { air, ground } = over;
    const top = air.lift?.top ?? null;
    const blow = windAt(air.hour, Math.max(ground + 250, (top ?? ground) - 350));
    const wind = blow && ([blow.u, blow.v] as const);
    const push = blow ? blow.u * leg.east + blow.v * leg.north : 0;
    const ends = [...(metres === 0 ? [place.from] : []), ...(isLastLeg && piece === leg.pieces - 1 ? [place.to] : [])];
    const met = ends.map(at => onGround(at, airAt(at, t)?.ground ?? ground, zones)).filter(zone => zone !== null);
    const zone = worstZone(met) ?? blocked(middle, ground, top ?? ground, zones);
    const flown = { over, wind, push, zone, top, isLanding: isLastLeg && piece > leg.pieces - 3 };
    const pace = paceIn(air.hour.lift.climb ?? USUAL_CLIMB);
    return {
      ...place,
      air,
      ground,
      top,
      wind,
      push,
      zone,
      speed: overGround ? speed : Math.max(SLOWEST, speed * pace + push),
      ...judge(flown, limits)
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
    soft: !options.hasAllZones || stretches.some(isUnsure),
    worst
  };
}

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
