/** The open glide as a shared picture. */
import { latLon } from '@av/pilot';
import { timeText } from '../../core/clock.ts';
import { runAt } from '../../core/forecast.ts';
import { format } from '../../core/format.ts';
import { glideWing, S } from '../../core/state.ts';
import { glideNow, type GlideNow } from '../../glide/model.ts';
import { glideProfile } from '../../glide/profile.ts';
import { fieldNear } from '../../glide/start.ts';
import { arrivalText, glideReason, lengthText } from '../../glide/texts.ts';
import { limitsText } from '../limits.ts';
import { shot, SHOT_W, type Shot } from './card.ts';

const SIDE_H = 150;
/** The length of the glide, or without a goal the area in reach. */
function reachText(now: GlideNow): string {
  const { line, goal, wind } = now;
  if (!goal) return `Reach ${lengthText(now)}`;
  /* the verdict says why a glide does not arrive, and without a wind the arrival is not known */
  return line?.ok && wind !== null ? `${lengthText(now)}, ${arrivalText(line)}` : lengthText(now);
}
function sideOf({ line, start, map, zones }: GlideNow): readonly (readonly [string, number])[] {
  if (!line) return [];
  const land = { start, relief: map.relief, zones };
  return [[glideProfile(line, land, SHOT_W, SIDE_H, { hasHandle: false }), SIDE_H]];
}
/** Null while it is loading. */
export function glideShot(): Shot | null {
  const now = glideNow();
  if (!now) return null;
  const { start, goal } = now;
  const { wind, units } = format();
  const from = start.spot?.name || 'Glide';
  const to = goal && fieldNear(goal)?.name;
  const { ratio, speed } = glideWing(S);
  const still = S.glide.still ? ', still air' : '';
  return shot({
    call: now,
    why: glideReason(now) || undefined,
    place: to ? `${from} to ${to}` : from,
    time: timeText(S.t),
    art: sideOf(now),
    facts: [
      reachText(now),
      `Glide ratio ${ratio}:1 at ${wind(speed)} ${units.wind}${still}`,
      `Limits: ${limitsText()}`
    ],
    run: runAt(latLon(start.at), S.t)
  });
}
