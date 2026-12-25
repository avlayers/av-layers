/** What stands in the way on a stretch of a route: what counts for anybody in the air, and what only counts on the way. */
import { by } from '@av/sky/math';
import { isClosed, isCrossed, isUnder, meetsGround, roomOver, type AirZone } from '../airspace.ts';
import { airChecks, zoneCheck, type AirAt } from '../call/air.ts';
import { care, FINE, no, settle, unknown, type Judgement, type Settled } from '../call/judge.ts';
import { landingCheck } from '../call/wind.ts';
import { windOnLanding, type Blow } from '../facts.ts';
import type { Pos } from '../geo.ts';
import { kmh, type Limits } from '../limits.ts';

/** The air over one point of a route at one hour, and the ground there. */
export interface RouteAir extends AirAt {
  /** m above the sea */
  readonly ground: number;
}

/** Wings turn back to lift at this height over the ground, and leave it a little under its top, m. */
const LOW = 200;
const UNDER_TOP = 100;
/** Working height that has to be left free of airspace, m. */
const ROOM = 320;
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
/** Of several zones a closed one is named before all others. */
const worstZone = (zones: readonly AirZone[]): AirZone | null => zones.find(isClosed) ?? zones[0] ?? null;
/** The zone that leaves too little of the working height on the way from one place to the next. */
export function zoneBetween(from: Pos, to: Pos, ground: number, top: number, zones: readonly AirZone[]) {
  const low = ground + LOW;
  const high = Math.max(top - UNDER_TOP, low + 100);
  const met = zones.filter(zone => {
    const [floor, ceiling] = roomOver(zone, ground);
    return floor < high && ceiling > low && isCrossed(zone, from, to);
  });
  const free = freeIn(
    [low, high],
    met.map(zone => roomOver(zone, ground))
  );
  return free < ROOM ? worstZone(met) : null;
}
/** The zone one takes off or lands in. */
export const zoneOnGround = (at: Pos, ground: number, zones: readonly AirZone[]): AirZone | null =>
  worstZone(zones.filter(zone => meetsGround(zone, ground) && isUnder(zone, at)));

/** Wind against the line that costs time, m/s. */
const HEADWIND = kmh(13);
/** Climbs that hardly carry a flight on, and that do not carry it at all, m/s. */
const WEAK = 0.5;
const NONE = 0.25;
/** Lift that ends this close over the ground leaves little room to climb, and none, m. */
const TIGHT = 500;
const CLOSED = 150;
/** Lift that carries a flight on, up to a ceiling high enough over the ground. */
function liftCheck(climb: number | null, room: number | null): Judgement {
  if (climb === null) return unknown('missing');
  if (climb < WEAK) return climb < NONE ? no('no-lift') : care('no-lift');
  if (room === null) return unknown('missing');
  if (room >= TIGHT) return FINE;
  return room < CLOSED ? no('low-top') : care('low-top');
}

/** What is judged about a stretch. */
interface Flown {
  readonly over: RouteAir;
  readonly wind: Blow | null;
  /** How much of the wind pushes along the line, m/s. */
  readonly push: number;
  /** undefined while not all airspace is known. */
  readonly zone: AirZone | null | undefined;
  /** Top of the lift, m above the sea. */
  readonly top: number | null;
  /** The glide in to land needs no lift. */
  readonly isGlideIn: boolean;
  /** Ground of the landing the stretch ends on, m above the sea; null before the last one. */
  readonly landing: number | null;
}
export function judge({ over, wind, push, zone, top, isGlideIn, landing }: Flown, limits: Limits): Settled {
  const { ground } = over;
  const { hour } = over.air;
  const checks = [
    ...airChecks(over, ground + LOW, wind, limits),
    zoneCheck(zone),
    push < -HEADWIND ? care('headwind') : FINE,
    isGlideIn ? FINE : liftCheck(hour.lift.climb, top === null ? null : top - ground),
    landing === null ? FINE : landingCheck(windOnLanding(hour, landing)?.speed ?? null, limits)
  ];
  return settle(checks, hour.rough);
}
