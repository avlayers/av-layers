/** The open glide from the side. */
import { latLon } from '@av/pilot';
import { S } from '../../core/state.ts';
import { runAt, U } from '../../core/world.ts';
import { glideNow, whyOf } from '../../glide/model.ts';
import { glideProfile } from '../../glide/profile.ts';
import { card, foot, FOOT_H, head, headHeight, inLight, inside, SHOT_W, stamp, type Shot } from './card.ts';

const SIDE_H = 150;
/** null without a goal, and when it is farther than any wing gets. */
export function glideShot(): Shot | null {
  const now = glideNow();
  if (!now?.line) return null;
  const { line, start, map, zones, verdict, soft } = now;
  const { altitude, distance, wind, units } = U();
  const title = line.ok && line.arrive >= 0 ? `Arrives ${altitude(line.arrive)} up` : 'Too low';
  const why = whyOf(now);
  const reason = why && why !== title ? `${why}. ` : '';
  const where = `${reason}${start.spot?.name || 'Glide'}, ${distance(line.metres)}, ${stamp(S.t)}`;
  const words = { verdict, soft, title, line: where };
  const top = headHeight(words);
  const land = { start, relief: map.relief, zones };
  const side = inLight(() => glideProfile(line, land, SHOT_W, SIDE_H));
  const under = top + SIDE_H;
  const { ratio, speed } = S.wing;
  const run = runAt(latLon(start.at), S.t);
  const body =
    head(words) +
    inside(side, 0, top, SHOT_W, SIDE_H) +
    foot(under + 18, `${ratio}:1, ${wind(speed)} ${units.wind}`, run);
  return card(body, under + FOOT_H, `${title}. ${where}`);
}
