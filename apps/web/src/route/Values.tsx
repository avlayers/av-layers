/** The line of values above the side view of a route: at the wing, or while it rests at the start what decides the verdict. */
import { isRestrictive, isUnder, isWarning, limitsOver, nameOf, passingAt, type Flight } from '@av/pilot';
import { minBy } from '@av/sky/math';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';
import { hourOf } from '../core/time.ts';
import { zoneWords } from '../paint/zones.ts';
import { useBeat } from '../parts/hooks.ts';
import { WindValue } from '../parts/Values.tsx';
import { Climb } from './cells.tsx';
import { zonesOf } from './flight.ts';

type Place = ReturnType<typeof passingAt>;
/** A zone this far above or below the wing is named, m. */
const NEAR = 300;
/** The airspace at the wing, or the nearest one above or below it, and the height to its limit. */
function ZoneAt({ at, z, stretch }: Place & { readonly z: number }) {
  const ground = stretch.ground ?? 0;
  const near = zonesOf(S.route.points)
    .zones.filter(zone => isRestrictive(zone) && isUnder(zone, at))
    .map(zone => {
      const limits = limitsOver(zone, ground);
      return { zone, limits, inside: Math.min(z - limits[0], limits[1] - z) };
    })
    .filter(({ inside }) => inside > -NEAR);
  const nearest = minBy(near, ({ inside }) => -inside);
  if (!nearest) return null;
  const { zone, limits, inside } = nearest;
  const side = z < limits[0] ? 'below' : 'above';
  return (
    <em data-verdict={inside > 0 ? 'care' : undefined}>
      {zoneWords(zone, limits, limits[0] <= ground)}, {format().rise(Math.abs(inside))} {inside > 0 ? 'inside' : side}
    </em>
  );
}
function AtWing({ place }: { readonly place: Place }) {
  const { clock, height, units } = format();
  const { stretch, t, z } = place;
  const { air, wind, reason, verdict } = stretch;
  return (
    <>
      <b>{clock(hourOf(t))}</b>
      {z !== null && (
        <span>
          {height(z)} <small>{units.height}</small>
        </span>
      )}
      {air && <WindValue wind={wind} />}
      {air && <Climb rate={air.hour.lift.climb} />}
      {z !== null && <ZoneAt {...place} z={z} />}
      {reason && reason !== 'airspace' && (
        <em data-verdict={isWarning(verdict) ? verdict : undefined}>{nameOf(reason)}</em>
      )}
    </>
  );
}
/** The reason of the verdict, with its time and place. A tap moves the wing there. */
function Worst({ flown }: { readonly flown: Flight }) {
  const { worst } = flown;
  if (!worst?.reason) return <AtWing place={passingAt(flown, 0)} />;
  const { reason, verdict, metres, length } = worst;
  const middle = metres + length / 2;
  const { clock, distance } = format();
  return (
    <button data-act={`route-at:${Math.round(middle)}`}>
      <em data-verdict={isWarning(verdict) ? verdict : undefined}>{nameOf(reason)}</em>
      <span>{clock(hourOf(passingAt(flown, middle).t))}</span>
      <span>{distance(middle)}</span>
    </button>
  );
}
export function RouteValues({ flown }: { readonly flown: Flight }) {
  useBeat();
  const { along } = S.route;
  return (
    <div class="values" role="group" aria-label="Values on the route">
      <div>{along === null ? <Worst flown={flown} /> : <AtWing place={passingAt(flown, along)} />}</div>
    </div>
  );
}
