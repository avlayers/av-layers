/** A phone: buttons over the map, one pane, the bar of time. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import { Fab, Icon, Loading } from '@av/ui';
import { forecastAt } from '../core/bars.ts';
import { paneWidth } from '../core/size.ts';
import { S } from '../core/state.ts';
import { dayOf } from '../core/time.ts';
import { clockNow, feed, runOn, U, weekOf } from '../core/world.ts';
import { Key } from '../layers/Key.tsx';
import { WindHeight } from '../layers/WindHeight.tsx';
import { LayersButton, ReliefButton, ReliefTools } from '../parts/doors.tsx';
import { attachPane, isTight } from '../parts/pane/index.ts';
import { paneView } from '../parts/panes.ts';
import { TimeBar } from '../timebar/TimeBar.tsx';
import { WeekRows } from '../timebar/WeekRows.tsx';
import { Credit } from './Credit.tsx';
import { YouButton } from './YouButton.tsx';

/** Loading, no signal, or a late forecast: what is wrong, and from when the numbers on the screen are. */
function Signal() {
  const at = forecastAt();
  if (!at || weekOf(at).state === 'loading') return <Loading label="Loading the forecast" />;
  const run = runOn(dayOf(S.t), at);
  const hour = run && U().clock(clockNow().t(run.cycle));
  if (!feed().online)
    return (
      <div class="signal" role="status" aria-label="No signal. This is the forecast on your phone">
        <Icon id="off" size={18} weight={2.4} />
        {hour}
      </div>
    );
  if (!run?.late) return null;
  return (
    <div class="signal" role="status" data-late aria-label="The newer forecast is late. This is the one before">
      <Icon id="clock" size={18} weight={2.5} />
      {hour}
    </div>
  );
}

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
      <Fab act="near" icon="near" label="Where I am" on={!!S.me} word="Me" />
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
          {view && <view.Body w={paneWidth()} />}
          {week && hasRows() && <WeekRows />}
        </div>
      </div>
      {!view?.timeless && <TimeBar />}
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
