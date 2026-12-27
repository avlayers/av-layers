/** A launch at one hour as a shared picture, with its day below. */
import type { Spot } from '@av/pilot';
import { placed } from '@av/sky/svg';
import { assess } from '../../core/assessment.ts';
import { dayVerdictText, type Bars } from '../../core/bar.ts';
import { launchBars } from '../../core/bars.ts';
import { timeText } from '../../core/clock.ts';
import { runAt } from '../../core/forecast.ts';
import { format } from '../../core/format.ts';
import { barHour, dayOf } from '../../core/time.ts';
import { picture } from '../../paint/picture.ts';
import { numberedStrip } from '../../paint/strip.ts';
import { limitsText } from '../limits.ts';
import { INSET, shot, SHOT_W, type Shot } from './card.ts';

const PICTURE_H = 186;
const STRIP_H = 42;
/** Free space above the strip, px. */
const GAP = 8;

const stripArt = (bars: Bars, t: number): string =>
  placed({ x: INSET, y: GAP }, numberedStrip(bars, SHOT_W - INSET * 2, STRIP_H, barHour(t)));
/** The name of a place, and the height of a wing over it. */
const nameOf = ({ name, aloft }: Spot): string =>
  aloft === undefined ? name : `${name}, ${format().height(aloft)} ${format().units.height}`;
/** Without `hasDay` it has no strip and no foot, for a page with a time bar. */
export function launchShot(spot: Spot, t: number, hasDay = true): Shot {
  const now = assess(spot, t);
  const bars = launchBars(spot, dayOf(t));
  const hour = picture(spot, t, now, { w: SHOT_W, h: PICTURE_H, id: 'shot', hasUnits: true });
  return shot({
    call: now.call,
    place: nameOf(spot),
    time: timeText(t),
    art: [[hour, PICTURE_H], ...(hasDay ? [[stripArt(bars, t), GAP + STRIP_H] as const] : [])],
    facts: hasDay ? [dayVerdictText(bars), `Limits: ${limitsText()}`] : [],
    run: runAt(spot, t)
  });
}
