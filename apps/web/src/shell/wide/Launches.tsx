/** The left column of the wide layout: launches with their week. */
import { Fab } from '@av/ui';
import { DayNames, Foot, Names, useList } from '../../board/parts.tsx';
import { WeekRow } from '../../board/WeekRow.tsx';
import { BIG } from '../../core/size.ts';
import { S } from '../../core/state.ts';
import { dayOf } from '../../core/time.ts';

/** Width of a week in the list, px. */
const WEEK_W = BIG.list - 8;
/** Least height of a row, px. */
const ROW_H = 58;
/** Opens and closes the list. It is in the corner of the window in both states. */
export const ListButton = () => <Fab act="board" icon="list" label="Launches" word="Launches" on={S.hasList} />;
export function Launches() {
  const day = dayOf(S.t);
  const { site } = S;
  const { list, isSaved, all, barsAt } = useList(ROW_H);
  return (
    <>
      <div class="wide-top">
        <ListButton />
        <Names isSaved={isSaved} />
      </div>
      <DayNames />
      <div data-scroll ref={list}>
        {all.shown.map(({ spot, assessment }, i) => {
          const isOpen = spot.id === site?.id && S.pane === 'launch';
          return (
            <div key={spot.id} data-open={isOpen ? '' : undefined}>
              <WeekRow spot={spot} assessment={assessment} w={WEEK_W} open={day} bars={one => barsAt(i, one)} />
            </div>
          );
        })}
        <Foot isSaved={isSaved} of={all} />
      </div>
    </>
  );
}
