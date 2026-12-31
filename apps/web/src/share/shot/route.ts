/** The open route as a shared picture: on the map and from the side. */
import { valueOf } from '@av/feed';
import { latLon, wayReason } from '@av/pilot';
import { drawing } from '@av/sky/svg';
import { CLEARANCE, format, keptRoute, runAt, S, timeText } from '@av/state';
import { roughText, speedName } from '../../route/text.ts';
import { landsAt, reliefOf, routeNow, speedNow, zonesOf } from '@av/state/route';
import { miniLine } from '../../map/mini.ts';
import { nameOfLine } from '../../map/near.ts';
import { routeProfile } from '../../route/profile.ts';
import { limitsText } from '../limits.ts';
import { shot, SHOT_W, type Shot } from './card.ts';

const MAP_H = 214;
const SIDE_H = 104;
/** Null while the ground or the forecast is loading. */
export function routeShot(): Shot | null {
  const { points } = S.route;
  const flown = routeNow();
  const relief = valueOf(reliefOf(points));
  if (!flown || !relief) return null;
  const { distance, clock, wind, units } = format();
  const end = landsAt(flown);
  const arrival = end === null ? '' : `–${roughText(clock(end), flown.rough.at(-1)!)}`;
  return shot({
    call: flown,
    why: flown.worst ? wayReason(flown.worst) : '',
    place: keptRoute(points)?.name ?? nameOfLine(points),
    time: `${timeText(S.t)}${arrival}, ${distance(flown.metres)}`,
    art: [
      [drawing('', { width: SHOT_W, height: MAP_H }, miniLine(points, SHOT_W, MAP_H)), MAP_H],
      [routeProfile(flown, { points, relief, zones: zonesOf(points).zones }, SHOT_W, SIDE_H), SIDE_H]
    ],
    facts: [
      ...(S.route.controlled ? [CLEARANCE] : []),
      `${speedName()} ${wind(speedNow())} ${units.wind}`,
      `Limits: ${limitsText()}`
    ],
    run: runAt(latLon(points[0]!), S.t)
  });
}
