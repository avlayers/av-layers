/** The layout on a phone: the map with its buttons, one pane, and the time bar. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import { Fab } from '@av/ui';
import { feed } from '../core/feed.ts';
import { paneWidth } from '../core/size.ts';
import { hasPosition, S } from '../core/state.ts';
import { Key } from '../layers/Key.tsx';
import { WindHeight } from '../layers/WindHeight.tsx';
import { LayersButton, ReliefButton, ReliefTools } from '../parts/doors.tsx';
import { attachPane, isTight } from '../parts/pane/index.ts';
import { paneView } from '../parts/panes.ts';
import { Safe } from '../parts/Safe.tsx';
import { TimeBar } from '../timebar/TimeBar.tsx';
import { WeekRows } from '../timebar/WeekRows.tsx';
import { Credit } from './Credit.tsx';
import { Question } from './Question.tsx';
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
      <Fab act="near" icon="near" label="My position" on={hasPosition()} word="Me" />
      <Fab act="glide" icon="slope" label="Glide range from here" word="Glide" />
      <Fab act="route" icon="route" label="Draw a route" word="Route" />
      <ReliefTools />
      <ReliefButton />
      <LayersButton />
    </div>
  </>
);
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
            {week && view?.weekRows && <WeekRows />}
          </Safe>
        </div>
      </div>
      <Safe>{!view?.timeless && <TimeBar />}</Safe>
    </div>
  );
}
export function Phone() {
  const { pane, page } = S;
  const { Top = Corners, Low = pane ? null : Tools, hidesLegend = false } = paneView(pane) ?? {};
  return (
    <>
      <Signal />
      <Top />
      <WindHeight />
      <div class="low">
        <div class="floats">
          {Low && <Low />}
          {!hidesLegend && !page && <Key />}
          {(!pane || feed().invented) && <Credit />}
        </div>
        {pane === 'launch' && <Question />}
        <Panel />
      </div>
    </>
  );
}
