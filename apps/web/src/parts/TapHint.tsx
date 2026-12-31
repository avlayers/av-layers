/** What the next tap on the map sets, in a pane that waits for it: a finger, and the sign of the place. */
import type { IconRef } from '@av/tokens/icons';
import { Icon, Sign } from '@av/ui';
import { paneIcons } from '@av/tokens/pane-icons';

interface TapHintProps {
  readonly icon: IconRef;
  readonly name: string;
}
export const TapHint = ({ icon, name }: TapHintProps) => (
  <span class="tap-hint">
    <Sign icon={paneIcons.tap} name={name} />
    <Icon id={icon} size="sm" />
  </span>
);
/** For the goal of a route or of a glide. */
export const GOAL_HINT = { icon: paneIcons.flag, name: 'Tap the map: goal' } as const;
