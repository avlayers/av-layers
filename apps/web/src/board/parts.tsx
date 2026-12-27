/** What the list of launches has on the pane of a phone and beside the map: its rows, and what is above and below them. */
import { LOADING } from '@av/feed';
import { Button, Toggle } from '@av/ui';
import { dayLabel } from '../core/clock.ts';
import { isWide } from '../core/size.ts';
import { S } from '../core/state.ts';
import { dayOf, DAYS, weekDays } from '../core/time.ts';
import { useLoadedRows } from '../parts/loadedRows.ts';
import { Nothing } from '../parts/Nothing.tsx';
import { Tabs } from '../parts/Tabs.tsx';
import { barsFor, isSavedList, launchesHere, rows, type Rows } from './rows.ts';

/** The rows of the open list. Each loads its hours when it comes into view. */
export function useList(...how: Parameters<typeof useLoadedRows>) {
  const isSaved = isSavedList();
  const { list, isLoaded } = useLoadedRows(...how);
  const all = rows(isSaved);
  const barsAt = (row: number, day: number) => (isLoaded(row) ? barsFor(all, row, day) : LOADING);
  return { list, isSaved, all, barsAt };
}
const LISTS = [
  { id: 'view', name: 'In view' },
  { id: 'saved', name: 'Saved' }
];
const WEEK = `${DAYS} days`;
export const Names = ({ isSaved }: { readonly isSaved: boolean }) => (
  <div class="board-names">
    <Tabs of={LISTS} open={isSaved ? 'saved' : 'view'} act="list" />
    {/* the wide layout always has seven days */}
    {!isWide() && (
      <Toggle act="list-week" label={WEEK} on={S.week}>
        {WEEK}
      </Toggle>
    )}
  </div>
);
/** Above rows with seven days. */
export function DayNames() {
  const open = dayOf(S.t);
  return (
    <div class="board-days">
      {weekDays(open).map(day => (
        <button key={day} data-act={`day:${day}`} aria-current={day === open ? 'true' : undefined}>
          {dayLabel(day).short}
        </button>
      ))}
    </div>
  );
}
function Empty({ isSaved }: { readonly isSaved: boolean }) {
  const here = launchesHere();
  if (!isSaved && here.state !== 'ready') return <Nothing of={here} />;
  return (
    <div class="board-none">
      {isSaved ? 'No saved launches' : 'No launches in view'}
      <Button act="show:search" label="Search">
        Search
      </Button>
    </div>
  );
}
/** Why the list is empty, or how many launches it leaves out. */
export function Foot({ isSaved, of: { shown, more } }: { readonly isSaved: boolean; readonly of: Rows }) {
  if (!shown.length) return <Empty isSaved={isSaved} />;
  if (!more) return null;
  return (
    <p class="board-more">
      +{more} <small>zoom in</small>
    </p>
  );
}
