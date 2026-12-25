/** What stands in the way on a stretch of a route: the same checks as for a launch, and what only counts on the way. */
import type { Air } from '@av/sky';
import { by } from '@av/sky/math';
import { isClosed, isUnder, meetsGround, roomOver, type AirZone } from '../airspace.ts';
import { cloudCheck } from '../call/cloud.ts';
import { warns, type Judgement, type Verdict } from '../call/judge.ts';
import { rainCheck, stormCheck } from '../call/weather.ts';
import type { Pos } from '../geo.ts';
import { kmh, type Limits } from '../limits.ts';

/** Signs and names of what can be wrong on the way, in the order they are named when there is more than one. */
export const ROUTE_REASONS = {
  dark: { icon: 'moon', name: 'Dark' },
  storm: { icon: 'storm', name: 'Thunderstorm' },
  rain: { icon: 'rain', name: 'Rain' },
  cloud: { icon: 'cloud', name: 'Low cloud' },
  wind: { icon: 'sock', name: 'Strong wind' },
  airspace: { icon: 'air', name: 'Airspace' },
  headwind: { icon: 'gust', name: 'Headwind' },
  'no-lift': { icon: 'sink', name: 'No lift' },
  'low-top': { icon: 'top', name: 'Low ceiling' }
} as const satisfies Record<string, { readonly icon: string; readonly name: string }>;
export type RouteReason = keyof typeof ROUTE_REASONS;
export const ORDER = Object.keys(ROUTE_REASONS) as RouteReason[];

/** The air over one point of a route at one hour, and the ground there. */
export interface RouteAir {
  readonly air: Air;
  /** m above the sea */
  readonly ground: number;
  readonly dark: boolean;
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
export const worstZone = (zones: readonly AirZone[]): AirZone | null => zones.find(isClosed) ?? zones[0] ?? null;
/** The zone that leaves too little of the working height. */
export function blocked(at: Pos, ground: number, top: number, zones: readonly AirZone[]): AirZone | null {
  const low = ground + LOW;
  const high = Math.max(top - UNDER_TOP, low + 100);
  const met = zones.filter(zone => {
    const [floor, ceiling] = roomOver(zone, ground);
    return floor < high && ceiling > low && isUnder(zone, at);
  });
  const free = freeIn(
    [low, high],
    met.map(zone => roomOver(zone, ground))
  );
  return free < ROOM ? worstZone(met) : null;
}
/** The zone one takes off or lands in. */
export const onGround = (at: Pos, ground: number, zones: readonly AirZone[]): AirZone | null =>
  worstZone(zones.filter(zone => meetsGround(zone, ground) && isUnder(zone, at)));

/** Wind against the line that costs time, and wind at flying height this far over the limits for launch, m/s. */
const HEADWIND = kmh(13);
const OVER = kmh(8);
const FAR_OVER = kmh(4);
/** Climbs that hardly carry a flight on, and that do not carry it at all, m/s. */
const WEAK = 0.5;
const NONE = 0.25;
/** Lift that ends this close over the ground leaves little room to climb, and none, m. */
const TIGHT = 500;
const CLOSED = 150;
type Problem = readonly [verdict: 'care' | 'no', reason: RouteReason];
const problem = ({ verdict }: Judgement, reason: RouteReason): Problem | null =>
  warns(verdict) ? [verdict, reason] : null;
/** Too little lift to stay up, or a ceiling too low over the ground. */
function liftProblem(climb: number | null, room: number | null): Problem | null {
  if (climb !== null && climb < WEAK) return [climb < NONE ? 'no' : 'care', 'no-lift'];
  if (room === null || room >= TIGHT) return null;
  return [room < CLOSED ? 'no' : 'care', 'low-top'];
}
/** At flying height against the limits of the pilot, and what the forecast itself warns of. */
function windProblem(wind: Flown['wind'], warning: 0 | 1 | 2, limits: Limits): Problem | null {
  const strength = wind ? Math.hypot(...wind) : 0;
  if (warning === 2 || strength > limits.gust + FAR_OVER) return ['no', 'wind'];
  return warning === 1 || strength > limits.wind + OVER ? ['care', 'wind'] : null;
}

/** What is judged about a stretch. */
interface Flown {
  readonly over: RouteAir;
  readonly wind: readonly [east: number, north: number] | null;
  readonly push: number;
  readonly zone: AirZone | null;
  readonly top: number | null;
  /** A glide in to land needs no lift. */
  readonly isLanding: boolean;
}
/** A stretch as good as its worst problem: one that forbids it, else something nobody knows, else what asks for care. */
export function judge(
  flown: Flown,
  limits: Limits
): { readonly verdict: Verdict; readonly reason: RouteReason | null } {
  const { over, wind, push, zone, top, isLanding } = flown;
  const { air, ground, dark } = over;
  const { hour } = air;
  const { climb } = hour.lift;
  const cloud = cloudCheck(air, ground + LOW, 0);
  const problems = [
    dark ? (['no', 'dark'] as const) : null,
    problem(stormCheck(hour), 'storm'),
    problem(rainCheck(hour), 'rain'),
    problem(cloud, 'cloud'),
    windProblem(wind, hour.risks?.wind ?? 0, limits),
    zone && ([isClosed(zone) ? 'no' : 'care', 'airspace'] as const),
    push < -HEADWIND ? (['care', 'headwind'] as const) : null,
    isLanding ? null : liftProblem(climb, top === null ? null : top - ground)
  ].filter(one => one !== null);
  const isLiftKnown = isLanding || (climb !== null && (climb < WEAK || top !== null));
  const isKnown = isLiftKnown && wind !== null && hour.rain !== null && cloud.verdict !== 'unknown';
  const worst = problems.find(([verdict]) => verdict === 'no') ?? (isKnown ? problems[0] : undefined);
  if (worst) return { verdict: worst[0], reason: worst[1] };
  return { verdict: isKnown ? 'ok' : 'unknown', reason: null };
}
