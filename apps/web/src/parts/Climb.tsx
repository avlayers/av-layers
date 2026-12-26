/** The lift of an hour in the colour of its climb rate, as in the windgram. */
import { isGrounded, type Facts, type Spot } from '@av/pilot';
import { rises } from '@av/sky';
import { liftStep } from '@av/tokens';
import { format, heightText } from '../core/format.ts';
import { limitsNow } from '../core/limits.ts';

/** A climb rate on its colour. */
export const ClimbRate = ({ climb }: { readonly climb: number }) => (
  <b class="climb-rate" data-lift={liftStep(climb)}>
    {format().climb(climb)}
  </b>
);
interface ClimbProps {
  readonly spot: Spot;
  /** Null without a forecast. */
  readonly facts: Facts | null;
}
/** The top of the lift and the climb rate at a launch. Empty while nobody can use the lift. */
export function Climb({ spot, facts }: ClimbProps) {
  if (!facts || !rises(facts.climb) || isGrounded(facts, limitsNow())) return null;
  const { climb, top } = facts;
  return (
    <span class="climb-tag">
      {top !== null && <small>{heightText(top, spot)}</small>}
      <ClimbRate climb={climb} />
    </span>
  );
}
