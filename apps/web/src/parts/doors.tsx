/** Buttons on the map that every pane offers: to the layers, and to the mountains from the side. That view itself comes with its first use. */
import { Fab } from '@av/ui';
import { bring, later } from '../core/later.ts';
import { S } from '../core/state.ts';

/** The map shows more than launches and rain. */
const isBusy = (): boolean => {
  const { layer, wind, airspace, cloud, pressure, meeting, live } = S.map;
  return layer !== 'call' || wind || airspace || cloud || pressure || meeting || live;
};
export const LayersButton = () => (
  <Fab act="layers" icon="layers" label="Layers" on={S.pane === 'layers' || isBusy()} word="Layers" />
);
export const ReliefButton = () => <Fab act="relief" icon="cube" label="The mountains in 3D" on={S.relief} word="3D" />;

const view = later(async () => {
  const { Compass, Relief } = await import('../relief/Relief.tsx');
  return { Compass, Relief };
});
/** The view from the side, over the map. */
export function ReliefView() {
  if (!S.relief) return null;
  const part = bring(view, () => {
    S.relief = false;
    S.stand = false;
  });
  return part && <part.Relief />;
}
/** What only this view has: the compass, and on a launch the eye that stands there. */
export function ReliefTools() {
  if (!S.relief) return null;
  const Compass = view.value?.Compass;
  return (
    <>
      {Compass && <Compass />}
      {S.pane === 'launch' && <Fab act="stand" icon="eye" label="Stand on launch and look around" on={S.stand} />}
    </>
  );
}
