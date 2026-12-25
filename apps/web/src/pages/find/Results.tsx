/** Search results. Launches nearby show their call for the hour on screen. */
import { valueOf, type Found } from '@av/feed';
import { distance, REASONS, WAITING, warns, xy, type Spot } from '@av/pilot';
import type { IconName } from '@av/tokens/icons';
import { Chevrons, Icon, Mark } from '@av/ui';
import { S } from '../../core/state.ts';
import { kindOf, listLooks, U, type Look } from '../../core/world.ts';
import { launchAt } from '../../places/known.ts';
import { goTo } from './commands.ts';

const ICONS: Readonly<Record<Found['kind'], IconName>> = {
  launch: 'flag',
  town: 'home',
  summit: 'pyramid',
  spot: 'pin'
};
/** The launch of a result, or null until the map around it has loaded. */
const launchOf = ({ place: { lat, lon } }: Found): Spot | null => valueOf(launchAt(xy(lat, lon)));
/** Metres from the pilot, or from the middle of the map. */
const awayOf = ({ place }: Found): number => distance(S.me?.at ?? [S.map.x, S.map.y], xy(place.lat, place.lon));
/** Launches up to this far away show their call. Each region farther out would load map data of its own, m. */
const NEARBY_M = 100_000;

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
        {U().distance(awayOf(item))}
      </span>
    </button>
  );
}
const PlaceLine = ({ item }: { readonly item: Found }) => (
  <button class="line" data-act={goTo(item.kind, item.place, item.name)}>
    <Icon id={ICONS[item.kind]} size={24} weight={2} />
    <b>{item.name}</b>
    <span>{U().distance(awayOf(item))}</span>
  </button>
);
export function Results({ found }: { readonly found: readonly Found[] }) {
  const nearby = found.filter(item => item.kind === 'launch' && awayOf(item) < NEARBY_M);
  const launches = nearby.flatMap(item => {
    const spot = launchOf(item);
    return spot ? [{ item, spot }] : [];
  });
  const looks = listLooks(launches.map(({ spot }) => spot));
  return (
    <>
      {found.map(item => {
        const { kind, name, place } = item;
        const key = `${kind}|${name}|${place.lat}|${place.lon}`;
        if (!nearby.includes(item)) return <PlaceLine key={key} item={item} />;
        const look = looks[launches.findIndex(one => one.item === item)] ?? null;
        return <LaunchLine key={key} item={item} look={look} />;
      })}
    </>
  );
}
