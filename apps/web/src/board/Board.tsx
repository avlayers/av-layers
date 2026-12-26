/** The list of launches, saved ones or those on the map, best first. By day, or by week. */
import { Fab } from '@av/ui';
import { soonBars } from '../core/bar.ts';
import { openPane } from '../core/navigation.ts';
import { act, define } from '../core/run.ts';
import { S } from '../core/state.ts';
import { dayOf, hourOf } from '../core/time.ts';
import { LayersButton } from '../parts/doors.tsx';
import { useLoadedRows } from '../parts/loadedRows.ts';
import type { PaneView } from '../parts/panes.ts';
import { spotById } from '../places/known.ts';
import { openSpot } from '../places/open.ts';
import { DayRow } from './DayRow.tsx';
import { Foot, Names } from './parts.tsx';
import { barsFor, isSavedList, rows } from './rows.ts';
import { WeekRow } from './WeekRow.tsx';

/** Least height of a row, px. */
const ROW_H = 52;
function Board({ w }: { readonly w: number }) {
  const isSaved = isSavedList();
  const day = dayOf(S.t);
  const { list, isLoaded } = useLoadedRows(ROW_H);
  const all = rows(isSaved, isLoaded);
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
const Low = () => (
  <>
    <div data-side="left">
      <Fab act="board" icon="list" label="Launches" on />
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
    S.board = which === 'view' ? 'view' : 'saved';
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
