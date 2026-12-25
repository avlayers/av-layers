/** Search results. Nearby launches show their verdict for the current hour. */
import { valueOf, type Found } from '@av/feed';
import { distance, isWarning, REASONS, WAITING, xy, type Spot } from '@av/pilot';
import type { IconName } from '@av/tokens/icons';
import { Chevrons, Icon, Mark } from '@av/ui';
import { assessAll, markOf, type Assessment } from '../../core/assessment.ts';
import { format } from '../../core/format.ts';
import { launchAt } from '../../places/known.ts';
import { goTo } from './commands.ts';
import { searchCentre } from './found.ts';

const ICONS: Readonly<Record<Found['kind'], IconName>> = {
  launch: 'flag',
  town: 'home',
  summit: 'pyramid',
  spot: 'pin'
};
/** The launch of a result; null while the map around it is loading. */
const launchOf = ({ place: { lat, lon } }: Found): Spot | null => valueOf(launchAt(xy(lat, lon)));
/** m */
const awayOf = ({ place }: Found): number => distance(searchCentre(), xy(place.lat, place.lon));
/** Launches show their verdict up to this distance, m. Farther ones would each load another region of map data. */
const NEARBY_M = 100_000;

function Why({ assessment: { call, facts } }: { readonly assessment: Assessment }) {
  const { verdict, reason } = call;
  if (verdict === 'ok' && facts?.climb) return <Chevrons climb={facts.climb} />;
  return isWarning(verdict) && reason ? <Icon id={REASONS[reason].icon} /> : null;
}
/** Many launches have the same name, so it comes with the region. */
const Name = ({ item: { name, area } }: { readonly item: Found }) => (
  <b>
    {name}
    {area && <small>{area}</small>}
  </b>
);
function LaunchLine({ item, assessment }: { readonly item: Found; readonly assessment: Assessment | null }) {
  const call = assessment?.call ?? WAITING;
  return (
    <button class="line" data-act={goTo('launch', item.place, item.name)}>
      <Mark kind={markOf(call)} soft={call.soft} />
      <Name item={item} />
      <span>
        {assessment && <Why assessment={assessment} />}
        {format().distance(awayOf(item))}
      </span>
    </button>
  );
}
const PlaceLine = ({ item }: { readonly item: Found }) => (
  <button class="line" data-act={goTo(item.kind, item.place, item.name)}>
    <Icon id={ICONS[item.kind]} size="lg" />
    <Name item={item} />
    <span>{format().distance(awayOf(item))}</span>
  </button>
);
export function Results({ found }: { readonly found: readonly Found[] }) {
  const nearby = found.filter(item => item.kind === 'launch' && awayOf(item) < NEARBY_M);
  const launches = nearby.flatMap(item => {
    const spot = launchOf(item);
    return spot ? [{ item, spot }] : [];
  });
  const assessments = assessAll(launches.map(({ spot }) => spot));
  return (
    <>
      {found.map(item => {
        const { kind, name, place } = item;
        const key = `${kind}|${name}|${place.lat}|${place.lon}`;
        if (!nearby.includes(item)) return <PlaceLine key={key} item={item} />;
        const assessment = assessments[launches.findIndex(one => one.item === item)] ?? null;
        return <LaunchLine key={key} item={item} assessment={assessment} />;
      })}
    </>
  );
}
