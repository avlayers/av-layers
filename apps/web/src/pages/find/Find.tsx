/** The search for launches, towns, summits and coordinates. Without text it lists the nearest launches. */
import { latLon } from '@av/pilot';
import { Blank, Button, Icon, IconButton } from '@av/ui';
import { feed } from '../../core/feed.ts';
import { hasPosition, S } from '../../core/state.ts';
import { goTo } from './commands.ts';
import { placeIn } from './coords.ts';
import { Results } from './Results.tsx';

const Field = () => (
  <header class="page-head">
    <IconButton act="shut" icon="back" label="Back" bold />
    <input
      class="find"
      data-type="search"
      data-focus
      value={S.query}
      aria-label="Launch, town or coordinates"
      autoComplete="off"
      autoCapitalize="off"
      spellcheck={false}
      enterKeyHint="search"
    />
    <IconButton act="find-near" icon="near" label="Near me" pressed={hasPosition()} />
  </header>
);
const NoneFound = () => (
  <div class="empty">
    <Icon id="search" size="xl" />
    <Button act="search:" label="Clear">
      <Icon id="close" bold />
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
function Search() {
  const { query, me, map } = S;
  const found = feed().find(query, latLon(me?.at ?? [map.x, map.y]));
  const hasSummits = feed().finds.includes('summit');
  return (
    <>
      {found.state === 'ready' && (found.value.length ? <Results found={found.value} /> : <NoneFound />)}
      {found.state === 'blank' && <Blank icon="search" label="Search not available" act="retry" size="pane" />}
      {query && !hasSummits && <Blank icon="pyramid" label="No summits in the search yet" />}
    </>
  );
}
export function Find() {
  const at = placeIn(S.query);
  return (
    <>
      <Field />
      <div data-scroll>{at ? <Position at={at} /> : <Search />}</div>
    </>
  );
}
