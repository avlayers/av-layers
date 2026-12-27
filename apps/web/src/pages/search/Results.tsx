/** Search results. Nearby launches show their verdict for the hour of the map, at which they open. */
import { valueOf, type Found } from '@av/feed';
import { isWarning, REASONS, WAITING, xy, type Spot } from '@av/pilot';
import type { IconName } from '@av/tokens/icons';
import { Icon, Mark } from '@av/ui';
import { assessAll, markOf, type Assessment } from '../../core/assessment.ts';
import { timeText } from '../../core/clock.ts';
import { format } from '../../core/format.ts';
import { launchAt } from '../../core/placeat.ts';
import { positionNow } from '../../core/state.ts';
import { mapHour } from '../../map/tools.ts';
import { Climb } from '../../parts/Climb.tsx';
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

const Why = ({ assessment: { call } }: { readonly assessment: Assessment }) =>
  isWarning(call.verdict) && call.reason ? <Icon id={REASONS[call.reason].icon} /> : null;
/** Many launches have the same name, so it comes with the region. */
const Name = ({ item: { name, area } }: { readonly item: Result }) => (
  <b>
    {name}
    {area && <small>{area}</small>}
  </b>
);
/** Without the position of the pilot it would be the distance from the middle of the map, which nobody asks for. */
const Away = ({ item: { away, isSaved } }: { readonly item: Result }) => (
  <>
    {isSaved && <Icon id="star" filled />}
    {positionNow() && format().distance(away)}
  </>
);
interface LaunchLineProps {
  readonly item: Result;
  /** Null while its place is loading. */
  readonly spot: Spot | null;
  readonly assessment: Assessment | null;
}
function LaunchLine({ item, spot, assessment }: LaunchLineProps) {
  const call = assessment?.call ?? WAITING;
  return (
    <button class="line" data-act={item.act}>
      <Mark kind={markOf(call)} soft={call.soft} />
      <Name item={item} />
      <span>
        {assessment && <Why assessment={assessment} />}
        {spot && <Climb spot={spot} facts={assessment?.facts ?? null} />}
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
  const spots = launches.map(({ spot }) => spot);
  const assessments = assessAll(spots, mapHour());
  return (
    <>
      {nearby.length > 0 && <p class="found-hour">{timeText(mapHour())}</p>}
      {found.map(item => {
        const { kind, name, place } = item;
        const key = `${kind}|${name}|${place.lat}|${place.lon}`;
        if (!nearby.includes(item)) return <PlaceLine key={key} item={item} />;
        const i = launches.findIndex(one => one.item === item);
        return (
          <LaunchLine key={key} item={item} spot={launches[i]?.spot ?? null} assessment={assessments[i] ?? null} />
        );
      })}
    </>
  );
}
