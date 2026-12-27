/** A glide to a goal: what is known about its path, and the verdict of its heights. */
import { clamp, mix } from '@av/sky/math';
import { care, FINE, no, type Judgement, type Known } from '../call/judge.ts';
import type { Pos } from '../geo.ts';
import { CLEARANCE } from './search.ts';

export interface GlideStep {
  readonly metres: number;
  /** Since the start. */
  readonly minutes: number;
  readonly z: number;
  readonly ground: number;
  readonly at: Pos;
}
export interface Glide {
  /** Nothing is in the way. */
  readonly ok: boolean;
  /** The search found the path. Otherwise it is the straight line to a goal out of range. */
  readonly isFound: boolean;
  /** Corners of the path, start first. */
  readonly path: readonly Pos[];
  readonly steps: readonly GlideStep[];
  /** Distance where the wing can make no further progress, m. Later steps only describe the terrain. */
  readonly stoppedAt: number | null;
  /** Height above the ground on arrival; negative if the glide is too short, -Infinity without progress. */
  readonly arrivalHeight: number;
  readonly metres: number;
  readonly minutes: number;
  /** The glide ratio that the goal needs, and the one of the wing in this air. */
  readonly neededRatio: number;
  readonly wingRatio: number;
  /** Mean tailwind, m/s. */
  readonly tailwind: number;
  /** The wind is known on the whole path. */
  readonly hasWind: boolean;
  /** The lowest place between the launch and the approach to the goal. */
  readonly lowest: { readonly height: number; readonly metres: number; readonly at: Pos } | null;
  readonly contact: { readonly metres: number; readonly at: Pos } | null;
}

/** The steps until the glide meets the ground. A step up to `grazes` m below it still counts, because pictures have a coarser ground. */
export const flownSteps = ({ steps, contact, stoppedAt }: Glide, grazes: number): readonly GlideStep[] =>
  steps.filter(
    ({ z, ground, metres }) =>
      z > ground - grazes && metres <= (stoppedAt ?? Infinity) && (!contact || metres <= contact.metres)
  );

interface Gliding extends GlideStep {
  /** Over the ground, m/s. */
  readonly speed: number;
}
/** The wing at a distance from the start. */
export function glidingAt({ steps, stoppedAt }: Pick<Glide, 'steps' | 'stoppedAt'>, metres: number): Gliding {
  if (stoppedAt !== null && metres >= stoppedAt) return { ...steps.find(step => step.metres === stoppedAt)!, speed: 0 };
  const next = steps.findIndex((step, i) => i > 0 && step.metres >= metres);
  const i = next < 0 ? steps.length - 1 : next;
  const [a, b] = [steps[i - 1]!, steps[i]!];
  const share = clamp((metres - a.metres) / (b.metres - a.metres || 1));
  const between = (read: (step: GlideStep) => number): number => mix(read(a), read(b), share);
  return {
    metres: between(step => step.metres),
    minutes: between(step => step.minutes),
    z: between(step => step.z),
    ground: between(step => step.ground),
    at: [between(step => step.at[0]), between(step => step.at[1])],
    speed: (b.metres - a.metres) / ((b.minutes - a.minutes) * 60 || 1)
  };
}

/** Passes a ridge below the least height. */
export const isLow = ({ lowest }: Pick<Glide, 'lowest'>): boolean => lowest !== null && lowest.height < CLEARANCE;
/** Height above the wanted one at the goal that is enough, m. */
const TO_SPARE = 100;
/** The height at the goal and on the way there. */
export function heightCheck(glide: Glide | null, goalHeight: number): Judgement {
  if (glide && glide.stoppedAt !== null) return no('slow-ground');
  if (!glide || glide.arrivalHeight < goalHeight) return no('too-low');
  if (!glide.ok) return no('terrain');
  return isLow(glide) || glide.arrivalHeight < goalHeight + TO_SPARE ? care('just') : FINE;
}
/** The verdict of a glide by its heights alone. */
export const arrivalVerdict = (glide: Glide | null, goalHeight: number): Known =>
  heightCheck(glide, goalHeight).verdict as Known;
