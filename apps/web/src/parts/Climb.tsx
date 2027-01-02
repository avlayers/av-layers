/** The lift of an hour in the colour of its climb rate, as in the windgram. */
import { isGrounded, type Facts, type Spot } from '@av/pilot';
import { rises } from '@av/air';
import { format, heightText } from '@av/state/view';
import { liftStep } from '@av/tokens';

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
/** Facts with lift that somebody can use. */
export const usable = (facts: Facts | null): facts is Facts & { readonly climb: number } =>
  !!facts && rises(facts.climb) && !isGrounded(facts);
/** The top of the lift and the climb rate at a launch. Empty while nobody can use the lift. */
export function Climb({ spot, facts }: ClimbProps) {
  if (!usable(facts)) return null;
  const { climb, top } = facts;
  return (
    <span class="climb-tag">
      {top !== null && <small>{heightText(top, spot)}</small>}
      <ClimbRate climb={climb} />
    </span>
  );
}
