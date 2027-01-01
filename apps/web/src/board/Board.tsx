/** The list of launches, saved ones or those on the map, best first, with the hours of the open day or with seven days. */
import { dayOf, S } from '@av/state/view';
import { Fab } from '@av/ui';
import type { PaneView } from '../parts/panes.ts';
import { kept } from './commands.ts';
import { DayRow } from './DayRow.tsx';
import { DayNames, Foot, Names, useList } from './parts.tsx';
import { WeekRow } from './WeekRow.tsx';

/** Least height of a row, px. */
const ROW_H = 52;
function Board({ w }: { readonly w: number }) {
  const day = dayOf(S.t);
  const { list, isSaved, all, barsAt } = useList(ROW_H, kept);
  return (
    <>
      <Names isSaved={isSaved} />
      {S.week && <DayNames />}
      <div class="board-list" data-list data-scroll ref={list}>
        {all.shown.map(({ spot, assessment }, i) =>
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
export const boardPane: PaneView = { Body: Board, Left, scrolls: true, half: true };
