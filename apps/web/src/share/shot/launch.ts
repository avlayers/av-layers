/** One launch at one hour, with its day under it. */
import { longest, REASONS, VERDICTS, type Reason, type Spot, type Verdict } from '@av/pilot';
import { fromTo, type Bars } from '../../core/bar.ts';
import { launchBars } from '../../core/bars.ts';
import { dayOf, hourOf, HOURS } from '../../core/time.ts';
import { look } from '../../core/world.ts';
import { picture } from '../../paint/picture.ts';
import { numbered } from '../../paint/strip.ts';
import { limitsName } from '../limits.ts';
import { card, foot, FOOT_H, head, headHeight, inLight, INSET, inside, SHOT_W, stamp, type Shot } from './card.ts';

const PICTURE_H = 186;
const STRIP_H = 42;
/** Around the strip, px. */
const GAP = 8;

/** The day in a few words. */
export function saysOf(bars: Bars): string {
  const hours = bars.map((bar, i) => [HOURS[i]!, bar] as const);
  const ok = longest(hours, 'ok');
  if (ok) return `In limits ${fromTo(ok)}`;
  const has = (verdict: Verdict): boolean => bars.some(bar => bar.verdict === verdict);
  if (has('care')) return 'Care all day';
  return has('no') ? 'No all day' : 'Not known';
}
function whyOf(verdict: Verdict, reason: Reason | null): string {
  if (reason) return REASONS[reason].name;
  return verdict === 'ok' ? 'All checks pass' : 'No forecast here';
}
function dayArt(spot: Spot, t: number, y: number): string {
  const bars = launchBars(spot, dayOf(t));
  const wide = SHOT_W - INSET * 2;
  const strip = inside(numbered(bars, wide, STRIP_H, Math.round(hourOf(t))), INSET, y + GAP, wide, STRIP_H);
  return strip + foot(y + GAP + STRIP_H + 18, `${saysOf(bars)}, ${limitsName()} limits`);
}
/** `hasDay: false` leaves the day out, for a page that has a real bar there. */
export function launchShot(spot: Spot, t: number, hasDay = true): Shot {
  const now = look(spot, t);
  const { verdict, soft, reason } = now.call;
  const line = whyOf(verdict, reason);
  const words = { verdict, soft, title: VERDICTS[verdict], line, place: spot.name, time: stamp(t) };
  const top = headHeight(words);
  const art = inLight(() => picture(spot, t, now, { w: SHOT_W, h: PICTURE_H, id: 'shot' }));
  const under = top + PICTURE_H;
  const body = head(words) + inside(art, 0, top, SHOT_W, PICTURE_H) + (hasDay ? dayArt(spot, t, under) : '');
  const h = under + (hasDay ? STRIP_H + FOOT_H + 10 : 0);
  return card(body, h, `${spot.name}, ${stamp(t)}: ${VERDICTS[verdict]}${reason ? `, ${line.toLowerCase()}` : ''}`);
}
