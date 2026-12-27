/** The list of launches, saved ones or those on the map, best first, with the hours of the open day or with seven days. */
import { Fab } from '@av/ui';
import { soonBars } from '../core/bar.ts';
import { moveList, openPane } from '../core/navigation.ts';
import { act, beforeDraw, define } from '../core/run.ts';
import { isWide } from '../core/size.ts';
import { S } from '../core/state.ts';
import { dayOf, hourOf } from '../core/time.ts';
import { useLoadedRows } from '../parts/loadedRows.ts';
import type { PaneView } from '../parts/panes.ts';
import { spotById } from '../places/known.ts';
import { openSpot } from '../places/open.ts';
import { DayRow } from './DayRow.tsx';
import { Foot, Names } from './parts.tsx';
import { barsFor, isSavedList, rows, startList } from './rows.ts';
import { WeekRow } from './WeekRow.tsx';

/** Least height of a row, px. */
const ROW_H = 52;
/** Where the list was when something opened over it. */
const kept = { top: 0 };
function Board({ w }: { readonly w: number }) {
  const isSaved = isSavedList();
  const day = dayOf(S.t);
  const { list, isLoaded } = useLoadedRows(ROW_H, kept);
  const all = rows(isSaved);
  const { shown } = all;
  const barsAt = (i: number, one: number) => (isLoaded(i) ? barsFor(shown[i]!.spot, one) : soonBars());
  return (
    <>
      <Names isSaved={isSaved} />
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
        <Foot isSaved={isSaved} of={all} />
      </div>
    </>
  );
}
const Left = () => <Fab act="board" icon="list" label="Launches" word="Launches" on />;
/* a window with the open pane can get wide */
beforeDraw(moveList);
define({
  /** Opens and closes the list: a pane on a phone, and beside the map in the wide layout. */
  board() {
    if (S.pane === 'board') {
      act('leave');
      return;
    }
    startList();
    kept.top = 0;
    if (isWide()) S.hasList = !S.hasList;
    else openPane('board');
  },
  list(which) {
    S.board = which === 'view' ? 'view' : 'saved';
    startList();
  },
  /** Seven days or the hours of one day in each row. */
  'list-week'() {
    S.week = !S.week;
  },
  /** Opens a launch on a day of the week: `id,day`. */
  cell(text) {
    const at = text.lastIndexOf(',');
    const spot = spotById(text.slice(0, at));
    if (spot) openSpot(spot, { t: Number(text.slice(at + 1)) * 24 + hourOf(S.t) });
  }
});
export const boardPane: PaneView = { Body: Board, Left, scrolls: true, half: true };
