/** Search results. Nearby launches show their verdict for the current hour. */
import { valueOf, type Found } from '@av/feed';
import { isWarning, REASONS, WAITING, xy, type Spot } from '@av/pilot';
import type { IconName } from '@av/tokens/icons';
import { Chevrons, Icon, Mark } from '@av/ui';
import { assessAll, markOf, type Assessment } from '../../core/assessment.ts';
import { format } from '../../core/format.ts';
import { launchAt } from '../../core/placeat.ts';
import type { Result } from './found.ts';

const ICONS: Readonly<Record<Found['kind'], IconName>> = {
  launch: 'flag',
  town: 'home',
  summit: 'pyramid',
  spot: 'pin'
};
/** The launch of a result; null while the map around it is loading. */
const launchOf = ({ place: { lat, lon } }: Result): Spot | null => valueOf(launchAt(xy(lat, lon)));
/** Launches show their verdict up to this distance, m. Farther ones would each load another region of map data. */
const NEARBY_M = 100_000;

function Why({ assessment: { call, facts } }: { readonly assessment: Assessment }) {
  const { verdict, reason } = call;
  if (verdict === 'ok' && facts?.climb) return <Chevrons climb={facts.climb} />;
  return isWarning(verdict) && reason ? <Icon id={REASONS[reason].icon} /> : null;
}
/** Many launches have the same name, so it comes with the region. */
const Name = ({ item: { name, area } }: { readonly item: Result }) => (
  <b>
    {name}
    {area && <small>{area}</small>}
  </b>
);
const Away = ({ item: { away, isSaved } }: { readonly item: Result }) => (
  <>
    {isSaved && <Icon id="star" filled />}
    {format().distance(away)}
  </>
);
function LaunchLine({ item, assessment }: { readonly item: Result; readonly assessment: Assessment | null }) {
  const call = assessment?.call ?? WAITING;
  return (
    <button class="line" data-act={item.act}>
      <Mark kind={markOf(call)} soft={call.soft} />
      <Name item={item} />
      <span>
        {assessment && <Why assessment={assessment} />}
        <Away item={item} />
      </span>
    </button>
  );
}
const PlaceLine = ({ item }: { readonly item: Result }) => (
  <button class="line" data-act={item.act}>
    <Icon id={ICONS[item.kind]} size="lg" />
    <Name item={item} />
    <span>
      <Away item={item} />
    </span>
  </button>
);
export function Results({ found }: { readonly found: readonly Result[] }) {
  const nearby = found.filter(item => item.kind === 'launch' && item.away < NEARBY_M);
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
