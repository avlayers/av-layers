/** What the next tap on the map sets, in a pane that waits for it: a finger, and the sign of the place. */
import type { IconName } from '@av/tokens/icons';
import { Icon, Sign } from '@av/ui';

interface TapHintProps {
  readonly icon: IconName;
  readonly name: string;
}
export const TapHint = ({ icon, name }: TapHintProps) => (
  <span class="tap-hint">
    <Sign icon="tap" name={name} />
    <Icon id={icon} size="sm" />
  </span>
);
/** For the goal of a route or of a glide. */
export const GOAL_HINT = { icon: 'flag', name: 'Tap the map: goal' } as const;
