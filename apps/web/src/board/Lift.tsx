import { isFlyable } from '@av/pilot';
import { rises } from '@av/sky';
import type { IconSize } from '@av/tokens';
import { Chevrons } from '@av/ui';
import type { Assessment } from '../core/assessment.ts';

/** Climb rate of a flyable launch, m/s. */
export const liftOf = ({ call, facts }: Assessment): number | null =>
  rises(facts?.climb) && isFlyable(call.verdict) ? facts!.climb : null;
export function Lift({ assessment, size }: { readonly assessment: Assessment; readonly size?: IconSize }) {
  const climb = liftOf(assessment);
  return climb === null ? null : <Chevrons climb={climb} {...(size ? { size } : {})} />;
}
