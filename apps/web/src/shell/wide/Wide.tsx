/** The wide layout: launches on the left, the map in the middle, the open launch or tool on the right, seven days below. */
import { Fab } from '@av/ui';
import { define } from '../../core/run.ts';
import { BIG } from '../../core/size.ts';
import { hasPosition, S } from '../../core/state.ts';
import { Key } from '../../layers/Key.tsx';
import { layersPane } from '../../layers/Layers.tsx';
import { WindHeight } from '../../layers/WindHeight.tsx';
import { ReliefButton, ReliefTools } from '../../parts/doors.tsx';
import { Safe } from '../../parts/Safe.tsx';
import { WeekLine } from '../../timebar/WeekLine.tsx';
import { Credit } from '../Credit.tsx';
import { Question } from '../Question.tsx';
import { Signal } from '../Signal.tsx';
import { Launches } from './Launches.tsx';
import { Side, sidePane } from './Side.tsx';

const Tools = () => (
  <div class="wide-tools">
    <Fab act="near" icon="near" label="My position" on={hasPosition()} />
    <Fab act="glide" icon="slope" label="Glide range from here" />
    <Fab act="route" icon="route" label="Draw a route" />
    <ReliefButton />
    <ReliefTools />
    <Fab act="layers" icon="layers" label="Layers" on={S.pane === 'layers'} />
  </div>
);
export function Wide() {
  const { pane } = S;
  const { Top = Tools } = sidePane() ?? {};
  const isLarge = S.isLarge && !sidePane() && S.site !== null;
  const isBeside = pane !== null && pane !== 'board' && pane !== 'layers';
  return (
    <div class="wide" data-big={isLarge ? '' : undefined}>
      <aside class="wide-list" data-pane-page={pane === 'board' ? pane : undefined}>
        <Safe>
          <Launches />
        </Safe>
      </aside>
      <main>
        <Signal />
        <Top />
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
      <aside class="wide-side" data-pane-page={isBeside ? pane : undefined}>
        <Safe>
          {S.site && !sidePane() && <Question />}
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
