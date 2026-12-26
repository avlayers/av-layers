/** The wide layout: launches on the left, the map in the middle, the open launch or tool on the right, seven days below. */
import { Fab } from '@av/ui';
import { define } from '../../core/run.ts';
import { BIG } from '../../core/size.ts';
import { hasPosition, isAside, S, usedPane } from '../../core/state.ts';
import { Key } from '../../layers/Key.tsx';
import { layersPane } from '../../layers/Layers.tsx';
import { WindHeight } from '../../layers/WindHeight.tsx';
import { LayersButton, ReliefButton, ReliefTools, WayOut } from '../../parts/doors.tsx';
import type { PaneView } from '../../parts/panes.ts';
import { Safe } from '../../parts/Safe.tsx';
import { WeekLine } from '../../timebar/WeekLine.tsx';
import { Credit } from '../Credit.tsx';
import { Signal } from '../Signal.tsx';
import { Launches } from './Launches.tsx';
import { Side, sidePane } from './Side.tsx';

const Starts = () => (
  <>
    <Fab act="near" icon="near" label="Current location" word="Location" on={hasPosition()} />
    <Fab act="glide" icon="slope" label="Glide range" word="Glide" />
    <Fab act="route" icon="route" label="Route planner" word="Route" />
  </>
);
const Tools = ({ of }: { readonly of: PaneView | null }) => (
  <div class="wide-tools">
    {of ? of.Corner && <of.Corner /> : <Starts />}
    <ReliefButton />
    <ReliefTools />
    <LayersButton />
  </div>
);
export function Wide() {
  const { pane } = S;
  const used = usedPane(S);
  const side = sidePane();
  const isLarge = S.isLarge && !side && S.site !== null;
  return (
    <div class="wide" data-big={isLarge ? '' : undefined}>
      <aside class="wide-list">
        <Safe>
          <Launches />
        </Safe>
      </aside>
      <main>
        <Signal />
        {(side || S.paneHistory.length > 0) && (
          <div class="corner" data-side="left">
            <WayOut />
          </div>
        )}
        {!side?.isAlone && <Tools of={side} />}
        {pane === 'layers' && (
          <div class="wide-layers" data-pane-page={pane}>
            <layersPane.Body w={BIG.layers} />
          </div>
        )}
        <WindHeight />
        <div class="wide-key">
          <Key />
        </div>
        <Credit />
      </main>
      <aside class="wide-side" data-pane-page={used === 'launch' || isAside(used) ? used : undefined}>
        <Safe>
          <Side />
        </Safe>
      </aside>
      <WeekLine />
    </div>
  );
}
define({
  big() {
    if (S.site) S.isLarge = !S.isLarge;
  }
});
