/** Buttons over the map that several panes share: layers and the 3D view. */
import type { ComponentChildren, ComponentType } from 'preact';
import { Fab } from '@av/ui';
import { lazy, loaded, type Lazy } from '../core/lazy.ts';
import { isStill } from '../core/motion.ts';
import { closeRelief } from '../core/navigation.ts';
import { isWide } from '../core/size.ts';
import { isIn3d, NEW_MAP, OVERLAYS, S } from '../core/state.ts';

/** Whether the map shows more than a new one. */
const isBusy = (): boolean => S.map.layer !== NEW_MAP.layer || OVERLAYS.some(id => S.map[id] && !NEW_MAP[id]);
export const LayersButton = () => (
  <Fab act="layers" icon="layers" label="Layers" on={S.pane === 'layers' || isBusy()} word="Layers" />
);
export const ReliefButton = () => <Fab act="relief" icon="cube" label="3D view" on={isIn3d()} word="3D" />;

/** A flight along the line, which would be a jump with reduced motion. */
export const canRide = (): boolean => isIn3d() && !isStill();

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
      {S.site && (S.pane === 'launch' || isWide()) && (
        <Fab act="stand" icon="eye" label="View from launch" on={S.fromLaunch} />
      )}
    </>
  );
}

interface CornersProps {
  /** The button in the left corner. */
  readonly back: ComponentChildren;
  /** Buttons below those of the 3D view. */
  readonly children?: ComponentChildren;
}
/** The upper corners of the map for a pane with a line. */
export const LineCorners = ({ back, children }: CornersProps) => (
  <>
    <div class="corner" data-side="left">
      {back}
    </div>
    <div class="corner" data-side="right">
      <ReliefButton />
      <ReliefTools />
      {children}
    </div>
  </>
);
