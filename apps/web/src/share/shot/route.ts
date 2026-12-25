/** The open route: where, when, and the whole flight from the side. */
import { valueOf } from '@av/feed';
import { ROUTE_REASONS } from '@av/pilot';
import { S } from '../../core/state.ts';
import { dayOf, hourOf } from '../../core/time.ts';
import { dayLabel, U } from '../../core/world.ts';
import { miniLine } from '../../map/mini.ts';
import { landsAt, reliefOf, routeNow, zonesOf } from '../../route/flight.ts';
import { routeProfile } from '../../route/profile.ts';
import { limitsName } from '../limits.ts';
import { card, foot, FOOT_H, head, headHeight, inLight, inside, SHOT_W, type Shot } from './card.ts';

const MAP_H = 214;
const SIDE_H = 104;
const capital = (words: string): string => words.replace(/^./, letter => letter.toUpperCase());
/** null while the ground or the forecast loads. */
export function routeShot(): Shot | null {
  const { points } = S.route;
  const flown = routeNow();
  const relief = valueOf(reliefOf(points));
  if (!flown || !relief) return null;
  const { distance, clock } = U();
  const { verdict, soft, reason, metres } = flown;
  const title = `${distance(metres)}, start ${clock(hourOf(S.t))}`;
  const why = reason && verdict !== 'ok' ? `. ${ROUTE_REASONS[reason].name}` : '';
  const line = `Lands about ${clock(hourOf(landsAt(flown)))}, ${dayLabel(dayOf(S.t)).long}${why}`;
  const words = { verdict, soft, title, line };
  const top = headHeight(words);
  const land = { points, relief, zones: zonesOf(points).zones };
  const side = inLight(() => routeProfile(flown, land, SHOT_W, SIDE_H));
  const map = `<svg y="${top}" width="${SHOT_W}" height="${MAP_H}" viewBox="0 0 ${SHOT_W} ${MAP_H}">${miniLine(points, SHOT_W, MAP_H)}</svg>`;
  const under = top + MAP_H + SIDE_H;
  const body =
    head(words) +
    map +
    inside(side, 0, top + MAP_H, SHOT_W, SIDE_H) +
    foot(under + 18, capital(`${limitsName()} limits`));
  return card(body, under + FOOT_H, `${title}. ${line}`);
}
