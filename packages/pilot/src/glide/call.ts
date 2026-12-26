/** The verdict of a glide: its start, its heights, and the airspace and the weather on the way and at the landing. */
import { isClosed, isCrossed, isRestrictive, limitsOver, type AirZone } from '../airspace.ts';
import { airChecks, landingChecks } from '../call/checks.ts';
import { FINE, settle, unknown, type Settled } from '../call/judge.ts';
import { zoneCheck } from '../call/zone.ts';
import { windOver, type AirAt } from '../facts.ts';
import type { Pos } from '../geo.ts';
import type { Limits } from '../limits.ts';
import { heightCheck, type Glide, type GlideStep } from './glide.ts';

/** The airspace on the path and below the goal: the first closed zone, or else the first zone that restricts a pilot. */
export function zoneOnWay<Z extends AirZone>({ steps }: Glide, zones: readonly Z[]): Z | null {
  const pieces = steps.slice(1).map((step, i) => {
    const before = steps[i]!;
    const isLast = i === steps.length - 2;
    return { from: before.at, to: step.at, ground: step.ground, low: isLast ? step.ground : step.z, high: before.z };
  });
  const first = (some: readonly Z[]): Z | null => {
    for (const { from, to, ground, low, high } of pieces) {
      const met = some.find(zone => {
        const [bottom, top] = limitsOver(zone, ground);
        return bottom <= high && top > low && isCrossed(zone, from, to);
      });
      if (met) return met;
    }
    return null;
  };
  return first(zones.filter(isClosed)) ?? first(zones.filter(isRestrictive));
}

/** The air over a place, this long after the start. Null if it is not known. */
type AirOnWay = (at: Pos, minutes: number) => AirAt | null;
/** Length of a piece of the path with one air, m. */
const PIECE = 900;
/** The steps in the middle of equal pieces of a path, and the last one. */
function stopsOn({ steps, metres }: Glide): readonly GlideStep[] {
  const count = Math.max(1, Math.ceil(metres / PIECE));
  const middles = Array.from({ length: count }, (_, i) =>
    steps.find(step => step.metres >= ((i + 0.5) * metres) / count)!
  );
  return [...middles, steps.at(-1)!];
}
function weatherAt({ z }: GlideStep, over: AirAt | null, limits: Limits): Settled {
  if (!over) return settle([unknown('missing')]);
  const { hour } = over.air;
  /* airspace is checked on the whole path */
  return settle(airChecks({ at: over, z, wind: windOver(hour, z), airspace: null, limits }), hour.rough);
}

interface GlideInput<Z extends AirZone> {
  readonly airAt: AirOnWay;
  /** Least height at the goal, m above the ground. */
  readonly goalHeight: number;
  readonly zones: readonly Z[];
  /** False while airspace is still loading. */
  readonly hasAllZones: boolean;
  /** The verdict of the start. */
  readonly start: Settled;
}
/** The verdict of a glide, and the airspace on its path. Without a path the goal is out of reach. */
export function glideCall<Z extends AirZone>(
  glide: Glide | null,
  { airAt, goalHeight, zones, hasAllZones, start }: GlideInput<Z>,
  limits: Limits
): Settled & { readonly zone: Z | null } {
  const heights = heightCheck(glide, goalHeight);
  if (!glide || heights.verdict === 'no') return { ...settle([start, heights]), zone: null };
  const stops = stopsOn(glide).map(step => ({ step, over: airAt(step.at, step.minutes) }));
  const { step: goal, over: air } = stops.at(-1)!;
  const zone = zoneOnWay(glide, zones);
  const parts = [
    start,
    heights,
    zoneCheck(zone ?? (hasAllZones ? null : undefined)),
    glide.hasWind ? FINE : unknown('missing'),
    ...stops.map(({ step, over }) => weatherAt(step, over, limits)),
    ...(air ? landingChecks(air, goal.ground, limits) : [])
  ];
  return { ...settle(parts), zone };
}
