/** The search for launches, towns, summits and coordinates. Without text it lists the saved places and the nearest launches. */
import { lackOf } from '@av/feed';
import { REASONS } from '@av/pilot';
import { Blank, Button, Icon, IconButton, Loading } from '@av/ui';
import { feed } from '../../core/feed.ts';
import { isWide } from '../../core/size.ts';
import { positionNow, S } from '../../core/state.ts';
import './commands.ts';
import { placeIn } from './coords.ts';
import { foundNow, goTo } from './found.ts';
import { Results } from './Results.tsx';

const Field = () => (
  <header class="page-head">
    <IconButton act="shut" icon="back" label="Back" bold />
    <input
      class="search"
      data-type="search"
      data-focus
      value={S.query}
      aria-label="Launch, town or coordinates"
      placeholder="Launch or town"
      autoComplete="off"
      autoCapitalize="off"
      spellcheck={false}
      enterKeyHint="search"
    />
    <IconButton act="find-near" icon="near" label="Nearby" pressed={positionNow() !== null} />
    {/* the map has them only without a pane */}
    {!isWide() && <IconButton act="show:settings" icon="settings" label="Settings" />}
  </header>
);
/** What the search does not have is named only here. */
const NoneFound = () => (
  <div class="empty">
    <p>Nothing found</p>
    {!feed().finds.includes('summit') && <Blank icon="pyramid" label="Summits: no data" />}
    <Button act="search:" label="Clear">
      Clear
    </Button>
  </div>
);
const Position = ({ at }: { readonly at: { readonly lat: number; readonly lon: number } }) => (
  <button class="line" data-act={goTo('spot', at)}>
    <Icon id="pin" size="lg" />
    <b>
      {at.lat.toFixed(4)}, {at.lon.toFixed(4)}
    </b>
  </button>
);
const { icon, name: label } = REASONS.offline;
const OFFLINE = { icon, label } as const;
const BROKEN = { icon: 'search', label: 'Search not available' } as const;
function Found() {
  const found = foundNow();
  const lack = lackOf(found);
  return (
    <>
      {found.state === 'ready' && (found.value.length ? <Results found={found.value} /> : <NoneFound />)}
      {lack?.state === 'loading' && <Loading label="Loading" />}
      {lack?.state === 'blank' && <Blank {...(feed().online ? BROKEN : OFFLINE)} retry="retry" size="pane" />}
    </>
  );
}
export function Search() {
  const at = placeIn(S.query);
  return (
    <>
      <Field />
      <div data-scroll>{at ? <Position at={at} /> : <Found />}</div>
    </>
  );
}
