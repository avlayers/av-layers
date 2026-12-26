/** The layout on a phone: the map with its buttons, one pane, and the time bar. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import { Fab } from '@av/ui';
import { feed } from '../core/feed.ts';
import { paneWidth } from '../core/size.ts';
import { hasPosition, S } from '../core/state.ts';
import { Key } from '../layers/Key.tsx';
import { WindHeight } from '../layers/WindHeight.tsx';
import { LayersButton, ReliefButton, ReliefTools, WayOut } from '../parts/doors.tsx';
import { attachPane, buttonRows } from '../parts/pane/index.ts';
import { paneView, type PaneView } from '../parts/panes.ts';
import { Safe } from '../parts/Safe.tsx';
import { TimeBar } from '../timebar/TimeBar.tsx';
import { WeekRows } from '../timebar/WeekRows.tsx';
import { Credit } from './Credit.tsx';
import { Signal } from './Signal.tsx';
import { SettingsButton } from './SettingsButton.tsx';

type View = PaneView | null;
/**
 * The buttons are at the same places in every pane: the way out and the search at the top, the 3D view and the layers above the pane. On a map
 * without room for all of them the layers come first, then the search and the 3D view.
 */
const ROWS = { search: 2, legend: 2, relief: 3, own: 4 };
const Corners = ({ view }: { readonly view: View }) => {
  const rows = buttonRows();
  return (
    <>
      <div class="corner" data-side="left">
        {S.pane || S.relief ? <WayOut /> : <SettingsButton word="Settings" />}
      </div>
      {!view?.isAlone && rows >= ROWS.search && (
        <div class="corner" data-side="right">
          <Fab act="show:search" icon="search" label="Search" word="Search" />
          {view?.Corner && rows >= ROWS.own && <view.Corner />}
        </div>
      )}
    </>
  );
};
/** What can be opened from the map. */
const Starts = () => (
  <>
    <Fab act="near" icon="near" label="Current location" on={hasPosition()} word="Location" />
    <Fab act="glide" icon="slope" label="Glide range" word="Glide" />
    <Fab act="route" icon="route" label="Route planner" word="Route" />
  </>
);
function Floats({ view }: { readonly view: View }) {
  const { pane, page } = S;
  const rows = buttonRows();
  if (view?.isAlone || rows < 1) return null;
  return (
    <div class="floats">
      <div data-side="left">
        {pane ? view?.Left && <view.Left /> : <Fab act="board" icon="list" label="Launches" word="Launches" />}
      </div>
      <div>
        {!pane && <Starts />}
        {rows >= ROWS.relief && (
          <>
            <ReliefTools />
            <ReliefButton />
          </>
        )}
        <LayersButton />
      </div>
      {!page && rows >= ROWS.legend && <Key />}
      {(!pane || feed().invented) && <Credit />}
    </div>
  );
}
/** What a tap on the handle of the pane does. */
function grabName(view: View): string {
  const { pane, page, tall, folded } = S;
  if (view?.folds) return folded ? 'Expand' : 'Collapse';
  return tall || (pane === 'launch' && page) ? 'Collapse' : 'Close';
}
function Panel() {
  const { pane, week } = S;
  const view = paneView(pane);
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    attachPane(body.current);
    return () => attachPane(null);
  }, []);
  return (
    <div class="panel">
      {pane && !view?.fixed && (
        <button class="grab" data-pane data-act="lower" aria-label={grabName(view)}>
          <i />
        </button>
      )}
      <div class="pane-body" data-pane ref={body}>
        <div class="pane-page" key={pane ?? 'none'} data-pane-page={pane ?? 'none'}>
          <Safe>
            {view && <view.Body w={paneWidth()} />}
            {week && view?.weekRows && <WeekRows />}
          </Safe>
        </div>
      </div>
      <Safe>{!view?.timeless && <TimeBar />}</Safe>
    </div>
  );
}
export function Phone() {
  const view = paneView(S.pane);
  return (
    <>
      <Signal />
      <Corners view={view} />
      <WindHeight />
      <div class="low">
        <Floats view={view} />
        <Panel />
      </div>
    </>
  );
}
