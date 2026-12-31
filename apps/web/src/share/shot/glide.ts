/** The open glide as a shared picture. */
import { latLon } from '@av/pilot';
import { timeText } from '../../core/clock.ts';
import { runAt } from '../../core/forecast.ts';
import { format } from '../../core/format.ts';
import { glideWing, S } from '../../core/state.ts';
import { glideNow, type GlideNow } from '../../glide/model.ts';
import { glideProfile } from '../../glide/profile.ts';
import { arrivalText, glideReason, lengthText } from '../../glide/texts.ts';
import { limitsText } from '../limits.ts';
import { shot, SHOT_W, type Shot } from './card.ts';

const SIDE_H = 150;
/** Position of the wing on the path, as a share. */
const WING_AT = 0.5;
/** The length of the glide, and the height at its goal. The verdict says why it does not arrive, and without a wind the height is not known. */
function pathTexts(now: GlideNow): readonly string[] {
  const { line } = now;
  const length = lengthText(now);
  if (!length) return [];
  return [line?.ok && line.hasWind ? `${length}, ${arrivalText(line)}` : length];
}
function sideOf({ line, start, map, zones }: GlideNow): readonly (readonly [string, number])[] {
  if (!line) return [];
  const land = { start, relief: map.relief, zones };
  const along = line.hasWind ? line.metres * WING_AT : undefined;
  return [[glideProfile(line, land, SHOT_W, SIDE_H, { along, hasHandle: false }), SIDE_H]];
}
/** Null while it is loading. */
export function glideShot(): Shot | null {
  const now = glideNow();
  if (!now) return null;
  const { start } = now;
  const { wind, units } = format();
  const { ratio, speed } = glideWing(S);
  const still = S.glide.still ? ', still air' : '';
  return shot({
    call: now,
    why: glideReason(now),
    place: start.spot?.name || 'Glide',
    time: timeText(S.t),
    art: sideOf(now),
    facts: [
      ...pathTexts(now),
      `Glide ratio ${ratio}:1 at ${wind(speed)} ${units.wind}${still}`,
      `Limits: ${limitsText()}`
    ],
    run: runAt(latLon(start.at), S.t)
  });
}
