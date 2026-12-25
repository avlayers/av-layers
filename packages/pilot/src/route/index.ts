/** Flies a route in time. Every kilometre is checked at the hour it is flown. */
import { windAt, type Air } from '@av/sky';
import { isRestrictive, type AirZone } from '../airspace.ts';
import { decisive, settle, unknown, type Settled } from '../call/judge.ts';
import type { Wind } from '../facts.ts';
import { distance, type Pos } from '../geo.ts';
import { kmh, type Limits } from '../limits.ts';
import { judge, zoneBetween, zoneOnGround, type RouteAir } from './judge.ts';

export { isHeadwind, LOW, type RouteAir } from './judge.ts';

type RouteAirAt = (at: Pos, t: number) => RouteAir | null;

/** A point on the route that decides the result. */
interface RoutePoint extends Settled {
  readonly middle: Pos;
  /** Distance from the start, m. */
  readonly metres: number;
}
interface Stretch extends RoutePoint {
  readonly from: Pos;
  readonly to: Pos;
  /** Number of the leg, from 1. */
  readonly leg: number;
  /** The time it is flown at, and the ground speed, m/s. */
  readonly t: number;
  readonly speed: number;
  /** The air and the ground at its middle; null if they are not known. */
  readonly air: Air | null;
  readonly ground: number | null;
  /** Usable top of the lift, m above the sea; null if there is none or it is not known. */
  readonly top: number | null;
  /** Wind at flying height, and its component along the route, m/s. */
  readonly wind: Wind | null;
  readonly tailwind: number;
  readonly zone: AirZone | null;
}
export interface Flight extends Settled {
  readonly stretches: readonly Stretch[];
  /** Time at each turnpoint, including the start. */
  readonly times: readonly number[];
  readonly metres: number;
  readonly minutes: number;
  /** The part of the route that decides the result: a stretch, or the launch. */
  readonly worst: RoutePoint | null;
}
export interface RouteOptions {
  /** Mean speed, m/s: airspeed, or ground speed with `overGround`. */
  readonly speed: number;
  readonly overGround: boolean;
  readonly limits: Limits;
  readonly zones: readonly AirZone[];
  /** False while airspace is still loading. */
  readonly hasAllZones: boolean;
  /** The call of the launch at the start; null if the route starts elsewhere. */
  readonly launch: Settled | null;
}

const STRETCH_M = 900;
const MIN_SPEED = kmh(3);
/** Share of the mean speed for a climb rate. Weak climbs cost time; from 2.25 m/s the share is full. */
const paceIn = (climb: number): number => Math.max(0.5, Math.min(1.15, 0.55 + climb * 0.2));
const DEFAULT_CLIMB = 2;
/** The last stretches are the final glide. */
const FINAL_STRETCHES = 2;
/** The wind is read this far below the top of the lift, and at least this high above the ground, m. */
const UNDER_TOP = 350;
const OVER_GROUND = 250;

/** An equal part of a leg. */
interface Piece extends Pick<Stretch, 'from' | 'to' | 'middle' | 'leg'> {
  readonly length: number;
  /** Its direction, a unit vector. */
  readonly east: number;
  readonly north: number;
}
function piecesOf(from: Pos, to: Pos, leg: number): readonly Piece[] {
  const metres = distance(from, to);
  const count = Math.max(2, Math.ceil(metres / STRETCH_M));
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const units = Math.hypot(dx, dy) || 1;
  const on = (share: number): Pos => [from[0] + dx * share, from[1] + dy * share];
  return Array.from({ length: count }, (_, i) => ({
    from: on(i / count),
    to: on((i + 1) / count),
    middle: on((i + 0.5) / count),
    leg,
    length: metres / count,
    east: dx / units,
    north: -dy / units
  }));
}

/** The first `no` or unknown stretch decides. Otherwise the strongest warning on the route does. */
const worstOf = (places: readonly RoutePoint[]): RoutePoint | null =>
  places.find(({ verdict }) => verdict === 'no') ??
  places.find(({ verdict }) => verdict === 'unknown') ??
  decisive(places);

/** The state of the flight. */
interface RouteContext {
  readonly options: RouteOptions;
  /** Zones that restrict a pilot. */
  readonly zones: readonly AirZone[];
  readonly airAt: RouteAirAt;
  /** Index of the last piece. */
  readonly last: number;
}
const NOTHING = {
  air: null,
  ground: null,
  top: null,
  wind: null,
  tailwind: 0,
  zone: null,
  ...unknown('missing'),
  soft: true
};
function flyPiece(piece: Piece, i: number, { t, metres }: Pick<Stretch, 't' | 'metres'>, way: RouteContext): Stretch {
  const { from, to, middle, leg, east, north } = piece;
  const { airAt, last, zones } = way;
  const { speed, overGround, limits, hasAllZones } = way.options;
  const place = { from, to, middle, leg, metres, t };
  const over = airAt(middle, t);
  if (!over) return { ...place, ...NOTHING, speed: speed * paceIn(DEFAULT_CLIMB) };
  const { air, ground } = over;
  const groundAt = (at: Pos): number => airAt(at, t)?.ground ?? ground;
  const landing = i === last ? groundAt(to) : null;
  const top = air.lift?.top ?? null;
  const zone =
    (i === 0 ? zoneOnGround(from, groundAt(from), zones) : null) ??
    (landing === null ? null : zoneOnGround(to, landing, zones)) ??
    zoneBetween(from, to, ground, top ?? ground, zones);
  const wind = windAt(air.hour, Math.max(ground + OVER_GROUND, (top ?? ground) - UNDER_TOP));
  const tailwind = wind ? wind.u * east + wind.v * north : 0;
  const isFinalGlide = i > last - FINAL_STRETCHES;
  const input = { over, wind, tailwind, zone: zone ?? (hasAllZones ? null : undefined), top, isFinalGlide, landing };
  const own = speed * paceIn(air.hour.lift.climb ?? DEFAULT_CLIMB) + tailwind;
  const result = { speed: overGround ? speed : Math.max(MIN_SPEED, own), ...judge(input, limits) };
  return { ...place, ...result, air, ground, top, wind, tailwind, zone };
}

export function flyRoute(points: readonly Pos[], start: number, options: RouteOptions, airAt: RouteAirAt): Flight {
  const { launch } = options;
  const pieces = points.slice(1).flatMap((to, i) => piecesOf(points[i]!, to, i + 1));
  const way = { options, zones: options.zones.filter(isRestrictive), airAt, last: pieces.length - 1 };
  const stretches: Stretch[] = [];
  const times = [start];
  let t = start;
  let metres = 0;
  for (const [i, piece] of pieces.entries()) {
    const stretch = flyPiece(piece, i, { t, metres }, way);
    stretches.push(stretch);
    t += piece.length / stretch.speed / 3600;
    metres += piece.length;
    if (pieces[i + 1]?.leg !== piece.leg) times.push(t);
  }
  const places = [...(launch ? [{ ...launch, middle: points[0]!, metres: 0 }] : []), ...stretches];
  const worst = worstOf(places);
  const { verdict, soft } = settle(places);
  const reason = worst?.reason ?? null;
  return { stretches, times, metres, minutes: (t - start) * 60, verdict, reason, soft, worst };
}
