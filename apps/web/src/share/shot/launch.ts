/** One launch at one hour, with its day under it. */
import { sayWhy, VERDICTS, type Spot } from '@av/pilot';
import { sayDay } from '../../core/bar.ts';
import { launchBars } from '../../core/bars.ts';
import { dayOf, hourOf } from '../../core/time.ts';
import { look, runAt } from '../../core/world.ts';
import { picture } from '../../paint/picture.ts';
import { numbered } from '../../paint/strip.ts';
import { capital } from '../../paint/text.ts';
import { limitsName } from '../limits.ts';
import { card, foot, FOOT_H, head, headHeight, inLight, INSET, inside, SHOT_W, stamp, type Shot } from './card.ts';

const PICTURE_H = 186;
const STRIP_H = 42;
/** Around the strip, px. */
const GAP = 8;

function dayArt(spot: Spot, t: number, y: number): string {
  const bars = launchBars(spot, dayOf(t));
  const wide = SHOT_W - INSET * 2;
  const strip = inside(numbered(bars, wide, STRIP_H, Math.round(hourOf(t))), INSET, y + GAP, wide, STRIP_H);
  const words = capital(`${sayDay(bars)}, ${limitsName()} limits`);
  return strip + foot(y + GAP + STRIP_H + 18, words, runAt(spot, t));
}
/** `hasDay: false` leaves the day out, for a page that has a real bar there. */
export function launchShot(spot: Spot, t: number, hasDay = true): Shot {
  const now = look(spot, t);
  const { verdict, soft, reason } = now.call;
  const line = sayWhy(now.call);
  const words = { verdict, soft, title: VERDICTS[verdict], line, place: spot.name, time: stamp(t) };
  const top = headHeight(words);
  const art = inLight(() => picture(spot, t, now, { w: SHOT_W, h: PICTURE_H, id: 'shot' }));
  const under = top + PICTURE_H;
  const body = head(words) + inside(art, 0, top, SHOT_W, PICTURE_H) + (hasDay ? dayArt(spot, t, under) : '');
  const h = under + (hasDay ? STRIP_H + FOOT_H + 10 : 0);
  return card(body, h, `${spot.name}, ${stamp(t)}: ${VERDICTS[verdict]}${reason ? `, ${line.toLowerCase()}` : ''}`);
}
