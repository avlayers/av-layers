/** The open glide in words. */
import { format, glideWing, S, timeText } from '@av/state';
import { glideNow, type GlideNow } from '../../glide/model.ts';
import { glideGround } from '../../glide/start.ts';
import { arrivalText, glideReason, lengthText } from '../../glide/texts.ts';
import { limitsText } from '../limits.ts';
import { sentence } from './sentence.ts';

/** The length of the glide, and the height at its goal. The verdict says why it does not arrive, and without a wind the height is not known. */
function pathTexts(now: GlideNow): readonly string[] {
  const { line } = now;
  const length = lengthText(now);
  if (!length) return [];
  return [line?.ok && line.hasWind ? `${length}, ${arrivalText(line)}` : length];
}
/** As for a known feed value, undefined while loading, null when unavailable. */
export function glideText(): string | null | undefined {
  const now = glideNow();
  if (!now) return glideGround()?.state === 'blank' ? null : undefined;
  const { wind, units } = format();
  const { ratio, speed } = glideWing(S);
  const still = S.glide.isWindless ? ', still air' : '';
  return sentence({
    call: now,
    why: glideReason(now),
    place: now.start.spot?.name || 'Glide',
    time: timeText(S.t),
    facts: [
      ...pathTexts(now),
      `Glide ratio ${ratio}:1 at ${wind(speed)} ${units.wind}${still}`,
      `Limits: ${limitsText()}`
    ]
  });
}
