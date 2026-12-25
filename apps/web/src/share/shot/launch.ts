/** A launch at one hour as a shared picture, with its day below. */
import { reasonText, VERDICTS, type Spot } from '@av/pilot';
import { placed } from '@av/sky/svg';
import { assess } from '../../core/assessment.ts';
import { capital, dayVerdictText } from '../../core/bar.ts';
import { launchBars } from '../../core/bars.ts';
import { runAt } from '../../core/forecast.ts';
import { dayOf, hourOf } from '../../core/time.ts';
import { picture } from '../../paint/picture.ts';
import { numberedStrip } from '../../paint/strip.ts';
import { limitsName } from '../limits.ts';
import { card, foot, FOOT_H, head, headHeight, INSET, SHOT_W, timeText, type Shot } from './card.ts';

const PICTURE_H = 186;
const STRIP_H = 42;
/** Free space above the strip, px. */
const GAP = 8;

function dayArt(spot: Spot, t: number, y: number): string {
  const bars = launchBars(spot, dayOf(t));
  const strip = numberedStrip(bars, SHOT_W - INSET * 2, STRIP_H, Math.round(hourOf(t)));
  const text = capital(`${dayVerdictText(bars)}, ${limitsName()} limits`);
  return placed({ x: INSET, y: y + GAP }, strip) + foot(y + GAP + STRIP_H + 18, text, runAt(spot, t));
}
/** Without `hasDay` it has no strip and no foot, for a page with a time bar. */
export function launchShot(spot: Spot, t: number, hasDay = true): Shot {
  const now = assess(spot, t);
  const { verdict, soft, reason } = now.call;
  const line = reasonText(now.call);
  const text = { verdict, soft, title: VERDICTS[verdict], line, place: spot.name, time: timeText(t) };
  const top = headHeight(text);
  const under = top + PICTURE_H;
  const content =
    head(text) +
    placed({ y: top }, picture(spot, t, now, { w: SHOT_W, h: PICTURE_H, id: 'shot' })) +
    (hasDay ? dayArt(spot, t, under) : '');
  const h = under + (hasDay ? STRIP_H + FOOT_H + 10 : 0);
  return card(
    content,
    h,
    `${spot.name}, ${timeText(t)}: ${VERDICTS[verdict]}${reason ? `, ${line.toLowerCase()}` : ''}`
  );
}
