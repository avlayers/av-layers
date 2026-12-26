/** Buttons over the map that the layouts and panes share. */
import type { ComponentType } from 'preact';
import type { IconName } from '@av/tokens/icons';
import { Fab } from '@av/ui';
import { lazy, loaded, type Lazy } from '../core/lazy.ts';
import { closeRelief } from '../core/navigation.ts';
import { isWide } from '../core/size.ts';
import { hasPosition, isIn3d, S, usedPane } from '../core/state.ts';

interface ToolProps {
  readonly pane: 'glide' | 'route';
  readonly icon: IconName;
  readonly label: string;
  readonly word: string;
}
/** Opens a tool, and leaves it while it is open. */
const ToolButton = ({ pane, ...look }: ToolProps) => {
  const isOpen = usedPane(S) === pane;
  return <Fab act={isOpen ? 'leave' : pane} on={isOpen} {...look} />;
};
/** What can be opened from the map. */
export const Starts = () => (
  <>
    <Fab act="near" icon="near" label="Current location" on={hasPosition()} word="Location" />
    <ToolButton pane="glide" icon="slope" label="Glide range" word="Glide" />
    <ToolButton pane="route" icon="route" label="Route planner" word="Route" />
  </>
);
export const LayersButton = () => (
  <Fab act="layers" icon="layers" label="Layers" on={S.pane === 'layers'} word="Layers" />
);
export const ReliefButton = () => <Fab act="relief" icon="cube" label="3D view" on={isIn3d()} word="3D" />;

interface ReliefParts {
  readonly Relief: ComponentType;
  readonly Compass: ComponentType;
}
let view: Lazy<ReliefParts> | null = null;
/** The 3D view registers itself here and loads on first use. */
export const registerRelief = (load: () => Promise<ReliefParts>): void => {
  view = lazy(load);
};
export function ReliefView() {
  if (!S.relief || !view) return null;
  const part = loaded(view, closeRelief);
  return part && <part.Relief />;
}
/** Buttons of the 3D view: the compass and, at a launch, the view from the ground. */
export function ReliefTools() {
  if (!isIn3d()) return null;
  const Compass = view?.value?.Compass;
  return (
    <>
      {Compass && <Compass />}
      {S.site && (usedPane(S) === 'launch' || isWide()) && (
        <Fab act="stand" icon="eye" label="View from launch" word="View" on={S.fromLaunch} />
      )}
    </>
  );
}

/** The way out of the open pane, back to the one below or to the map, or out of the 3D view. */
export function WayOut() {
  if (S.paneHistory.length) return <Fab act="leave" icon="back" label="Back" />;
  return <Fab act={S.pane ? 'close' : 'relief'} icon="close" label={S.pane ? 'Close' : 'Close 3D view'} />;
}
