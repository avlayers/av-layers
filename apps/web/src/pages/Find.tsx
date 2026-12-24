/** Find: launches, towns, summits and positions, spelled badly or not. Nothing typed: the launches next to you. */
import { known, valueOf, type Found } from '@av/feed';
import { distance, latLon, REASONS, WAITING, xy } from '@av/pilot';
import type { IconName } from '@av/tokens/icons';
import { Blank, Button, Chevrons, Icon, IconButton, Mark } from '@av/ui';
import { want } from '../core/places.ts';
import { define, render } from '../core/run.ts';
import { S } from '../core/state.ts';
import { chosen, feed, judge, kindOf, U } from '../core/world.ts';
import { flyTo } from '../map/camera.ts';
import { placeIn } from './coords.ts';

const SIGN: Readonly<Record<Exclude<Found['kind'], 'launch'>, IconName>> = {
  town: 'home',
  summit: 'pyramid',
  spot: 'pin'
};
const here = () => latLon(S.me ?? [S.map.x, S.map.y]);
const goTo = ({ lat, lon }: Found['place'], name = ''): string => `${lat},${lon},${name}`;

function Results({ found }: { readonly found: readonly Found[] }) {
  const launches = found.filter(({ kind }) => kind === 'launch');
  const hours = known(
    feed().hoursAt(
      launches.map(item => listed(item) ?? item.place),
      Math.round(S.t),
      chosen()
    )
  );
  const from = S.me ?? [S.map.x, S.map.y];
  return (
    <>
      {found.map(item => {
        const { kind, name, place } = item;
        const at = xy(place.lat, place.lon);
        const far = U().distance(distance(from, at));
        if (kind !== 'launch')
          return (
            <button key={`${kind}${name}${at.join()}`} class="line" data-act={`go-${kind}:${goTo(place, name)}`}>
              <Icon id={SIGN[kind]} size={24} weight={2} />
              <b>{name}</b>
              <span>{far}</span>
            </button>
          );
        const spot = listed(item);
        const look = spot && judge(spot, hours && hours[launches.indexOf(item)]);
        const call = look?.call ?? WAITING;
        const { verdict, soft, reason } = call;
        return (
          <button key={`launch${at.join()}`} class="line" data-act={`go-launch:${goTo(place, name)}`}>
            <Mark kind={kindOf(call)} size={26} soft={soft} />
            <b>{name}</b>
            <span>
              {verdict === 'ok' && look?.facts?.climb ? (
                <Chevrons climb={look.facts.climb} size={20} />
              ) : (
                reason && verdict !== 'unknown' && <Icon id={REASONS[reason].icon} size={20} weight={2.2} />
              )}
              {far}
            </span>
          </button>
        );
      })}
    </>
  );
}
/** The launch behind a result, if the map around it has come in; its slope and winds decide the mark. */
function listed({ place }: Found) {
  const [x, y] = xy(place.lat, place.lon);
  const near = valueOf(feed().launches([x - 2, y - 2, x + 2, y + 2])) ?? [];
  return near.find(spot => Math.abs(spot.lat - place.lat) < 1e-4 && Math.abs(spot.lon - place.lon) < 1e-4) ?? null;
}

export function Find() {
  const text = S.query;
  const at = placeIn(text);
  const found = at ? null : feed().find(text, here());
  return (
    <>
      <header class="page-head">
        <IconButton act="shut" icon="back" label="Back" size={26} weight={2.6} />
        <input
          class="find"
          data-type="search"
          value={text}
          aria-label="Launch, town or coordinates"
          autoComplete="off"
          autoCapitalize="off"
          spellcheck={false}
          enterKeyHint="search"
        />
        <IconButton act="find-near" icon="near" label="Near me" pressed={!!S.me} />
      </header>
      <div data-scroll>
        {at && (
          <button class="line" data-act={`go-spot:${goTo(at)}`}>
            <Icon id="pin" size={26} weight={2.1} />
            <b>
              {at.lat.toFixed(4)}, {at.lon.toFixed(4)}
            </b>
          </button>
        )}
        {found?.state === 'ready' && <Results found={found.value} />}
        {found?.state === 'ready' && !found.value.length && (
          <div class="empty">
            <Icon id="search" size={40} weight={1.8} />
            <Button act="search:" label="Clear">
              <Icon id="close" size={20} weight={2.6} />
            </Button>
          </div>
        )}
        {found?.state === 'blank' && <Blank icon="search" label="Search is not reachable" act="retry" size="pane" />}
        {text && !at && !feed().finds.includes('summit') && (
          <Blank icon="pyramid" label="Summits are not in the search yet" />
        )}
      </div>
    </>
  );
}
const place = (text: string): readonly [lat: number, lon: number, name: string] => {
  const [lat = NaN, lon = NaN, ...name] = text.split(',');
  return [Number(lat), Number(lon), name.join(',')];
};
define({
  search(text) {
    S.query = text;
  },
  'find-near'() {
    if (S.me) {
      S.query = '';
      return;
    }
    navigator.geolocation?.getCurrentPosition(
      ({ coords }) => {
        S.me = xy(coords.latitude, coords.longitude);
        S.query = '';
        render();
      },
      () => {},
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 60_000 }
    );
  },
  'go-launch'(text) {
    const [lat, lon, name] = place(text);
    S.full = null;
    want({ lat, lon }, name);
    flyTo(xy(lat, lon), Math.max(S.map.k, 1.3));
  },
  'go-spot'(text) {
    const [lat, lon] = place(text);
    S.full = null;
    want({ lat, lon });
    flyTo(xy(lat, lon), 2);
  },
  'go-town'(text) {
    const [lat, lon] = place(text);
    S.full = null;
    S.pane = 'board';
    S.board = 'view';
    flyTo(xy(lat, lon), 1.5);
  },
  /** Names of summits sit a little beside the highest ground: go to the top. */
  'go-summit'(text) {
    const [lat, lon, name] = place(text);
    const at = xy(lat, lon);
    const relief = valueOf(feed().relief([at[0] - 8, at[1] - 8, at[0] + 8, at[1] + 8], 40));
    let best = at;
    let high = -Infinity;
    if (relief)
      for (let j = -4; j <= 4; j++)
        for (let i = -4; i <= 4; i++) {
          const z = relief.at(at[0] + i, at[1] + j);
          if (z !== null && z > high) {
            high = z;
            best = [at[0] + i, at[1] + j];
          }
        }
    S.full = null;
    want(latLon(best), name);
    flyTo(best, 1.6);
  }
});
