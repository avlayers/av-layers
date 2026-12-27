/** The verdict of a glide: its start, its heights, and the airspace and the weather on the way and at the goal. */
import { windAt } from '@av/sky';
import { isClosed, isPassed, isRestrictive, type AirZone } from '../airspace.ts';
import { airChecks, goalChecks } from '../call/checks.ts';
import { decisive, FINE, MISSING, settle, type Settled } from '../call/judge.ts';
import { zoneCheck } from '../call/zone.ts';
import type { AirAt } from '../facts.ts';
import type { Pos } from '../geo.ts';
import type { Limits } from '../limits.ts';
import { heightCheck, type Glide, type GlideStep } from './glide.ts';

/** An airspace, and where the wing is first inside of it, m from the start. */
interface Entered<Z> {
  readonly zone: Z;
  readonly metres: number;
}
/** The airspace on the path and below the goal: the first closed zone, or else the first zone that restricts a pilot. */
export function zoneOnWay<Z extends AirZone>({ steps }: Glide, zones: readonly Z[]): Entered<Z> | null {
  const pieces = steps.slice(1).map(({ at, z, ground, metres }, i) => {
    const before = steps[i]!;
    const isLast = i === steps.length - 2;
    const heights = [isLast ? ground : z, before.z] as const;
    return { from: before.at, to: at, ground: [ground, ground] as const, heights, metres };
  });
  const first = (some: readonly Z[]): Entered<Z> | null => {
    for (const piece of pieces) {
      const zone = some.find(one => isPassed(one, piece));
      if (zone) return { zone, metres: piece.metres };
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
  if (!over) return settle([MISSING]);
  const { hour } = over.air;
  /* airspace is checked on the whole path */
  return settle(airChecks({ at: over, z, wind: windAt(hour, z), airspace: null, limits }), hour.rough);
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
export interface GlideCall<Z> extends Settled {
  /** The airspace on the path. */
  readonly zone: Z | null;
  /** Where the reason is, m from the start. Null at the start itself, and if it is not at one place. */
  readonly metres: number | null;
}
/** The verdict of a glide. Without a path the goal is out of reach. */
export function glideCall<Z extends AirZone>(
  glide: Glide | null,
  { airAt, goalHeight, zones, hasAllZones, start }: GlideInput<Z>,
  limits: Limits
): GlideCall<Z> {
  const heights = heightCheck(glide, goalHeight);
  if (!glide || heights.verdict === 'no') return { ...settle([start, heights]), zone: null, metres: null };
  const stops = stopsOn(glide).map(step => ({ step, over: airAt(step.at, step.minutes) }));
  const { step: goal, over: air } = stops.at(-1)!;
  const met = zoneOnWay(glide, zones);
  const wherever = [start, heights, glide.hasWind ? FINE : MISSING];
  const parts = [
    ...wherever.map(part => ({ ...part, metres: null })),
    { ...zoneCheck(met?.zone ?? (hasAllZones ? null : undefined)), metres: met?.metres ?? null },
    ...stops.map(({ step, over }) => ({ ...weatherAt(step, over, limits), metres: step.metres })),
    ...(air ? goalChecks(air, goal.ground, limits) : []).map(part => ({ ...part, metres: goal.metres }))
  ];
  return { ...settle(parts), zone: met?.zone ?? null, metres: decisive(parts)?.metres ?? null };
}
