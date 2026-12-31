/** The days in the picture of the sky, and their movement when others come in. */
import { clamp, mix } from '@av/air/math';
import { animate, beat, beforeDraw, dayOf, DAYS, firstBarDay, isStill, isWide, S } from '@av/state';
import { durations } from '@av/tokens';
import type { Change, Shown } from '../paint/sky/index.ts';

let shown: Shown = { from: 0, span: 1 };
/** The days of the state. They stay during a drag, and while the open one is among them. */
function daysNow(): Shown {
  const { span } = S;
  const day = dayOf(S.t);
  if (span === 1) return { from: day, span };
  if (span !== shown.span) return { from: clamp(day - 1, firstBarDay(), firstBarDay() + DAYS - span), span };
  return S.scrub ? shown : { from: clamp(shown.from, day - span + 1, day), span };
}
/** While other days come in. */
let change: Change | null = null;
export const isOnDays = (): boolean => S.page !== null || isWide();
/** Whether the days were in the picture at the last draw. */
let wereShown = false;
beforeDraw(() => {
  const last = shown;
  shown = daysNow();
  const canMove = wereShown;
  wereShown = S.pane === 'launch' && isOnDays() && !S.play;
  if (!canMove || !wereShown || isStill() || (last.from === shown.from && last.span === shown.span)) return;
  const from = change ? mix(change.before.from, last.from, change.share) : last.from;
  const before = { ...last, from };
  change = { before, share: 0 };
  animate('spin', durations.day + durations.perDay * Math.min(3, Math.abs(shown.from - from)), share => {
    change = share < 1 ? { before, share } : null;
    beat('page');
  });
});
export const daysInPicture = (): { readonly shown: Shown; readonly change: Change | null } => ({ shown, change });
