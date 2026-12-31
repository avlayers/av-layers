/** The line of values above the side view of a route: at the selected place, or without one what decides the verdict. */
import { valueOf } from '@av/feed';
import { isWarning, nameOf, passingAt, REASONS, wayReason, type Flight } from '@av/pilot';
import { climbAt } from '@av/air';
import { Sign } from '@av/ui';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';
import { useBeat } from '../parts/hooks.ts';
import { WindValue } from '../parts/Values.tsx';
import { ZoneAt } from '../parts/ZoneAt.tsx';
import { Climb } from './cells.tsx';
import { metresNow, reasonAt, reliefOf, timeAt, warningsOn, zonesOf } from './flight.ts';

type Place = ReturnType<typeof passingAt>;
interface PlaceProps {
  readonly place: Place;
  /** Height of the ground, m above the sea; null if it is not known. */
  readonly ground: number | null;
}
/** What is against the stretch, or the airspace at the wing. */
function Reason({ place: { at, stretch, z }, ground }: PlaceProps) {
  const { reason, verdict } = stretch;
  const { zones } = zonesOf(S.route.points);
  const isZone = reason === 'airspace';
  return (
    <>
      {z !== null && <ZoneAt at={at} z={z} ground={ground ?? 0} zones={zones} isWarning={isZone} />}
      {reason && !isZone && (
        <Sign icon={REASONS[reason].icon} name={nameOf(reason)} verdict={isWarning(verdict) ? verdict : undefined} />
      )}
    </>
  );
}
/** The values at the wing. What has no room is left out from the end, so a warning comes early. */
function AtPlace({
  place,
  metres,
  time
}: {
  readonly place: Place;
  readonly metres: number;
  readonly time: number | null;
}) {
  const { clock, distance, height, rise, units } = format();
  const { at, stretch, z } = place;
  const { air, wind, verdict } = stretch;
  const ground = valueOf(reliefOf(S.route.points))?.at(...at) ?? null;
  const climb = air && z !== null ? climbAt(air.lift, z) : 0;
  const reason = <Reason place={place} ground={ground} />;
  return (
    <>
      <b>{time === null ? '–' : clock(time)}</b>
      <span>{distance(metres)}</span>
      {z !== null && (
        <span>
          {height(z)} <small>{units.height}</small>
        </span>
      )}
      {isWarning(verdict) && reason}
      {z !== null && ground !== null && (
        <span>
          +{rise(Math.max(0, z - ground))} <small>AGL</small>
        </span>
      )}
      {air && <WindValue wind={wind} />}
      {climb > 0 && <Climb rate={climb} />}
      {!isWarning(verdict) && reason}
    </>
  );
}
/** The warnings, each with its time. A tap moves the wing there. */
function Warnings({ flown, of }: { readonly flown: Flight; readonly of: ReturnType<typeof warningsOn> }) {
  const { clock, distance } = format();
  return of.map(part => {
    const { reason, verdict } = part;
    const metres = reasonAt(flown, part);
    const name = wayReason(part);
    const at = timeAt(flown, metres);
    const time = at === null ? '–' : clock(at);
    const act = `route-at:${Math.round(metres)}`;
    return (
      <button
        key={name}
        data-act={act}
        aria-label={at === null ? `${name}, ${distance(metres)}` : `${name}, ${time}, ${distance(metres)}`}
      >
        <Sign icon={REASONS[reason!].icon} name={name} verdict={isWarning(verdict) ? verdict : undefined} />
        <span>{time}</span>
      </button>
    );
  });
}
export function RouteValues({ flown }: { readonly flown: Flight }) {
  useBeat();
  const metres = metresNow();
  const warnings = metres === null ? warningsOn(flown) : [];
  return (
    <div class="values" role="group" aria-label="Values on the route">
      <div>
        {warnings.length ? (
          <Warnings flown={flown} of={warnings} />
        ) : (
          <AtPlace place={passingAt(flown, metres ?? 0)} metres={metres ?? 0} time={timeAt(flown, metres ?? 0)} />
        )}
      </div>
    </div>
  );
}
