/** The list of launches, saved ones or those on the map, best first. By day, or by week. */
import { Button, Fab, Icon } from '@av/ui';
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

const Names = ({ isSaved }: { readonly isSaved: boolean }) => (
  <div class="board-names">
    <button aria-pressed={isSaved} data-act="list:saved">
      Saved
    </button>
    <button aria-pressed={!isSaved} data-act="list:view">
      In view
    </button>
    <span />
    {!S.week && (
      <button aria-pressed={S.sideBySide} data-act="pair" aria-label="Landing wind">
        Landing
      </button>
    )}
    <button data-act="show:search" aria-label="Add launch">
      <Icon id="plus" bold />
    </button>
  </div>
);
function Empty({ isSaved }: { readonly isSaved: boolean }) {
  const here = launchesHere();
  if (!isSaved && here.state !== 'ready') return <Nothing of={here} />;
  const [text, label] = isSaved ? ['No saved launches', 'Add launch'] : ['No launches in view', 'Search'];
  return (
    <div class="board-none">
      {text}
      <Button act="show:search" label={label}>
        {label}
      </Button>
    </div>
  );
}
/** Least height of a row, px. */
const ROW_H = 52;
function Board({ w }: { readonly w: number }) {
  const isSaved = S.board === 'saved';
  const day = dayOf(S.t);
  const { list, isLoaded } = useLoadedRows(ROW_H);
  const { shown, more } = rows(isSaved, isLoaded);
  const barsAt = (i: number, one: number) => (isLoaded(i) ? barsFor(shown[i]!.spot, one, isSaved) : soonBars());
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
        {!shown.length && <Empty isSaved={isSaved} />}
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
      <Fab act="board" icon="star" label="Saved launches" on />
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
