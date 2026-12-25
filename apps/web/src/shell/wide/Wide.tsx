/** Big screen: the same parts side by side. Left: every launch by day. Middle: the map. Right: what is open. Below: seven days in one line. */
import { Fab } from '@av/ui';
import { define } from '../../core/run.ts';
import { S } from '../../core/state.ts';
import { isHere } from '../../core/world.ts';
import { Key } from '../../layers/Key.tsx';
import { layersPane } from '../../layers/Layers.tsx';
import { WindHeight } from '../../layers/WindHeight.tsx';
import { ReliefButton, ReliefTools } from '../../parts/doors.tsx';
import { Safe } from '../../parts/Safe.tsx';
import { WeekLine } from '../../timebar/WeekLine.tsx';
import { Credit } from '../Credit.tsx';
import { Signal } from '../Signal.tsx';
import { Launches } from './Launches.tsx';
import { openTool, Side } from './Side.tsx';

/** Width of the layers, as in styles/wide.css, px. */
const LAYERS_W = 300;
const Tools = () => (
  <div class="wide-tools">
    <Fab act="near" icon="near" label="Where I am" on={isHere()} />
    <Fab act="glide" icon="slope" label="Glide: how far from here" />
    <Fab act="route" icon="route" label="Draw a route" />
    <ReliefButton />
    <ReliefTools />
    <Fab act="layers" icon="layers" label="Layers" on={S.pane === 'layers'} />
  </div>
);
export function Wide() {
  const { Top = Tools } = openTool() ?? {};
  const isGrown = S.big && !openTool() && S.site !== null;
  return (
    <div class="wide" data-big={isGrown ? '' : undefined}>
      <aside class="wide-list">
        <Safe>
          <Launches />
        </Safe>
      </aside>
      <main>
        <Signal />
        <Top />
        {S.pane === 'layers' && (
          <div class="wide-layers">
            <layersPane.Body w={LAYERS_W} />
          </div>
        )}
        <WindHeight />
        <div class="wide-key">
          <Key />
        </div>
        <Credit />
      </main>
      <aside class="wide-side">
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
    if (S.site) S.big = !S.big;
  }
});
