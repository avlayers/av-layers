/**
 * The wide layout: the map with a few buttons, and seven days below. A pane opens beside it on the right, the list of launches on the left. Both
 * are closed at first.
 */
import { useLayoutEffect, useRef } from 'preact/hooks';
import { Fab } from '@av/ui';
import { define } from '../../core/run.ts';
import { BIG } from '../../core/size.ts';
import { S, usedPane } from '../../core/state.ts';
import { Key } from '../../layers/Key.tsx';
import { layersPane } from '../../layers/Layers.tsx';
import { WindHeight } from '../../layers/WindHeight.tsx';
import { LayersButton, ReliefButton, ReliefTools, Starts } from '../../parts/doors.tsx';
import { attachPane } from '../../parts/pane/index.ts';
import { paneView, type PaneView } from '../../parts/panes.ts';
import { Safe } from '../../parts/Safe.tsx';
import { WeekLine } from '../../timebar/WeekLine.tsx';
import { Credit } from '../Credit.tsx';
import { SettingsButton } from '../SettingsButton.tsx';
import { Signal } from '../Signal.tsx';
import { Launches, ListButton } from './Launches.tsx';
import { Side } from './Side.tsx';

/** Every button stays in place whatever is open: those of one pane are before the others, those of the 3D view below them. */
const Tools = ({ view }: { readonly view: PaneView | null }) => (
  <div class="wide-tools">
    <div>
      {view?.Corner && <view.Corner />}
      <Starts />
      <ReliefButton />
      <LayersButton />
    </div>
    <div>
      <ReliefTools />
    </div>
  </div>
);
const Corner = () => (
  <div class="corner" data-side="left">
    {!S.hasList && <ListButton />}
    <SettingsButton word="Settings" />
    <Fab act="show:search" icon="search" label="Search" word="Search" />
  </div>
);
export function Wide() {
  const { pane, hasList } = S;
  const used = usedPane(S);
  const view = paneView(used);
  const side = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    attachPane(side.current);
    return () => attachPane(null);
  }, []);
  return (
    <div class="wide" data-big={S.isLarge && used === 'launch' ? '' : undefined}>
      {hasList && (
        <aside class="wide-list">
          <Safe>
            <Launches />
          </Safe>
        </aside>
      )}
      <main>
        <Signal />
        <Corner />
        {!view?.isAlone && <Tools view={view} />}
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
      <aside class="wide-side" data-pane-page={used ?? 'none'} ref={side}>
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
    if (usedPane(S) === 'launch' && S.site) S.isLarge = !S.isLarge;
  }
});
