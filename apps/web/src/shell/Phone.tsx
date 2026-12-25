/** A phone: buttons over the map, one pane, the bar of time. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import { Fab } from '@av/ui';
import { paneWidth } from '../core/size.ts';
import { S } from '../core/state.ts';
import { feed, isHere } from '../core/world.ts';
import { Key } from '../layers/Key.tsx';
import { WindHeight } from '../layers/WindHeight.tsx';
import { LayersButton, ReliefButton, ReliefTools } from '../parts/doors.tsx';
import { attachPane, isTight } from '../parts/pane/index.ts';
import { paneView } from '../parts/panes.ts';
import { Safe } from '../parts/Safe.tsx';
import { TimeBar } from '../timebar/TimeBar.tsx';
import { WeekRows } from '../timebar/WeekRows.tsx';
import { Credit } from './Credit.tsx';
import { Signal } from './Signal.tsx';
import { YouButton } from './YouButton.tsx';

const Corners = () => (
  <>
    <div class="corner" data-side="left">
      <YouButton word="You" />
    </div>
    {!isTight() && (
      <div class="corner" data-side="right">
        <Fab act="show:find" icon="search" label="Find" word="Find" />
      </div>
    )}
  </>
);
const Tools = () => (
  <>
    <div data-side="left">
      <Fab act="board" icon="star" label="My launches" word="Mine" />
    </div>
    <div>
      <Fab act="near" icon="near" label="Where I am" on={isHere()} word="Me" />
      <Fab act="glide" icon="slope" label="Glide: how far from here" word="Glide" />
      <Fab act="route" icon="route" label="Draw a route" word="Route" />
      <ReliefTools />
      <ReliefButton />
      <LayersButton />
    </div>
  </>
);
/** Panes whose week is a row for each day under them. */
const hasRows = (): boolean => S.pane === 'route' || S.pane === 'glide' || S.pane === 'zone';
function Panel() {
  const { pane, page, week } = S;
  const view = paneView(pane);
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    attachPane(body.current);
    return () => attachPane(null);
  }, []);
  return (
    <div class="panel">
      {pane && !view?.fixed && (
        <button class="grab" data-pane data-act="lower" aria-label={pane === 'launch' && page ? 'Lower' : 'Close'}>
          <i />
        </button>
      )}
      <div class="pane-body" data-pane ref={body}>
        <div class="pane-page" key={pane ?? 'none'} data-pane-page={pane ?? 'none'}>
          <Safe>
            {view && <view.Body w={paneWidth()} />}
            {week && hasRows() && <WeekRows />}
          </Safe>
        </div>
      </div>
      <Safe>{!view?.timeless && <TimeBar />}</Safe>
    </div>
  );
}
export function Phone() {
  const { pane, page } = S;
  const { Top = Corners, Low = pane ? null : Tools, tool = false } = paneView(pane) ?? {};
  const hasKey = !tool && !page && pane !== 'layers' && pane !== 'board';
  return (
    <>
      <Signal />
      <Top />
      <WindHeight />
      <div class="low">
        <div class="floats">
          {Low && <Low />}
          {hasKey && <Key />}
          {(!pane || feed().invented) && <Credit />}
        </div>
        <Panel />
      </div>
    </>
  );
}
