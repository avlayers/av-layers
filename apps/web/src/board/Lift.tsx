import { isFlyable } from '@av/pilot';
import { rises } from '@av/sky';
import type { IconSize } from '@av/tokens';
import { Chevrons } from '@av/ui';
import type { Look } from '../core/world.ts';

/** Climb rate of a flyable launch, m/s. */
export const liftOf = ({ call, facts }: Look): number | null =>
  rises(facts?.climb) && isFlyable(call.verdict) ? facts!.climb : null;
export function Lift({ look, size }: { readonly look: Look; readonly size?: IconSize }) {
  const climb = liftOf(look);
  return climb === null ? null : <Chevrons climb={climb} {...(size ? { size } : {})} />;
}
