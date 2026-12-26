/** Flies a route in time. Every kilometre is checked at the hour it is flown. */
import { windAt, type Air, type Wind } from '@av/sky';
import { mix } from '@av/sky/math';
import { isRestrictive, worstZone, zoneOnGround, type AirZone, type Heights } from '../airspace.ts';
import { decisive, settle, unknown, type Settled } from '../call/judge.ts';
import { SLOWEST, speedOver } from '../drift.ts';
import type { AirAt } from '../facts.ts';
import { distance, type Pos } from '../geo.ts';
import type { Limits } from '../limits.ts';
import { flyingHeights, meanHeight, type FlyingHeights } from './heights.ts';
import { judge, zoneBetween } from './judge.ts';

export { flyingHeights, LOW, meanHeight, type FlyingHeights } from './heights.ts';
export { isHeadwind } from './judge.ts';

/** The country below a route, and the air over it. */
export interface Country {
  /** m above the sea; null if it is not known. */
  readonly groundAt: (at: Pos) => number | null;
  /** Null if it is not known. */
  readonly airAt: (at: Pos, t: number) => AirAt | null;
}

/** A part of the route that can decide the result: a stretch, or the start with a length of 0. */
interface RoutePart extends Settled {
  readonly middle: Pos;
  /** Distance of its beginning from the start, and its length, m. The stretches of a leg are equal, those of two legs are not. */
  readonly metres: number;
  readonly length: number;
}
interface Stretch extends RoutePart {
  readonly from: Pos;
  readonly to: Pos;
  /** Number of the leg, from 1. */
  readonly leg: number;
  /** The time it is flown at, and the ground speed, m/s. */
  readonly t: number;
  readonly speed: number;
  /** The air at its middle; null if it is not known. */
  readonly air: Air | null;
  /** The highest ground, m above the sea; null if it is not known. */
  readonly ground: number | null;
  /** Usable top of the lift, m above the sea; null if there is none or it is not known. */
  readonly top: number | null;
  /** The heights of the wing; null while the ground is not known. */
  readonly heights: FlyingHeights | null;
  /** Wind at flying height, and its component along the route, m/s. */
  readonly wind: Wind | null;
  readonly tailwind: number;
}
export interface Flight extends Settled {
  readonly stretches: readonly Stretch[];
  /** Time at each turnpoint, including the start. */
  readonly times: readonly number[];
  readonly metres: number;
  /** Height of the ground at the start and at the end, m above the sea; null if it is not known. */
  readonly ends: readonly [start: number | null, end: number | null];
  /** The part of the route that decides the result: a stretch, or the launch. */
  readonly worst: RoutePart | null;
}
export interface RouteOptions {
  /** Mean speed, m/s: in still air, or over the ground with `overGround`. */
  readonly speed: number;
  readonly overGround: boolean;
  readonly limits: Limits;
  readonly zones: readonly AirZone[];
  /** False while airspace is still loading. */
  readonly hasAllZones: boolean;
  /** The verdict of the place where it starts. */
  readonly launch: Settled;
}

const STRETCH_M = 900;
/** Distance between two samples of the ground, m. */
const GROUND_M = 100;
/** Share of the mean speed for a climb rate. Weak climbs cost time; from 2.25 m/s the share is full. */
const paceIn = (climb: number): number => Math.max(0.5, Math.min(1.15, 0.55 + climb * 0.2));
const DEFAULT_CLIMB = 2;
/** The last stretches are the final glide. */
const FINAL_STRETCHES = 2;

/** An equal part of a leg. */
interface Piece extends Pick<Stretch, 'from' | 'to' | 'middle' | 'leg' | 'length'> {
  /** Its direction, a unit vector. */
  readonly east: number;
  readonly north: number;
}
const between = (from: Pos, to: Pos, share: number): Pos => [mix(from[0], to[0], share), mix(from[1], to[1], share)];
function piecesOf(from: Pos, to: Pos, leg: number): readonly Piece[] {
  const metres = distance(from, to);
  const count = Math.max(2, Math.ceil(metres / STRETCH_M));
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const units = Math.hypot(dx, dy) || 1;
  return Array.from({ length: count }, (_, i) => ({
    from: between(from, to, i / count),
    to: between(from, to, (i + 1) / count),
    middle: between(from, to, (i + 0.5) / count),
    leg,
    length: metres / count,
    east: dx / units,
    north: -dy / units
  }));
}
/** The lowest and the highest ground on a piece; null if a part of it is not known. */
function groundOn({ from, to, length }: Piece, groundAt: Country['groundAt']): Heights | null {
  const steps = Math.ceil(length / GROUND_M);
  let low = Infinity;
  let high = -Infinity;
  for (let i = 0; i <= steps; i++) {
    const ground = groundAt(between(from, to, i / steps));
    if (ground === null) return null;
    low = Math.min(low, ground);
    high = Math.max(high, ground);
  }
  return [low, high];
}

/** The first `no` or unknown stretch decides. Otherwise the strongest warning on the route does. */
const worstOf = (places: readonly RoutePart[]): RoutePart | null =>
  places.find(({ verdict }) => verdict === 'no') ??
  places.find(({ verdict }) => verdict === 'unknown') ??
  decisive(places);

/** The state of the flight. */
interface RouteContext extends Country {
  readonly options: RouteOptions;
  /** Zones that restrict a pilot. */
  readonly zones: readonly AirZone[];
  /** Index of the last piece. */
  readonly last: number;
}
const NOTHING = { air: null, top: null, wind: null, tailwind: 0, ...unknown('missing'), soft: true };
/** The worst zone at the start, on the way or at the landing. */
function zoneOn(piece: Piece, i: number, ground: Heights, heights: FlyingHeights, way: RouteContext): AirZone | null {
  const { from, to } = piece;
  const { zones, groundAt, last } = way;
  const onGround = (at: Pos): AirZone | null => zoneOnGround(at, groundAt(at) ?? ground[0], zones);
  const met = [
    i === 0 ? onGround(from) : null,
    i === last ? onGround(to) : null,
    zoneBetween(from, to, ground, heights, zones)
  ];
  return worstZone(met.filter(zone => zone !== null));
}
function flyPiece(piece: Piece, i: number, { t, metres }: Pick<Stretch, 't' | 'metres'>, way: RouteContext): Stretch {
  const { from, to, middle, leg, length, east, north } = piece;
  const { airAt, groundAt, last } = way;
  const { speed, overGround, limits, hasAllZones } = way.options;
  const ground = groundOn(piece, groundAt);
  const over = airAt(middle, t);
  const top = over?.air.lift?.top ?? null;
  const heights = ground && flyingHeights(ground[1], top);
  const place = { from, to, middle, leg, metres, length, t, ground: ground && ground[1], heights };
  if (!over || !ground || !heights) return { ...place, ...NOTHING, speed: speed * paceIn(DEFAULT_CLIMB) };
  const { air } = over;
  const wind = windAt(air.hour, meanHeight(heights));
  const tailwind = wind ? wind.u * east + wind.v * north : 0;
  const own = speed * paceIn(air.hour.lift.climb ?? DEFAULT_CLIMB);
  const made = overGround ? speed : speedOver(own, wind?.u ?? 0, wind?.v ?? 0, east, north);
  const input = {
    over,
    ground: ground[1],
    floor: heights.floor,
    top,
    wind,
    tailwind,
    isStuck: made === 0,
    airspace: zoneOn(piece, i, ground, heights, way) ?? (hasAllZones ? null : undefined),
    isFinalGlide: i > last - FINAL_STRETCHES,
    landing: i === last ? groundAt(to) : null
  };
  return { ...place, air, top, wind, tailwind, speed: made || SLOWEST, ...judge(input, limits) };
}

export function flyRoute(points: readonly Pos[], start: number, options: RouteOptions, country: Country): Flight {
  const { launch } = options;
  const pieces = points.slice(1).flatMap((to, i) => piecesOf(points[i]!, to, i + 1));
  const way = { ...country, options, zones: options.zones.filter(isRestrictive), last: pieces.length - 1 };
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
  const places = [{ ...launch, middle: points[0]!, metres: 0, length: 0 }, ...stretches];
  const worst = worstOf(places);
  const { verdict, soft } = settle(places);
  const reason = worst?.reason ?? null;
  const ends = [country.groundAt(points[0]!), country.groundAt(points.at(-1)!)] as const;
  return { stretches, times, metres, ends, verdict, reason, soft, worst };
}
