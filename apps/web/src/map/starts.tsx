/** The buttons that start a glide or a route: from the map, or at the open place. */
import type { IconName } from '@av/tokens/icons';
import { Fab } from '@av/ui';
import { frame, isLandscape, isPaneFull, isWide, listWidth, paneWidth } from '../core/size.ts';
import { isIn3d, openPlace, positionNow, S } from '../core/state.ts';
import { buttonRows } from '../parts/pane/index.ts';
import { offerBelow } from './tools.ts';

interface ToolProps {
  readonly pane: 'glide' | 'route';
  readonly icon: IconName;
  readonly label: string;
  readonly word: string;
}
/** Least width of the wide map for its buttons with the names of these two, px. */
const NAMES_FROM = 500;
const hasRoomForNames = (): boolean => !isWide() || S.words || frame.w - listWidth() - paneWidth() >= NAMES_FROM;
/** Opens a tool, and leaves it while it is open. */
const ToolButton = ({ pane, word, ...look }: ToolProps) => {
  const isOpen = S.pane === pane;
  const from = openPlace(S) !== null && !offerBelow();
  return (
    <Fab
      act={isOpen ? 'leave' : pane}
      on={isOpen}
      from={from}
      word={from && !hasRoomForNames() ? '' : word}
      {...look}
    />
  );
};
/** Rows of buttons that these two need on a phone, with those that are always there. */
const FROM_ROWS = 6;
/** Whether the map has the buttons that start a glide or a route at the open place. */
export const startsOnMap = (): boolean =>
  isWide() ? !isPaneFull() : !isLandscape() && !isIn3d() && buttonRows() >= FROM_ROWS;
const Tools = () => (
  <>
    <ToolButton pane="glide" icon="slope" label="Glide range" word="Glide" />
    <ToolButton pane="route" icon="route" label="Route planner" word="Route" />
  </>
);
/** What the open place is for: the start of a glide or a route, or a place in the one below it. */
export function FromHere() {
  const offer = offerBelow();
  return offer ? <Fab act="offer" icon="plus" label={offer.label} word="Add" from /> : <Tools />;
}
/** What can be opened from the map. */
export const Starts = () => (
  <>
    <Fab act="near" icon="near" label="Current location" on={positionNow() !== null} word="Location" />
    <Tools />
  </>
);
