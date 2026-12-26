/** The open route as a shared picture: on the map and from the side. */
import { valueOf } from '@av/feed';
import { latLon, wayReason, type Pos } from '@av/pilot';
import { drawing } from '@av/sky/svg';
import { timeText } from '../../core/clock.ts';
import { runAt } from '../../core/forecast.ts';
import { format } from '../../core/format.ts';
import { S } from '../../core/state.ts';
import { hourOf } from '../../core/time.ts';
import { miniLine } from '../../map/mini.ts';
import { nameAround } from '../../map/near.ts';
import { launchOfTurnpoint } from '../../core/placeat.ts';
import { landsAt, reliefOf, routeNow, zonesOf } from '../../route/flight.ts';
import { routeProfile } from '../../route/profile.ts';
import { limitsText } from '../limits.ts';
import { endName } from '../names.ts';
import { shot, SHOT_W, type Shot } from './card.ts';

const MAP_H = 214;
const SIDE_H = 104;
/** The name it was saved with, else its start and its end. */
function nameOf(points: readonly Pos[]): string {
  const [from, to] = [points[0]!, points.at(-1)!];
  const start = valueOf(launchOfTurnpoint(from))?.name || nameAround(from);
  const end = endName(to);
  return S.route.name || (start === end ? start : `${start} to ${end}`);
}
/** Null while the ground or the forecast is loading. */
export function routeShot(): Shot | null {
  const { points, speed, overGround } = S.route;
  const flown = routeNow();
  const relief = valueOf(reliefOf(points));
  if (!flown || !relief) return null;
  const { distance, clock, wind, units } = format();
  return shot({
    call: flown,
    why: flown.worst ? wayReason(flown.worst) : '',
    place: `${nameOf(points)}, ${distance(flown.metres)}`,
    time: `${timeText(S.t)}–${clock(hourOf(landsAt(flown)))}`,
    art: [
      [drawing('', { width: SHOT_W, height: MAP_H }, miniLine(points, SHOT_W, MAP_H)), MAP_H],
      [routeProfile(flown, { points, relief, zones: zonesOf(points).zones }, SHOT_W, { h: SIDE_H }), SIDE_H]
    ],
    facts: [`Mean ${overGround ? 'ground speed' : 'airspeed'} ${wind(speed)} ${units.wind}`, `Limits: ${limitsText()}`],
    run: runAt(latLon(points[0]!), S.t)
  });
}
