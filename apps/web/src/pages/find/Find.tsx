/** Find: launches, towns, summits and positions, spelled badly or not. Nothing typed: the launches next to you. */
import { latLon } from '@av/pilot';
import { Blank, Button, Icon, IconButton } from '@av/ui';
import { S } from '../../core/state.ts';
import { feed, isHere } from '../../core/world.ts';
import { goTo } from './commands.ts';
import { placeIn } from './coords.ts';
import { Results } from './Results.tsx';

const Field = () => (
  <header class="page-head">
    <IconButton act="shut" icon="back" label="Back" size={26} weight={2.6} />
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
    <IconButton act="find-near" icon="near" label="Near me" pressed={isHere()} />
  </header>
);
const NoneFound = () => (
  <div class="empty">
    <Icon id="search" size={40} weight={1.8} />
    <Button act="search:" label="Clear">
      <Icon id="close" size={20} weight={2.6} />
    </Button>
  </div>
);
/** What somebody typed is a position. */
const Position = ({ at }: { readonly at: { readonly lat: number; readonly lon: number } }) => (
  <button class="line" data-act={goTo('spot', at)}>
    <Icon id="pin" size={26} weight={2.1} />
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
      {found.state === 'blank' && <Blank icon="search" label="Search is not reachable" act="retry" size="pane" />}
      {query && !hasSummits && <Blank icon="pyramid" label="Summits are not in the search yet" />}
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
