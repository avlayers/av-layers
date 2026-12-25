/** Flies a line in time: every kilometre is checked at the hour you get there. */
import { windAt, type Air } from '@av/sky';
import { binds, type AirZone } from '../airspace.ts';
import { deciding, settle, unknown, type Settled } from '../call/judge.ts';
import type { Blow } from '../facts.ts';
import { distance, type Pos } from '../geo.ts';
import { kmh, type Limits } from '../limits.ts';
import { judge, zoneBetween, zoneOnGround, type RouteAir } from './judge.ts';

export type { RouteAir } from './judge.ts';

type RouteAirAt = (at: Pos, t: number) => RouteAir | null;

/** A place on the way that says something about the flight. */
interface Spoken extends Settled {
  readonly middle: Pos;
  /** Metres flown before it. */
  readonly metres: number;
}
interface Stretch extends Spoken {
  readonly from: Pos;
  readonly to: Pos;
  /** Which leg, from 1. */
  readonly leg: number;
  /** Hour it is flown at, and the speed over the ground, m/s. */
  readonly t: number;
  readonly speed: number;
  /** The air over its middle and the ground there; null where one of them is not known. */
  readonly air: Air | null;
  readonly ground: number | null;
  /** Top of the lift one can use, m above the sea; null for none, or where nobody knows. */
  readonly top: number | null;
  /** Wind at flying height, and how much of it pushes along the line, m/s. */
  readonly wind: Blow | null;
  readonly push: number;
  readonly zone: AirZone | null;
}
export interface Flight extends Settled {
  readonly stretches: readonly Stretch[];
  /** Hour at each turnpoint, the start included. */
  readonly times: readonly number[];
  readonly metres: number;
  readonly minutes: number;
  /** The place the answer comes from: a stretch, or the launch at the start. */
  readonly worst: Spoken | null;
}
export interface RouteOptions {
  /** Average speed, m/s: through the air, or over the ground when `overGround`. */
  readonly speed: number;
  readonly overGround: boolean;
  readonly limits: Limits;
  readonly zones: readonly AirZone[];
  /** False while some of the airspace is not here. */
  readonly hasAllZones: boolean;
  /** What the launch says that the line starts from; null where it starts elsewhere. */
  readonly launch: Settled | null;
}

const STRETCH_M = 900;
const SLOWEST = kmh(3);
/** Strong climbs cost less time than weak ones: the share of the average speed a pilot makes, full at 2.25 m/s. */
const paceIn = (climb: number): number => Math.max(0.5, Math.min(1.15, 0.55 + climb * 0.2));
const USUAL_CLIMB = 2;
/** The last stretches are the glide in to the landing. */
const GLIDE_IN = 2;
/** Wind counts this far under the top of the lift, but at least this high over the ground, m. */
const UNDER_TOP = 350;
const OVER_GROUND = 250;

/** One even piece of a leg. */
interface Piece extends Pick<Stretch, 'from' | 'to' | 'middle' | 'leg'> {
  readonly length: number;
  /** The way it runs, a unit vector. */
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

/** The first place that forbids the flight, or that nobody knows, ends it. Of warnings the most telling one is named, wherever it waits. */
const worstOf = (places: readonly Spoken[]): Spoken | null =>
  places.find(({ verdict }) => verdict === 'no') ??
  places.find(({ verdict }) => verdict === 'unknown') ??
  deciding(places);

/** A flight that is under way. */
interface Way {
  readonly options: RouteOptions;
  /** Zones that ask something of a pilot. */
  readonly zones: readonly AirZone[];
  readonly airAt: RouteAirAt;
  /** Number of the last piece, from 0. */
  readonly last: number;
}
const NOTHING = {
  air: null,
  ground: null,
  top: null,
  wind: null,
  push: 0,
  zone: null,
  ...unknown('missing'),
  soft: true
};
function flyPiece(piece: Piece, i: number, { t, metres }: Pick<Stretch, 't' | 'metres'>, way: Way): Stretch {
  const { from, to, middle, leg, east, north } = piece;
  const { airAt, last, zones } = way;
  const { speed, overGround, limits, hasAllZones } = way.options;
  const place = { from, to, middle, leg, metres, t };
  const over = airAt(middle, t);
  if (!over) return { ...place, ...NOTHING, speed: speed * paceIn(USUAL_CLIMB) };
  const { air, ground } = over;
  const groundAt = (at: Pos): number => airAt(at, t)?.ground ?? ground;
  const landing = i === last ? groundAt(to) : null;
  const top = air.lift?.top ?? null;
  const zone =
    (i === 0 ? zoneOnGround(from, groundAt(from), zones) : null) ??
    (landing === null ? null : zoneOnGround(to, landing, zones)) ??
    zoneBetween(from, to, ground, top ?? ground, zones);
  const wind = windAt(air.hour, Math.max(ground + OVER_GROUND, (top ?? ground) - UNDER_TOP));
  const push = wind ? wind.u * east + wind.v * north : 0;
  const isGlideIn = i > last - GLIDE_IN;
  const flown = { over, wind, push, zone: zone ?? (hasAllZones ? null : undefined), top, isGlideIn, landing };
  const own = speed * paceIn(air.hour.lift.climb ?? USUAL_CLIMB) + push;
  const made = { speed: overGround ? speed : Math.max(SLOWEST, own), ...judge(flown, limits) };
  return { ...place, ...made, air, ground, top, wind, push, zone };
}

export function flyRoute(points: readonly Pos[], start: number, options: RouteOptions, airAt: RouteAirAt): Flight {
  const { launch } = options;
  const pieces = points.slice(1).flatMap((to, i) => piecesOf(points[i]!, to, i + 1));
  const way = { options, zones: options.zones.filter(binds), airAt, last: pieces.length - 1 };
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
