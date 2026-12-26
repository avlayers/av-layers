/** The list of launches, saved ones or those on the map, best first. By day, or by week. */
import { Fab, Icon } from '@av/ui';
import { soonBars } from '../core/bar.ts';
import { openPane } from '../core/navigation.ts';
import { act, define } from '../core/run.ts';
import { S } from '../core/state.ts';
import { dayOf, hourOf } from '../core/time.ts';
import { LayersButton } from '../parts/doors.tsx';
import { useLoadedRows } from '../parts/loadedRows.ts';
import { Nothing } from '../parts/Nothing.tsx';
import type { PaneView } from '../parts/panes.ts';
import { spotById } from '../places/known.ts';
import { openSpot } from '../places/open.ts';
import { DayRow } from './DayRow.tsx';
import { barsFor, launchesHere, rows } from './rows.ts';
import { WeekRow } from './WeekRow.tsx';

const Names = ({ isMine }: { readonly isMine: boolean }) => (
  <div class="board-names">
    <button aria-pressed={isMine} data-act="list:mine">
      Mine
    </button>
    <button aria-pressed={!isMine} data-act="list:view">
      On this map
    </button>
    <span />
    {!S.week && (
      <button aria-pressed={S.sideBySide} data-act="pair" aria-label="Landing wind under each launch">
        Landing
      </button>
    )}
    <button data-act="show:find" aria-label="Add a launch">
      <Icon id="plus" bold />
    </button>
  </div>
);
function Empty({ isMine }: { readonly isMine: boolean }) {
  const here = launchesHere();
  if (!isMine && here.state !== 'ready') return <Nothing of={here} />;
  return (
    <button class="board-none" data-act="show:find" aria-label="Add a launch">
      <Icon id="star" size="xl" />
      <Icon id="plus" bold />
    </button>
  );
}
/** Least height of a row, px. */
const ROW_H = 52;
function Board({ w }: { readonly w: number }) {
  const isMine = S.board === 'mine';
  const day = dayOf(S.t);
  const { list, isLoaded } = useLoadedRows(ROW_H);
  const { shown, more } = rows(isMine, isLoaded);
  const barsAt = (i: number, one: number) => (isLoaded(i) ? barsFor(shown[i]!.spot, one, isMine) : soonBars());
  return (
    <>
      <Names isMine={isMine} />
      <div class="board-list" data-list data-scroll ref={list}>
        {shown.map(({ spot, assessment }, i) =>
          S.week ? (
            <WeekRow key={spot.id} spot={spot} assessment={assessment} w={w} open={day} bars={one => barsAt(i, one)} />
          ) : (
            <DayRow
              key={spot.id}
              spot={spot}
              assessment={assessment}
              bars={barsAt(i, day)}
              w={w}
              day={day}
              isFirst={i === 0}
            />
          )
        )}
        {!shown.length && <Empty isMine={isMine} />}
        {more > 0 && (
          <p class="board-more">
            +{more} <small>zoom in</small>
          </p>
        )}
      </div>
    </>
  );
}
const Low = () => (
  <>
    <div data-side="left">
      <Fab act="board" icon="star" label="My launches" on />
    </div>
    <div>
      <LayersButton />
    </div>
  </>
);
define({
  board() {
    if (S.pane === 'board') act('close');
    else openPane('board');
  },
  list(which) {
    S.board = which === 'view' ? 'view' : 'mine';
  },
  pair() {
    S.sideBySide = !S.sideBySide;
  },
  /** Opens a launch on a day of the week: `id,day`. */
  cell(text) {
    const at = text.lastIndexOf(',');
    const spot = spotById(text.slice(0, at));
    S.t = Number(text.slice(at + 1)) * 24 + hourOf(S.t);
    if (spot) openSpot(spot);
  }
});
export const boardPane: PaneView = { Body: Board, Low, hidesLegend: true, scrolls: true, half: true };
