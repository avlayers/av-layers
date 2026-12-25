import { isFlyable } from '@av/pilot';
import { liftInk, rises } from '@av/sky';
import { Chevrons } from '@av/ui';
import { isDark } from '../core/state.ts';
import type { Look } from '../core/world.ts';

/** Climbs of a launch that is on, m/s. */
export const liftOf = ({ call, facts }: Look): number | null =>
  rises(facts?.climb) && isFlyable(call.verdict) ? facts!.climb : null;
/** How strong they are. */
export function Lift({ look, size }: { readonly look: Look; readonly size: number }) {
  const climb = liftOf(look);
  return climb === null ? null : <Chevrons climb={climb} size={size} color={liftInk(climb, isDark())} />;
}
