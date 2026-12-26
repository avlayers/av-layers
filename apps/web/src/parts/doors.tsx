/** Buttons over the map that all panes share: the way out, the layers and the 3D view. */
import type { ComponentType } from 'preact';
import { Fab } from '@av/ui';
import { lazy, loaded, type Lazy } from '../core/lazy.ts';
import { isStill } from '../core/motion.ts';
import { closeRelief } from '../core/navigation.ts';
import { isWide } from '../core/size.ts';
import { isIn3d, NEW_MAP, OVERLAYS, S, usedPane } from '../core/state.ts';

/** Whether the map shows more than a new one. */
const isBusy = (): boolean => S.map.layer !== NEW_MAP.layer || OVERLAYS.some(id => S.map[id] && !NEW_MAP[id]);
export const LayersButton = () => (
  <Fab act="layers" icon="layers" label="Layers" on={S.pane === 'layers' || isBusy()} word="Layers" />
);
export const ReliefButton = () => <Fab act="relief" icon="cube" label="3D view" on={isIn3d()} word="3D" />;

/** A flight along the line in 3D. With reduced motion it would be a jump. */
export const RideButton = () => (isIn3d() && !isStill() ? <Fab act="ride" icon="play" label="3D fly-through" /> : null);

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
        <Fab act="stand" icon="eye" label="View from launch" on={S.fromLaunch} />
      )}
    </>
  );
}

/** The way out of the open pane: back to the one below, or to the map. */
export const WayOut = () =>
  S.paneHistory.length ? <Fab act="leave" icon="back" label="Back" /> : <Fab act="close" icon="close" label="Close" />;
