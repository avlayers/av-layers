/** The open route in words. */
import { wayReason } from '@av/pilot';
import { CLEARANCE, format, keptRoute, S, timeText } from '@av/state';
import { nameOfLine } from '../../map/near.ts';
import { awaited, landsAt, roughText, routeNow, speedName, speedNow } from '../../route/flight.ts';
import { limitsText } from '../limits.ts';
import { sentence } from './sentence.ts';

/** As for a known feed value, undefined while loading, null when unavailable. */
export function routeText(): string | null | undefined {
  const { points } = S.route;
  const flown = routeNow();
  if (!flown) return awaited(points)?.state === 'blank' ? null : undefined;
  const { distance, clock, wind, units } = format();
  const end = landsAt(flown);
  const arrival = end === null ? '' : `–${roughText(clock(end), flown.rough.at(-1)!)}`;
  return sentence({
    call: flown,
    why: flown.worst ? wayReason(flown.worst) : '',
    place: keptRoute(points)?.name ?? nameOfLine(points),
    time: `${timeText(S.t)}${arrival}, ${distance(flown.metres)}`,
    facts: [
      ...(S.route.controlled ? [CLEARANCE] : []),
      `${speedName()} ${wind(speedNow())} ${units.wind}`,
      `Limits: ${limitsText()}`
    ]
  });
}
