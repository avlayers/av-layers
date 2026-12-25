import { isFlyable } from '@av/pilot';
import { liftInk, RULES } from '@av/sky';
import { Chevrons } from '@av/ui';
import { isDark } from '../core/state.ts';
import type { Look } from '../core/world.ts';

/** How strong the climbs are at a launch that is on. */
export function Lift({ look: { call, facts }, size }: { readonly look: Look; readonly size: number }) {
  const climb = facts?.climb ?? 0;
  if (climb < RULES.climbMin || !isFlyable(call.verdict)) return null;
  return <Chevrons climb={climb} size={size} color={liftInk(climb, isDark())} />;
}
