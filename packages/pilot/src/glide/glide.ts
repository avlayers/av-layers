/** A glide to a goal: what is known about its path, and the verdict of its heights. */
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
  /** Height above the ground on arrival; negative if the glide is too short. */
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
export const flownSteps = ({ steps, contact }: Glide, grazes: number): readonly GlideStep[] =>
  steps.filter(({ z, ground, metres }) => z > ground - grazes && (!contact || metres <= contact.metres));

/** Passes a ridge below the least height. */
export const isLow = ({ lowest }: Pick<Glide, 'lowest'>): boolean => lowest !== null && lowest.height < CLEARANCE;
/** Height above the wanted one at the goal that is enough, m. */
const TO_SPARE = 100;
/** The height at the goal and on the way there. */
export function heightCheck(glide: Glide | null, goalHeight: number): Judgement {
  if (!glide || glide.arrivalHeight < goalHeight) return no('too-low');
  if (!glide.ok) return no('terrain');
  return isLow(glide) || glide.arrivalHeight < goalHeight + TO_SPARE ? care('just') : FINE;
}
/** The verdict of a glide by its heights alone. */
export const arrivalVerdict = (glide: Glide | null, goalHeight: number): Known =>
  heightCheck(glide, goalHeight).verdict as Known;
