/** Flies a route in time. Every kilometre is checked at the hour it is flown. */
import { rises, windAt, type Air, type Wind } from '@av/sky';
import { clamp } from '@av/sky/math';
import { isCrossed, isPassed, isRestrictive, worstZone, zoneOnGround, zoneOver, type AirZone } from '../airspace.ts';
import { decisive, MISSING, settle, type Settled } from '../call/judge.ts';
import type { Country } from '../country.ts';
import { SLOWEST, speedOver } from '../drift.ts';
import type { AirAt } from '../facts.ts';
import { between, type Pos } from '../geo.ts';
import { loss, type Wing } from '../glide/search.ts';
import type { Limits } from '../limits.ts';
import { avoid, NO_LIMITS, roomBelow } from './avoid.ts';
import {
  AT_START,
  climbTo,
  flyingHeights,
  heightOn,
  heightsNeeded,
  meanHeight,
  passagesOn,
  SAME,
  wayOf,
  type FlyingHeights,
  type Passage,
  type Way
} from './heights.ts';
import { judge, landingCall } from './judge.ts';
import { extentOf, groundsOn, piecesAlong, type Piece } from './pieces.ts';

export { LOW, meanHeight, SAME, type Way } from './heights.ts';
export { isHeadwind } from './judge.ts';

/** A part of the route that can decide the result: a stretch, or the start with a length of 0. */
export interface RoutePart extends Settled {
  readonly middle: Pos;
  /** Distance of its beginning from the start, and its length, m. The stretches of a leg are equal, those of two legs are not. */
  readonly metres: number;
  readonly length: number;
  /** The airspace that it goes through, or starts or lands in. */
  readonly zone: AirZone | null;
  /** Weather at arrival on the last stretch, and whether it decides that stretch. */
  readonly landing?: { readonly air: Air | null; readonly decides: boolean };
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
  /** The greatest height below airspace and the least height above it, m above the sea; infinite without any. */
  readonly lid: number;
  readonly base: number;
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
  /** The air at the start at launch time `times[0]`, before any climb-out dwell. */
  readonly launchAir: Air | null;
  /** The heights of a flight along the route. */
  readonly way: Way;
  /** The part of the route that decides the result: a stretch, or the launch. */
  readonly worst: RoutePart | null;
}
export interface RouteOptions {
  /** Mean speed, m/s: in still air, or over the ground with `overGround`. */
  readonly speed: number;
  readonly overGround: boolean;
  /** Per-leg achieved ground speeds from an XC schedule, m/s (length = legs). Applied only when `overGround` is true. */
  readonly legSpeeds?: readonly number[] | undefined;
  /** Stationary thermal climb-out dwell at launch before Leg 1 cruise begins, s. */
  readonly launchDwellS?: number | undefined;
  /** Full speed-bar wing polar of the scheduled XC class (with realistic full-bar sink), used when penetrating headwinds. */
  readonly polarWing?: Wing | undefined;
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
function progressOn(
  piece: Piece,
  u: number,
  v: number,
  {
    speed,
    overGround,
    legSpeeds,
    polarWing,
    wing
  }: Pick<RouteOptions, 'speed' | 'overGround' | 'legSpeeds' | 'polarWing' | 'wing'>
): { readonly made: number; readonly sinks: number; readonly isStuck: boolean } {
  const { leg, length, east, north } = piece;
  const rawLeg = overGround ? legSpeeds?.[leg - 1] : undefined;
  const scheduled = rawLeg !== undefined && Number.isFinite(rawLeg) && rawLeg > 0 ? rawLeg : undefined;
  const made = scheduled ?? (overGround ? speed : speedOver(speed, u, v, east, north));
  const trimLoss = loss(wing, u, v, east, north);
  const barLoss = polarWing ? loss(polarWing, u, v, east, north) : Infinity;
  const sinks = length * Math.min(trimLoss, barLoss);
  const isStuck = made === 0 || !Number.isFinite(sinks);
  return { made, sinks, isStuck };
}
type PathOptions = RouteOptions & { readonly below?: ReadonlySet<AirZone> };
function flyPiece(
  piece: Piece,
  { t, metres, arriving: before }: State,
  { airAt, groundAt }: Country,
  options: PathOptions
): InFlight {
  const { from, to, middle, leg, length, east, north } = piece;
  const grounds = groundsOn(piece, groundAt);
  const extent = grounds && extentOf(grounds);
  const ground = extent && extent[1];
  const over = airAt(middle, t);
  const air = over?.air ?? null;
  const top = air?.lift?.top ?? null;
  const { heights, ...airspace } = extent
    ? avoid(
        piece,
        extent,
        flyingHeights(extent[1], top, before, length / options.wing.ratio),
        options.zones,
        options.below
      )
    : { ...NO_LIMITS, heights: null };
  const wind = air && heights && windAt(air.hour, meanHeight(heights));
  const [u, v] = wind ? [wind.u, wind.v] : [0, 0];
  const { made, sinks, isStuck } = progressOn(piece, u, v, options);
  return {
    ...{ from, to, middle, leg, length, metres, t, speed: made || SLOWEST },
    ...{ air, ground, top, heights, ...airspace, wind, tailwind: u * east + v * north },
    ...{ sinks, over, grounds, arriving: Math.min(before, airspace.lid), isStuck }
  };
}
/** The time at a share of a piece. */
const timeIn = ({ t, length, speed }: Pick<Flown, 't' | 'length' | 'speed'>, share: number): number =>
  t + (share * length) / speed / 3600;
/** Flies all pieces one after the other. */
function flyPieces(pieces: readonly Piece[], start: State, country: Country, options: PathOptions) {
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

/** The place of a piece in the route. */
interface Place extends Passage {
  /** It begins at the start, and ends at the landing. */
  readonly isFirst: boolean;
  readonly isLast: boolean;
  /** The least height at its beginning from which the landing is in reach. */
  readonly needs: number;
}
/** The worst zone at the start and the landing, in a climb and on a glide, or the one that leaves too little height. */
function zoneOn(
  { from, to, zone }: Pick<InFlight, 'from' | 'to' | 'zone'>,
  grounds: readonly number[],
  { isFirst, isLast, comes, climbs, ends }: Place,
  zones: readonly AirZone[]
): AirZone | null {
  const glide = {
    from,
    to,
    ground: extentOf(grounds),
    heights: [Math.min(climbs, ends), Math.max(climbs, ends)]
  } as const;
  const met = [
    zone,
    isFirst ? zoneOnGround(from, grounds[0]!, zones) : null,
    isLast ? zoneOnGround(to, grounds.at(-1)!, zones) : null,
    climbs > comes ? zoneOver(from, grounds[0]!, [comes, climbs], zones) : null,
    ...zones.filter(one => isPassed(one, glide))
  ];
  return worstZone(met.filter(one => one !== null));
}
const NOTHING = { air: null, top: null, wind: null, tailwind: 0, zone: null, ...MISSING, soft: true };
/** The verdict of a piece. */
function judged(
  { over, grounds, zone, arriving, isStuck, ...flown }: InFlight,
  place: Place,
  { zones, hasAllZones, limits }: Pick<RouteOptions, 'zones' | 'hasAllZones' | 'limits'>
): Stretch {
  const { heights, ground, top, wind, tailwind } = flown;
  if (!over || !grounds || !heights || ground === null) return { ...flown, ...NOTHING };
  const met = zoneOn({ ...flown, zone }, grounds, place, zones);
  const input = {
    ...{ over, ground, top, wind, tailwind, isStuck },
    heights: extentOf([place.comes, place.climbs, place.ends]),
    airspace: met ?? (hasAllZones ? null : undefined),
    isLastGlide: arriving >= place.needs
  };
  return { ...flown, zone: met, ...judge(input, limits) };
}

/** The least height for the landing, piece by piece. Airspace over the landing itself cannot be passed above. */
function needsOf(flown: readonly InFlight[], landing: number | null, zones: readonly AirZone[]): readonly number[] {
  const zone = landing === null ? null : zoneOnGround(flown.at(-1)!.to, landing, zones);
  const before = zone ? flown.findLastIndex(({ from, to }) => !isCrossed(zone, from, to)) : flown.length;
  const pieces = flown.map((one, i) => (i <= before ? one : { ...one, base: -Infinity }));
  return heightsNeeded(pieces, landing);
}

function trace(pieces: readonly Piece[], first: State, ends: Flight['ends'], country: Country, options: PathOptions) {
  const { flown, landing } = flyPieces(pieces, first, country, options);
  const needs = needsOf(flown, ends[1], options.zones);
  const passages = passagesOn(
    flown.map((one, i) => ({ ...one, needs: needs[i]! })),
    ends
  );
  const stretches = flown.map((one, i) => {
    const place = { ...passages[i]!, isFirst: i === 0, isLast: i === flown.length - 1, needs: needs[i]! };
    const part = judged(one, place, options);
    if (!place.isLast) return part;
    const at = country.airAt(one.to, landing.t);
    const goal = landingCall(at, place.ends, ends[1], options.limits);
    const calls = [part, goal];
    return { ...part, ...settle(calls), landing: { air: at?.air ?? null, decides: decisive(calls) === goal } };
  });
  return { stretches, passages, landing };
}

type Trace = ReturnType<typeof trace>;
/** A drawing can follow the terrain floor. A lower route must actually make every glide. */
function fits(lower: Trace, original: Trace, below: ReadonlySet<AirZone>): boolean {
  // Sink is summed backwards for the allowed height, then subtracted forwards during the glide.
  const roundingM = 1e-6;
  for (const [i, part] of lower.stretches.entries()) {
    if (!part.wind || part.verdict === 'no' || part.verdict === 'unknown') return false;
    if (part.zone && (below.has(part.zone) || part.zone !== original.stretches[i]!.zone)) return false;
    const { comes, climbs, ends } = lower.passages[i]!;
    if (climbs < comes - roundingM || climbs > part.lid + roundingM || ends > climbs - part.sinks + roundingM)
      return false;
    if (climbs > comes + roundingM && (!rises(part.air?.hour.lift.climb) || climbs > climbTo(part.top) + roundingM))
      return false;
  }
  return true;
}

export function flyRoute(points: readonly Pos[], start: number, options: RouteOptions, country: Country): Flight {
  const ends = [country.groundAt(points[0]!), country.groundAt(points.at(-1)!)] as const;
  const dwellS =
    options.overGround && Number.isFinite(options.launchDwellS) && options.launchDwellS! > 0
      ? options.launchDwellS!
      : 0;
  const first = { t: start + dwellS / 3600, metres: 0, arriving: (ends[0] ?? 0) + AT_START };
  const pieces = piecesAlong(points);
  const own = { ...options, zones: options.zones.filter(isRestrictive) };
  let path = trace(pieces, first, ends, country, own);
  // A wider band above a shelf can require climbing or landing through it.
  if (own.zones.length) {
    const below = new Set<AirZone>();
    for (const { zone, base, ground } of path.stretches) {
      if (zone && Number.isFinite(base) && ground !== null && roomBelow(zone, ground)) below.add(zone);
    }
    if (below.size) {
      const lower = trace(pieces, first, ends, country, { ...own, below });
      if (fits(lower, path, below)) path = lower;
    }
  }
  const { stretches, passages, landing } = path;
  const launchAir = dwellS > 0 ? (country.airAt(points[0]!, start)?.air ?? null) : (stretches[0]?.air ?? null);
  const places = [{ ...options.launch, middle: points[0]!, metres: 0, length: 0, zone: null }, ...stretches];
  const worst = worstOf(places);
  const { verdict, soft } = settle(places);
  const turns = stretches.filter(({ leg }, i) => leg !== stretches[i - 1]?.leg);
  return {
    stretches,
    times: [start, ...turns.slice(1).map(({ t }) => t), landing.t],
    metres: landing.metres,
    ends,
    launchAir,
    way: wayOf(stretches, passages),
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
export function passingAt({ stretches, way, times, launchAir }: Flight, metres: number): Passing {
  const stretch = stretches.find(one => metres <= one.metres + one.length) ?? stretches.at(-1)!;
  /* At launch, show launch departure time and pre-dwell launch weather. */
  if (metres <= 0 && stretch === stretches[0]) {
    const z = way[0]![1];
    return {
      stretch: { ...stretch, air: launchAir, wind: launchAir && windAt(launchAir.hour, z) },
      at: stretch.from,
      t: times[0]!,
      z: launchAir && z
    };
  }
  /* The marker is rounded to a metre. At the goal show the weather at arrival. */
  if (stretch.landing && metres >= stretch.metres + stretch.length - SAME) {
    const { air } = stretch.landing;
    const z = way.at(-1)![1];
    return {
      stretch: { ...stretch, air, wind: air && windAt(air.hour, z) },
      at: stretch.to,
      t: timeIn(stretch, 1),
      z: air && z
    };
  }
  const share = clamp((metres - stretch.metres) / stretch.length);
  return {
    stretch,
    at: between(stretch.from, stretch.to, share),
    t: timeIn(stretch, share),
    z: stretch.air && heightOn(way, metres)
  };
}
