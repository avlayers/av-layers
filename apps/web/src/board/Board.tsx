/** My launches, or every launch on the map: best first, one strip of hours each. By day when the week is open. */
import { Fab, Icon } from '@av/ui';
import { openPane } from '../core/cover.ts';
import { act, define } from '../core/run.ts';
import { S } from '../core/state.ts';
import { dayOf, hourOf } from '../core/time.ts';
import { LayersButton } from '../parts/doors.tsx';
import type { PaneView } from '../parts/panes.ts';
import { spotById } from '../places/known.ts';
import { openSpot } from '../places/open.ts';
import { DayRow } from './DayRow.tsx';
import { rows } from './rows.ts';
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
      <button aria-pressed={S.pair} data-act="pair" aria-label="Landing wind under each launch">
        Landing
      </button>
    )}
    <button data-act="show:find" aria-label="Add a launch">
      <Icon id="plus" size={21} weight={2.6} />
    </button>
  </div>
);
const Empty = () => (
  <button class="board-none" data-act="show:find" aria-label="Add a launch">
    <Icon id="star" size={30} />
    <Icon id="plus" size={22} weight={2.6} />
  </button>
);
function Board({ w }: { readonly w: number }) {
  const isMine = S.board === 'mine';
  const day = dayOf(S.t);
  const list = rows(isMine, day);
  return (
    <>
      <Names isMine={isMine} />
      <div class="board-list" data-list data-scroll>
        {list.map(({ spot, look, bars }, i) =>
          S.week ? (
            <WeekRow key={spot.id} spot={spot} look={look} w={w} open={day} isMine={isMine} />
          ) : (
            <DayRow key={spot.id} spot={spot} look={look} bars={bars} w={w} day={day} isFirst={i === 0} />
          )
        )}
        {!list.length && <Empty />}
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
    S.pair = !S.pair;
  },
  /** One launch on one day, from the rows of the week. */
  cell(text) {
    const at = text.lastIndexOf(',');
    const spot = spotById(text.slice(0, at));
    S.t = Number(text.slice(at + 1)) * 24 + hourOf(S.t);
    if (spot) openSpot(spot);
  }
});
export const boardPane: PaneView = { Body: Board, Low };
