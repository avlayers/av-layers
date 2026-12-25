/** Buttons on the map that every pane offers: to the layers, and to the mountains from the side. */
import type { ComponentType } from 'preact';
import { Fab } from '@av/ui';
import { bring, later, type Later } from '../core/later.ts';
import { OVERLAYS, S } from '../core/state.ts';

/** The map shows more than launches and rain. */
const isBusy = (): boolean =>
  S.map.layer !== 'call' || OVERLAYS.some(id => S.map[id] && id !== 'launches' && id !== 'rain');
export const LayersButton = () => (
  <Fab act="layers" icon="layers" label="Layers" on={S.pane === 'layers' || isBusy()} word="Layers" />
);
export const ReliefButton = () => <Fab act="relief" icon="cube" label="The mountains in 3D" on={S.relief} word="3D" />;

interface ReliefParts {
  readonly Relief: ComponentType;
  readonly Compass: ComponentType;
}
let view: Later<ReliefParts> | null = null;
/** The view from the side registers itself like a pane, and loads on its first use. */
export const relief = (load: () => Promise<ReliefParts>): void => {
  view = later(load);
};
/** It lies over the map. */
export function ReliefView() {
  if (!S.relief || !view) return null;
  const part = bring(view, () => {
    S.relief = false;
    S.stand = false;
  });
  return part && <part.Relief />;
}
/** What only this view has: the compass, and on a launch the eye that stands there. */
export function ReliefTools() {
  if (!S.relief) return null;
  const Compass = view?.value?.Compass;
  return (
    <>
      {Compass && <Compass />}
      {S.pane === 'launch' && <Fab act="stand" icon="eye" label="Stand on launch and look around" on={S.stand} />}
    </>
  );
}
