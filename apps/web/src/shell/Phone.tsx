/** The layout on a phone: the map with its buttons, one pane, and the time bar. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import { Fab } from '@av/ui';
import { feed } from '../core/feed.ts';
import { inPane, paneWidth } from '../core/size.ts';
import { openPlace, S } from '../core/state.ts';
import { Key } from '../layers/Key.tsx';
import { WindHeight } from '../layers/WindHeight.tsx';
import { FromHere, Starts, startsOnMap } from '../map/starts.tsx';
import { LayersButton, ReliefButton, ReliefTools, WayOut } from '../parts/doors.tsx';
import { attachPane, buttonRows, hasLegend } from '../parts/pane/index.ts';
import { paneView, type PaneView } from '../parts/panes.ts';
import { Safe } from '../parts/Safe.tsx';
import { Waiting } from '../parts/Waiting.tsx';
import { TimeBar } from '../timebar/TimeBar.tsx';
import { Credit } from './Credit.tsx';
import { Signal } from './Signal.tsx';
import { SettingsButton } from './SettingsButton.tsx';

type View = PaneView | null;
/**
 * The buttons are at the same places in every pane: the way out and the search at the top, the 3D view and the layers above the pane. On a map
 * without room for all of them the layers come first, then the search and the 3D view. Without a pane there are three more.
 */
const ROWS = { search: 2, relief: 3, own: 4, all: 6 };
const Corners = ({ view }: { readonly view: View }) => {
  const rows = buttonRows();
  return (
    <>
      <div class="corner" data-side="left">
        {inPane() || S.relief ? <WayOut /> : <SettingsButton word="Settings" />}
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
function Floats({ view }: { readonly view: View }) {
  const pane = inPane();
  const rows = buttonRows();
  if (view?.isAlone || rows < 1) return null;
  return (
    <div class="floats">
      <div data-side="left">
        {pane ? view?.Left && <view.Left /> : <Fab act="board" icon="list" label="Launches" word="Launches" />}
      </div>
      <div>
        {!pane && <Starts />}
        {pane && openPlace(S) && startsOnMap() && <FromHere />}
        {rows >= (pane ? ROWS.relief : ROWS.all) && (
          <>
            <ReliefTools />
            <ReliefButton />
          </>
        )}
        <LayersButton />
      </div>
      {hasLegend() && <Key />}
      {(!pane || feed().invented) && <Credit />}
    </div>
  );
}
/** What a tap on the handle of the pane does. */
function grabName(view: View): string {
  const { page, tall, folded } = S;
  if (view?.folds) return folded ? 'Expand' : 'Collapse';
  if (inPane() === 'layers') return 'Close';
  return tall || (S.pane === 'launch' && page) ? 'Collapse' : 'Close';
}
function Panel() {
  const pane = inPane();
  const view = paneView(pane);
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    attachPane(body.current);
    return () => attachPane(null);
  }, []);
  return (
    <div class="panel">
      {pane && !view?.isAlone && (
        <button class="grab" data-pane data-act="lower" aria-label={grabName(view)}>
          <i />
        </button>
      )}
      <div class="pane-body" data-pane ref={body}>
        <div class="pane-page" key={pane ?? 'none'} data-pane-page={pane ?? 'none'}>
          <Safe>{view ? <view.Body w={paneWidth()} /> : pane && <Waiting />}</Safe>
        </div>
      </div>
      <Safe>{!view?.isAlone && <TimeBar />}</Safe>
    </div>
  );
}
export function Phone() {
  const view = paneView(inPane());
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
