/** Buttons over the map that the layouts and panes share. */
import { isIn3d, isReliefLast, openPlace, S } from '@av/state/view';
import { Fab } from '@av/ui';
import { reliefView } from './panes.ts';

export const LayersButton = () => <Fab act="layers" icon="layers" label="Layers" on={S.isPicking} word="Layers" />;
export const ReliefButton = () => <Fab act="relief" icon="cube" label="3D view" on={isIn3d()} word="3D" />;

export function ReliefView() {
  const part = reliefView();
  return part && <part.Relief />;
}
/** Buttons of the 3D view: the compass and, at a launch, the view from the ground. */
export function ReliefTools() {
  if (!isIn3d()) return null;
  const Compass = reliefView()?.Compass;
  return (
    <>
      {Compass && <Compass />}
      {openPlace(S) && <Fab act="stand" icon="eye" label="View from launch" word="View" on={S.fromLaunch} />}
    </>
  );
}

/** The way out of what is in the pane, back to what is below it or to the map, or out of the 3D view. */
export function WayOut() {
  const { pane, isPicking } = S;
  if (isReliefLast() && !isPicking) return <Fab act="relief" icon="close" label="Close 3D view" />;
  if (S.paneHistory.length || (pane && isPicking)) return <Fab act="leave" icon="back" label="Back" />;
  return <Fab act="close" icon="close" label="Close" />;
}
