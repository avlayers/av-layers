/** Above and below the rows of a list of launches, on the pane of a phone and beside the map. */
import { Button, Segments } from '@av/ui';
import { isWide } from '../core/size.ts';
import { S } from '../core/state.ts';
import { DAYS } from '../core/time.ts';
import { daysOptions } from '../parts/daysOptions.ts';
import { Nothing } from '../parts/Nothing.tsx';
import { launchesHere, type Rows } from './rows.ts';

const DAY_OPTIONS = daysOptions([1, DAYS]);
export const Names = ({ isSaved }: { readonly isSaved: boolean }) => (
  <div class="board-names">
    <button aria-pressed={!isSaved} data-act="list:view">
      In view
    </button>
    <button aria-pressed={isSaved} data-act="list:saved">
      Saved
    </button>
    <span />
    {/* the wide layout always has seven days */}
    {!isWide() && <Segments act="list-days:" value={String(S.week ? DAYS : 1)} options={DAY_OPTIONS} label="Days" />}
  </div>
);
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
