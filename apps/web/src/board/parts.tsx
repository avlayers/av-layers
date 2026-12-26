/** Above and below the rows of a list of launches, on the pane of a phone and beside the map. */
import { Button, Icon } from '@av/ui';
import { isWide } from '../core/size.ts';
import { Nothing } from '../parts/Nothing.tsx';
import { launchesHere, type Rows } from './rows.ts';

export const Names = ({ isSaved }: { readonly isSaved: boolean }) => (
  <div class="board-names">
    <button aria-pressed={!isSaved} data-act="list:view">
      In view
    </button>
    <button aria-pressed={isSaved} data-act="list:saved">
      Saved
    </button>
    <span />
    {/* the wide layout has the search above the list */}
    {!isWide() && (
      <button data-act="show:search" aria-label="Add launch">
        <Icon id="plus" bold />
      </button>
    )}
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
