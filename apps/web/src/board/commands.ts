/** Commands of the list of launches. */
import { update, act, beforeDraw, define, hourOf, isWide, moveList, openPane, S } from '@av/state';
import { spotById } from '../places/known.ts';
import { openSpot } from '../places/open.ts';
import { keepOrder, startList } from './rows.ts';

/** Where the list was when something opened over it. */
export const kept = { top: 0 };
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
    if (isWide()) update(S, { hasList: !S.hasList });
    else openPane('board');
  },
  list(which) {
    update(S, { board: which === 'view' ? 'view' : 'saved' });
    startList();
  },
  /** Seven days or the hours of one day in each row. */
  'list-week'() {
    update(S, { week: !S.week });
  },
  /** Opens a launch on a day of the week: `id,day`. */
  cell(text) {
    const at = text.lastIndexOf(',');
    const spot = spotById(text.slice(0, at));
    const t = Number(text.slice(at + 1)) * 24 + hourOf(S.t);
    keepOrder(t);
    if (spot) openSpot(spot, { t });
  }
});
