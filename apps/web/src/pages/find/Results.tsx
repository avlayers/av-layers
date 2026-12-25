/** What was found, nearest and best first. A launch says how it is there at the hour on the screen. */
import { known, valueOf, type Found } from '@av/feed';
import { distance, REASONS, squareAround, WAITING, warns, xy, type Spot } from '@av/pilot';
import type { IconName } from '@av/tokens/icons';
import { Chevrons, Icon, Mark } from '@av/ui';
import { S } from '../../core/state.ts';
import { chosen, feed, judge, kindOf, msOf, U, type Look } from '../../core/world.ts';
import { goTo } from './commands.ts';

const SIGNS: Readonly<Record<Exclude<Found['kind'], 'launch'>, IconName>> = {
  town: 'home',
  summit: 'pyramid',
  spot: 'pin'
};
/** Launches are looked up this far around a result, units, and are the same one this close, degrees. */
const AROUND = 2;
const SAME = 1e-4;
/** The launch behind a result, if the map around it has come in; its slope and winds decide the mark. */
function launchOf({ place: { lat, lon } }: Found): Spot | null {
  const near = valueOf(feed().launches(squareAround(xy(lat, lon), AROUND))) ?? [];
  return near.find(spot => Math.abs(spot.lat - lat) < SAME && Math.abs(spot.lon - lon) < SAME) ?? null;
}
function farAway({ place }: Found): string {
  const { me, map } = S;
  return U().distance(distance(me?.at ?? [map.x, map.y], xy(place.lat, place.lon)));
}

/** How strong the climbs are, or why it is not on. */
function Why({ look: { call, facts } }: { readonly look: Look }) {
  const { verdict, reason } = call;
  if (verdict === 'ok' && facts?.climb) return <Chevrons climb={facts.climb} size={20} />;
  return warns(verdict) && reason ? <Icon id={REASONS[reason].icon} size={20} weight={2.2} /> : null;
}
function LaunchLine({ item, look }: { readonly item: Found; readonly look: Look | null }) {
  const call = look?.call ?? WAITING;
  return (
    <button class="line" data-act={goTo('launch', item.place, item.name)}>
      <Mark kind={kindOf(call)} size={26} soft={call.soft} />
      <b>{item.name}</b>
      <span>
        {look && <Why look={look} />}
        {farAway(item)}
      </span>
    </button>
  );
}
function PlaceLine({ item, kind }: { readonly item: Found; readonly kind: keyof typeof SIGNS }) {
  return (
    <button class="line" data-act={goTo(kind, item.place, item.name)}>
      <Icon id={SIGNS[kind]} size={24} weight={2} />
      <b>{item.name}</b>
      <span>{farAway(item)}</span>
    </button>
  );
}
export function Results({ found }: { readonly found: readonly Found[] }) {
  const launches = found.filter(({ kind }) => kind === 'launch').map(item => ({ item, spot: launchOf(item) }));
  const places = launches.map(({ item, spot }) => spot ?? item.place);
  const hours = known(feed().hoursAt(places, msOf(Math.round(S.t)), chosen()));
  return (
    <>
      {found.map(item => {
        const { kind, name, place } = item;
        const key = `${kind}|${name}|${place.lat}|${place.lon}`;
        if (kind !== 'launch') return <PlaceLine key={key} item={item} kind={kind} />;
        const i = launches.findIndex(one => one.item === item);
        const { spot } = launches[i]!;
        return <LaunchLine key={key} item={item} look={spot && judge(spot, hours && hours[i])} />;
      })}
    </>
  );
}
