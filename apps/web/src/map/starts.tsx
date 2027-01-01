/** The buttons that start a glide or a route: from the map, or at the open place. */
import { selectedPlace, positionNow, S } from '@av/state/view';
import type { IconName } from '@av/tokens/icons';
import { Fab } from '@av/ui';
import { offerBelow } from './tools.ts';

interface ToolProps {
  readonly pane: 'glide' | 'route';
  readonly icon: IconName;
  readonly label: string;
  readonly word: string;
}
/** Opens a tool, and leaves it while it is open. */
const ToolButton = ({ pane, ...look }: ToolProps) => {
  const isOpen = S.pane === pane;
  return <Fab act={isOpen ? 'leave' : pane} on={isOpen} from={!!selectedPlace(S) && !offerBelow()} {...look} />;
};
/** What starts at the open place, or on the map. */
export const Tools = () => (
  <>
    <ToolButton pane="glide" icon="slope" label="Glide range" word="Glide" />
    <ToolButton pane="route" icon="route" label="Route planner" word="Route" />
  </>
);
/** What can be opened from the map. */
export const Starts = () => (
  <>
    <Fab act="near" icon="near" label="Current location" on={positionNow() !== null} word="Location" />
    <Tools />
  </>
);
