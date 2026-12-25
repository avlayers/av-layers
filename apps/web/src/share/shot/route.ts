/** The open route as a shared picture: on the map and from the side. */
import { valueOf } from '@av/feed';
import { callText, latLon, REASONS } from '@av/pilot';
import { drawing, placed } from '@av/sky/svg';
import { capital } from '../../core/bar.ts';
import { dayLabel } from '../../core/clock.ts';
import { runAt } from '../../core/forecast.ts';
import { format } from '../../core/format.ts';
import { S } from '../../core/state.ts';
import { dayOf, hourOf } from '../../core/time.ts';
import { miniLine } from '../../map/mini.ts';
import { landsAt, reliefOf, routeNow, zonesOf } from '../../route/flight.ts';
import { routeProfile } from '../../route/profile.ts';
import { limitsName } from '../limits.ts';
import { card, foot, FOOT_H, head, headHeight, SHOT_W, type Shot } from './card.ts';

const MAP_H = 214;
const SIDE_H = 104;
/** Null while the ground or the forecast is loading. */
export function routeShot(): Shot | null {
  const { points } = S.route;
  const flown = routeNow();
  const relief = valueOf(reliefOf(points));
  if (!flown || !relief) return null;
  const { distance, clock } = format();
  const { verdict, soft, reason, metres } = flown;
  const title = `${distance(metres)}, start ${clock(hourOf(S.t))}`;
  const landing = `Lands about ${clock(hourOf(landsAt(flown)))}, ${dayLabel(dayOf(S.t)).long}`;
  const text = { verdict, soft, title, line: reason ? `${landing}. ${REASONS[reason].name}` : landing };
  const top = headHeight(text);
  const map = drawing('', { width: SHOT_W, height: MAP_H }, miniLine(points, SHOT_W, MAP_H));
  const side = routeProfile(flown, { points, relief, zones: zonesOf(points).zones }, SHOT_W, SIDE_H);
  const under = top + MAP_H + SIDE_H;
  const content =
    head(text) +
    placed({ y: top }, map) +
    placed({ y: top + MAP_H }, side) +
    foot(under + 18, capital(`${limitsName()} limits`), runAt(latLon(points[0]!), S.t));
  return card(content, under + FOOT_H, `${callText(flown)}. ${title}. ${landing}`);
}
