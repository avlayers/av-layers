/** The line of values above the side view of a route: at the selected place, or without one what decides the verdict. */
import { valueOf } from '@av/feed';
import { isWarning, nameOf, passingAt, REASONS, wayReason, type Flight } from '@av/pilot';
import { climbAt } from '@av/sky';
import { Icon } from '@av/ui';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';
import { hourOf } from '../core/time.ts';
import { useBeat } from '../parts/hooks.ts';
import { WindValue } from '../parts/Values.tsx';
import { ZoneAt } from '../parts/ZoneAt.tsx';
import { Climb } from './cells.tsx';
import { metresNow, reasonAt, reliefOf, zonesOf } from './flight.ts';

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
      {reason && !isZone && <em data-verdict={isWarning(verdict) ? verdict : undefined}>{nameOf(reason)}</em>}
    </>
  );
}
/** The values at the wing. What has no room is left out from the end, so a warning comes early. */
function AtPlace({ place, metres }: { readonly place: Place; readonly metres: number }) {
  const { clock, distance, height, rise, units } = format();
  const { at, stretch, t, z } = place;
  const { air, wind, verdict } = stretch;
  const ground = valueOf(reliefOf(S.route.points))?.at(...at) ?? null;
  const climb = air && z !== null ? climbAt(air.lift, z) : 0;
  const reason = <Reason place={place} ground={ground} />;
  return (
    <>
      <b>{clock(hourOf(t))}</b>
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
/** The reason of the verdict, with its time and place. A tap moves the wing there. */
function Worst({ flown }: { readonly flown: Flight }) {
  const { worst } = flown;
  if (!worst?.reason) return <AtPlace place={passingAt(flown, 0)} metres={0} />;
  const { verdict } = worst;
  const metres = reasonAt(flown, worst);
  const { clock, distance } = format();
  return (
    <button data-act={`route-at:${Math.round(metres)}`}>
      <em data-verdict={isWarning(verdict) ? verdict : undefined}>
        <Icon id={REASONS[worst.reason].icon} size="xs" /> {wayReason(worst)}
      </em>
      <span>{clock(hourOf(passingAt(flown, metres).t))}</span>
      <span>{distance(metres)}</span>
    </button>
  );
}
export function RouteValues({ flown }: { readonly flown: Flight }) {
  useBeat();
  const metres = metresNow();
  return (
    <div class="values" role="group" aria-label="Values on the route">
      <div>
        {metres === null ? <Worst flown={flown} /> : <AtPlace place={passingAt(flown, metres)} metres={metres} />}
      </div>
    </div>
  );
}
