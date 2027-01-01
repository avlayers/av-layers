/** A touch on the sounding: the height it picks for the values above it, and what is there. */
import type { Spot } from '@av/pilot';
import { clamp } from '@av/air/math';
import { update, beat, cursorOver, dayOf, format, hourOf, S, splitCommand, wholeHour } from '@av/state';
import { explainedAt, touchedAt, type View } from '@av/charts';
import { explain, rollback, slider } from '../dom/touch.ts';
import { viewOf } from '../paint/view.ts';

/** The height at a position in the picture, 0 to 1. */
export const heightIn = (spot: Spot, y: number, h: number): number => touchedAt(viewOf(spot), clamp(y) * h, h);
export const heightRange = (view: View, h: number): readonly [number, number] => [
  touchedAt(view, h, h),
  touchedAt(view, 0, h)
];
/* a drag up or down moves the height of the values above the picture */
slider('column', {
  snapshot: () => rollback(S, 'probe'),
  step(by, arg) {
    if (S.site)
      update(S, {
        probe: clamp(cursorOver(S.site) + by * format().turns.height, ...heightRange(viewOf(S.site), Number(arg)))
      });
  },
  move({ y, arg }) {
    if (S.site) update(S, { probe: heightIn(S.site, y, Number(arg)) }, beat);
  }
});
/** What is at the height under a finger that is held, which moves nothing. */
explain('column', (_, clientY, el) => {
  const spot = S.site;
  const { top, height } = el.getBoundingClientRect();
  const [, h] = splitCommand(el.dataset['slide']!);
  if (!spot) return '';
  const t = wholeHour(S.t);
  return explainedAt(viewOf(spot), dayOf(t), hourOf(t), heightIn(spot, (clientY - top) / height, Number(h)));
});
