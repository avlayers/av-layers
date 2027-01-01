/** The layout on a phone: the map with its buttons, one pane, and the time bar. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import { inPane, isIn3d, paneWidth, S, type InPane } from '@av/state/view';
import { Fab } from '@av/ui';
import { Key } from '../layers/Key.tsx';
import { WindHeight } from '../layers/WindHeight.tsx';
import { Starts } from '../map/starts.tsx';
import { LayersButton, ReliefButton, ReliefTools, WayOut } from '../parts/doors.tsx';
import { attachPane, buttonRows, hasLegend, hidesMap, isMapHidden } from '../parts/pane/index.ts';
import { paneView, type PaneView } from '../parts/panes.ts';
import { Safe } from '../parts/Safe.tsx';
import { Waiting } from '../parts/Waiting.tsx';
import { TimeBar } from '../timebar/TimeBar.tsx';
import { Credit } from '../map/Credit.tsx';
import { centreView } from '../map/middle.ts';
import { Signal } from './Signal.tsx';
import { SettingsButton } from './SettingsButton.tsx';

interface Layout {
  readonly pane: InPane | null;
  readonly view: PaneView | null;
  readonly rows: number;
  readonly in3d: boolean;
}
/** The values at the centre of the map: not while a place, a route or a glide reads its own point. */
function CentreValues({ pane, in3d }: Layout) {
  if ((pane && pane !== 'layers' && pane !== 'board') || in3d || isMapHidden()) return null;
  const Centre = centreView();
  return Centre && <Centre />;
}
/**
 * The buttons are at the same places in every pane: the way out and the search at the top, the 3D view and the layers above the pane. On a map
 * without room for all of them the layers come first, then the search and the 3D view. Without a pane there are three more.
 */
const ROWS = { search: 2, relief: 3, own: 4, all: 6 };
function Corners({ pane, view, rows, in3d }: Layout) {
  return (
    <>
      <div class="corner" data-side="left">
        {pane || S.relief ? <WayOut /> : <SettingsButton word="Settings" />}
      </div>
      {!view?.isAlone && in3d && (
        <div class="corner" data-side="right">
          <ReliefTools />
          <LayersButton />
        </div>
      )}
      {!view?.isAlone && !in3d && rows >= ROWS.search && (
        <div class="corner" data-side="right">
          <Fab act="show:search" icon="search" label="Search" word="Search" />
          {view?.Corner && rows >= ROWS.own && <view.Corner />}
        </div>
      )}
    </>
  );
}
function Floats({ pane, view, rows, in3d }: Layout) {
  if (view?.isAlone || in3d || hidesMap()) return null;
  if (rows < 1)
    return (
      <div class="floats">
        <Credit />
      </div>
    );
  return (
    <div class="floats">
      <div data-side="left">
        {pane ? view?.Left && <view.Left /> : <Fab act="board" icon="list" label="Launches" word="Launches" />}
      </div>
      <div>
        {pane ? view?.Right && <view.Right /> : <Starts />}
        {rows >= (pane ? ROWS.relief : ROWS.all) && (
          <>
            <ReliefTools />
            <ReliefButton />
          </>
        )}
        <LayersButton />
      </div>
      {hasLegend() && <Key />}
      <Credit />
    </div>
  );
}
/** What a tap on the handle of the pane does. */
function grabName({ pane, view }: Layout): string {
  const { page, tall, folded } = S;
  if (view?.folds) return folded ? 'Expand' : 'Collapse';
  if (pane === 'layers') return 'Close';
  return tall || (pane === 'launch' && page) ? 'Collapse' : 'Close';
}
function Panel(layout: Layout) {
  const { pane, view, in3d } = layout;
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    attachPane(body.current);
    return () => attachPane(null);
  }, []);
  return (
    <div class="panel">
      {pane && !view?.isAlone && (
        <button
          class="grab"
          data-pane
          data-act="lower"
          aria-expanded={view?.folds ? !S.folded : undefined}
          aria-label={grabName(layout)}
        >
          <i />
        </button>
      )}
      <div class="pane-body" data-pane ref={body}>
        <div class="pane-page" key={pane ?? 'none'} data-pane-page={pane ?? 'none'}>
          <Safe>{view ? <view.Body w={paneWidth()} /> : pane && <Waiting />}</Safe>
        </div>
      </div>
      <Safe>{!view?.isAlone && !in3d && <TimeBar />}</Safe>
    </div>
  );
}
export function Phone() {
  const pane = inPane();
  const layout = { pane, view: paneView(pane), rows: buttonRows(), in3d: isIn3d() };
  return (
    <>
      <Signal />
      <CentreValues {...layout} />
      <Corners {...layout} />
      <WindHeight />
      <div class="low">
        <Floats {...layout} />
        <Panel {...layout} />
      </div>
    </>
  );
}
