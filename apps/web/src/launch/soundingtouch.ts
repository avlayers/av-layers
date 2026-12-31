/** A touch on the sounding: the height it picks for the values above it, and what is there. */
import type { Spot } from '@av/pilot';
import { clamp } from '@av/air/math';
import { beat, dayOf, hourOf, S, splitCommand, wholeHour } from '@av/state';
import { explainedAt, touchedAt } from '@av/charts';
import { explain, slider } from '../dom/touch.ts';
import { viewOf } from '../paint/view.ts';

/** The height at a position in the picture, 0 to 1. */
export const heightIn = (spot: Spot, y: number, h: number): number => touchedAt(viewOf(spot), clamp(y) * h, h);
/* a drag up or down moves the height of the values above the picture */
slider('column', {
  move({ y, arg }) {
    if (S.site) S.probe = heightIn(S.site, y, Number(arg));
    beat();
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
