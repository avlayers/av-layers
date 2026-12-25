/** The open glide as a shared picture. */
import { latLon, VERDICTS, verdictText } from '@av/pilot';
import { placed } from '@av/sky/svg';
import { runAt } from '../../core/forecast.ts';
import { format } from '../../core/format.ts';
import { glideWing, S } from '../../core/state.ts';
import { glideNow, glideReason } from '../../glide/model.ts';
import { glideProfile } from '../../glide/profile.ts';
import { card, foot, FOOT_H, head, headHeight, SHOT_W, timeText, type Shot } from './card.ts';

const SIDE_H = 150;
/** Null without a goal, and for a goal that is too far to calculate. */
export function glideShot(): Shot | null {
  const now = glideNow();
  if (!now?.line) return null;
  const { line, start, map, zones, verdict, soft } = now;
  const { altitude, distance, wind, units } = format();
  const arrival = line.ok && line.arrivalHeight >= 0 ? `Arrives ${altitude(line.arrivalHeight)} up` : 'Too low';
  /* without a wind the arrival is not known */
  const title = now.wind === null ? VERDICTS.unknown : arrival;
  const why = glideReason(now);
  const where = `${start.spot?.name || 'Glide'}, ${distance(line.metres)}, ${timeText(S.t)}`;
  const text = { verdict, soft, title, line: why && why !== title ? `${why}. ${where}` : where };
  const top = headHeight(text);
  const side = glideProfile(line, { start, relief: map.relief, zones }, SHOT_W, SIDE_H);
  const under = top + SIDE_H;
  const { ratio, speed } = glideWing(S);
  const content =
    head(text) +
    placed({ y: top }, side) +
    foot(under + 18, `${ratio}:1, ${wind(speed)} ${units.wind}`, runAt(latLon(start.at), S.t));
  const said = verdictText(verdict, why);
  return card(content, under + FOOT_H, [said, ...(said.includes(title) ? [] : [title]), where].join('. '));
}
