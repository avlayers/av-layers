/** Flies a route in time. Every kilometre is checked at the hour it is flown. */
import { windAt, type Air, type Wind } from '@av/sky';
import { clamp } from '@av/sky/math';
import { isRestrictive, worstZone, zoneOnGround, type AirZone } from '../airspace.ts';
import { decisive, MISSING, settle, type Settled } from '../call/judge.ts';
import type { Country } from '../country.ts';
import { SLOWEST, speedOver } from '../drift.ts';
import type { AirAt } from '../facts.ts';
import type { Pos } from '../geo.ts';
import { loss, type Wing } from '../glide/search.ts';
import type { Limits } from '../limits.ts';
import { avoid } from './avoid.ts';
import {
  AT_START,
  climbTo,
  flownWay,
  flyingHeights,
  heightOn,
  heightsNeeded,
  meanHeight,
  type FlyingHeights,
  type Way
} from './heights.ts';
import { judge } from './judge.ts';
import { between, groundsOn, piecesAlong, type Piece } from './pieces.ts';

export { LOW, meanHeight, SAME, type Way } from './heights.ts';
export { isHeadwind } from './judge.ts';

/** A part of the route that can decide the result: a stretch, or the start with a length of 0. */
interface RoutePart extends Settled {
  readonly middle: Pos;
  /** Distance of its beginning from the start, and its length, m. The stretches of a leg are equal, those of two legs are not. */
  readonly metres: number;
  readonly length: number;
  /** The airspace that it goes through, or starts or lands in. */
  readonly zone: AirZone | null;
}
/** A piece as it is flown. */
interface Flown extends Omit<Piece, 'east' | 'north'> {
  /** Distance of its beginning from the start, m. */
  readonly metres: number;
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
  /** The greatest height below airspace, m above the sea; Infinity without any. */
  readonly lid: number;
  /** Height that the wing loses without a climb, m. */
  readonly sinks: number;
  /** Wind at flying height, and its component along the route, m/s. */
  readonly wind: Wind | null;
  readonly tailwind: number;
}
interface Stretch extends Flown, RoutePart {}
export interface Flight extends Settled {
  readonly stretches: readonly Stretch[];
  /** Time at each turnpoint, including the start. */
  readonly times: readonly number[];
  readonly metres: number;
  /** Height of the ground at the start and at the end, m above the sea; null if it is not known. */
  readonly ends: readonly [start: number | null, end: number | null];
  /** The heights of a flight along the route. */
  readonly way: Way;
  /** The part of the route that decides the result: a stretch, or the launch. */
  readonly worst: RoutePart | null;
}
export interface RouteOptions {
  /** Mean speed, m/s: in still air, or over the ground with `overGround`. */
  readonly speed: number;
  readonly overGround: boolean;
  /** For the glides between the climbs. */
  readonly wing: Wing;
  readonly limits: Limits;
  readonly zones: readonly AirZone[];
  /** False while airspace is still loading. */
  readonly hasAllZones: boolean;
  /** The verdict of the place where it starts. */
  readonly launch: Settled;
}

/** The first `no` or unknown stretch decides. Otherwise the strongest warning on the route does. */
const worstOf = (places: readonly RoutePart[]): RoutePart | null =>
  places.find(({ verdict }) => verdict === 'no') ??
  places.find(({ verdict }) => verdict === 'unknown') ??
  decisive(places);

/** A piece in flight, with what only its checks need. */
interface InFlight extends Flown {
  readonly over: AirAt | null;
  /** Heights of the ground from its beginning to its end; null if they are not known. */
  readonly grounds: readonly number[] | null;
  /** The zone that leaves the wing too little height. */
  readonly zone: AirZone | null;
  /** The greatest height with which the wing can come here, m above the sea. */
  readonly arriving: number;
  /** The wind is too strong for any progress. */
  readonly isStuck: boolean;
}
/** The state of the wing between two pieces. */
type State = Pick<InFlight, 't' | 'metres' | 'arriving'>;
/** Over ground that is not known. */
const NO_HEIGHTS = { heights: null, lid: Infinity, zone: null };
function flyPiece(
  piece: Piece,
  { t, metres, arriving: before }: State,
  { airAt, groundAt }: Country,
  { speed, overGround, wing, zones }: RouteOptions
): InFlight {
  const { from, to, middle, leg, length, east, north } = piece;
  const grounds = groundsOn(piece, groundAt);
  const ground = grounds && Math.max(...grounds);
  const over = airAt(middle, t);
  const air = over?.air ?? null;
  const top = air?.lift?.top ?? null;
  const { heights, lid, zone } = grounds
    ? avoid(piece, grounds, flyingHeights(ground!, top, before, length / wing.ratio), zones)
    : NO_HEIGHTS;
  const wind = air && heights && windAt(air.hour, meanHeight(heights));
  const [u, v] = wind ? [wind.u, wind.v] : [0, 0];
  const made = overGround ? speed : speedOver(speed, u, v, east, north);
  return {
    ...{ from, to, middle, leg, length, metres, t, speed: made || SLOWEST },
    ...{ air, ground, top, heights, lid, wind, tailwind: u * east + v * north },
    sinks: length * loss(wing, u, v, east, north),
    ...{ over, grounds, zone, arriving: Math.min(before, lid), isStuck: made === 0 }
  };
}
/** The time at a share of a piece. */
const timeIn = ({ t, length, speed }: Pick<Flown, 't' | 'length' | 'speed'>, share: number): number =>
  t + (share * length) / speed / 3600;
/** Flies all pieces one after the other. */
function flyPieces(pieces: readonly Piece[], start: State, country: Country, options: RouteOptions) {
  let state = start;
  const flown = pieces.map((piece): InFlight => {
    const now = flyPiece(piece, state, country, options);
    state = {
      t: timeIn(now, 1),
      metres: now.metres + now.length,
      arriving: Math.max(now.arriving, Math.min(climbTo(now.top), now.lid)) - now.sinks
    };
    return now;
  });
  return { flown, landing: state };
}

/** Whether a piece begins at the start, and ends at the landing. */
interface Ends {
  readonly first: boolean;
  readonly last: boolean;
}
/** The worst zone at the start, on the way or at the landing. */
function zoneOn(
  { from, to, zone }: Pick<InFlight, 'from' | 'to' | 'zone'>,
  grounds: readonly number[],
  is: Ends,
  zones: readonly AirZone[]
): AirZone | null {
  const met = [
    is.first ? zoneOnGround(from, grounds[0]!, zones) : null,
    is.last ? zoneOnGround(to, grounds.at(-1)!, zones) : null,
    zone
  ];
  return worstZone(met.filter(one => one !== null));
}
const NOTHING = { air: null, top: null, wind: null, tailwind: 0, zone: null, ...MISSING, soft: true };
/** The verdict of a piece. `needs` is the least height at its beginning from which the landing is in reach. */
function judged(
  { over, grounds, zone, arriving, isStuck, ...flown }: InFlight,
  needs: number,
  is: Ends,
  { zones, hasAllZones, limits }: Pick<RouteOptions, 'zones' | 'hasAllZones' | 'limits'>
): Stretch {
  const { heights, ground, top, wind, tailwind } = flown;
  if (!over || !grounds || !heights || ground === null) return { ...flown, ...NOTHING };
  const met = zoneOn({ ...flown, zone }, grounds, is, zones);
  const input = {
    ...{ over, ground, floor: heights.floor, top, wind, tailwind, isStuck },
    airspace: met ?? (hasAllZones ? null : undefined),
    isLastGlide: arriving >= needs,
    goal: is.last ? grounds.at(-1)! : null
  };
  return { ...flown, zone: met, ...judge(input, limits) };
}

export function flyRoute(points: readonly Pos[], start: number, options: RouteOptions, country: Country): Flight {
  const ends = [country.groundAt(points[0]!), country.groundAt(points.at(-1)!)] as const;
  const first = { t: start, metres: 0, arriving: (ends[0] ?? 0) + AT_START };
  const own = { ...options, zones: options.zones.filter(isRestrictive) };
  const { flown, landing } = flyPieces(piecesAlong(points), first, country, own);
  const needs = heightsNeeded(flown, ends[1]);
  const stretches = flown.map((one, i) =>
    judged(one, needs[i]!, { first: i === 0, last: i === flown.length - 1 }, own)
  );
  const places = [{ ...options.launch, middle: points[0]!, metres: 0, length: 0, zone: null }, ...stretches];
  const worst = worstOf(places);
  const { verdict, soft } = settle(places);
  const turns = flown.filter(({ leg }, i) => leg !== flown[i - 1]?.leg);
  return {
    stretches,
    times: [...turns.map(({ t }) => t), landing.t],
    metres: landing.metres,
    ends,
    way: flownWay(
      flown.map((one, i) => ({ ...one, needs: needs[i]! })),
      landing.metres,
      ends
    ),
    worst,
    verdict,
    reason: worst?.reason ?? null,
    soft
  };
}

/** A place on the way, as the wing passes it. */
interface Passing {
  readonly stretch: Stretch;
  readonly at: Pos;
  readonly t: number;
  /** Height of the wing, m above the sea; null without a forecast. */
  readonly z: number | null;
}
/** The place at a distance from the start, m. */
export function passingAt({ stretches, way }: Flight, metres: number): Passing {
  const stretch = stretches.find(one => metres <= one.metres + one.length) ?? stretches.at(-1)!;
  const share = clamp((metres - stretch.metres) / stretch.length);
  return {
    stretch,
    at: between(stretch.from, stretch.to, share),
    t: timeIn(stretch, share),
    z: stretch.air && heightOn(way, metres)
  };
}
