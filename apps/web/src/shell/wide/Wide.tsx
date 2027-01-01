/**
 * The wide layout: the map with a few buttons, and seven days below. A pane opens beside it on the right, the list of launches on the left. Both
 * are closed at first.
 */
import { useLayoutEffect, useRef } from 'preact/hooks';
import { BIG, isIn3d, isPaneFull, paneWidth, S } from '@av/state/view';
import { Fab } from '@av/ui';
import { Key } from '../../layers/Key.tsx';
import { layersPane } from '../../layers/Layers.tsx';
import { WindHeight } from '../../layers/WindHeight.tsx';
import { Credit } from '../../map/Credit.tsx';
import { Pointer } from '../../map/Pointer.tsx';
import { Starts } from '../../map/starts.tsx';
import { LayersButton, ReliefButton, ReliefTools } from '../../parts/doors.tsx';
import { Head } from '../../parts/Head.tsx';
import { attachPane } from '../../parts/pane/index.ts';
import { paneView, type PaneView } from '../../parts/panes.ts';
import { Safe } from '../../parts/Safe.tsx';
import { WeekLine } from '../../timebar/WeekLine.tsx';
import { SettingsButton } from '../SettingsButton.tsx';
import { Signal } from '../Signal.tsx';
import { Launches, ListButton } from './Launches.tsx';
import { LaunchSide } from './Side.tsx';
import { Waiting } from '../../parts/Waiting.tsx';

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
const Corner = ({ hasList }: { readonly hasList: boolean }) => (
  <div class="corner" data-side="left">
    {!hasList && <ListButton />}
    <SettingsButton word="Settings" />
    <Fab act="show:search" icon="search" label="Search" word="Search" />
  </div>
);
export function Wide() {
  const { pane, hasList, isPicking } = S;
  const view = paneView(pane);
  const full = isPaneFull();
  const side = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    attachPane(side.current);
    return () => attachPane(null);
  }, []);
  return (
    <div class="wide" data-big={full ? '' : undefined}>
      <Pointer />
      {hasList && (
        <aside class="wide-list">
          <Safe>
            <Launches />
          </Safe>
        </aside>
      )}
      <main>
        <Signal />
        <Corner hasList={hasList} />
        {!view?.isAlone && <Tools view={view} />}
        {isPicking && (
          <div class="wide-layers" data-pane-page="layers">
            <layersPane.Body w={BIG.layers} />
          </div>
        )}
        <WindHeight />
        <div class="wide-key">
          <Key />
        </div>
        {!isIn3d() && <Credit />}
      </main>
      <aside class="wide-side" data-pane-page={pane ?? 'none'} ref={side}>
        <Safe head={<Head />}>
          {pane === 'launch' ? (
            <LaunchSide full={full} />
          ) : (
            pane && (
              <div class="wide-tool" data-scroll>
                {view ? <view.Body w={paneWidth()} /> : <Waiting />}
              </div>
            )
          )}
        </Safe>
      </aside>
      <WeekLine />
    </div>
  );
}
