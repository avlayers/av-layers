/** The open glide as a shared picture. */
import { latLon } from '@av/pilot';
import { timeText } from '../../core/clock.ts';
import { runAt } from '../../core/forecast.ts';
import { format } from '../../core/format.ts';
import { glideWing, S } from '../../core/state.ts';
import { glideNow, glideReason } from '../../glide/model.ts';
import { arrivalText, glideProfile } from '../../glide/profile.ts';
import { fieldNear } from '../../glide/start.ts';
import { limitsText } from '../limits.ts';
import { shot, SHOT_W, type Shot } from './card.ts';

const SIDE_H = 150;
/** Null without a goal, and for a goal that is too far to calculate. */
export function glideShot(): Shot | null {
  const now = glideNow();
  if (!now?.line || !now.goal) return null;
  const { line, start, goal, map, zones } = now;
  const { distance, wind, units } = format();
  const from = start.spot?.name || 'Glide';
  const to = fieldNear(goal)?.name;
  const { ratio, speed } = glideWing(S);
  /* without a wind the arrival is not known */
  const arrival = now.wind === null ? '' : `, ${arrivalText(line)}`;
  const side = glideProfile(line, { start, relief: map.relief, zones }, SHOT_W, SIDE_H, { hasHandle: false });
  return shot({
    call: now,
    why: glideReason(now) || undefined,
    place: to ? `${from} to ${to}` : from,
    time: timeText(S.t),
    art: [[side, SIDE_H]],
    facts: [
      `${distance(line.metres)}${arrival}`,
      `Glide ratio ${ratio}:1 at ${wind(speed)} ${units.wind}`,
      `Limits: ${limitsText()}`
    ],
    run: runAt(latLon(start.at), S.t)
  });
}
