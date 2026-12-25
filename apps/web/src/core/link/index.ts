/**
 * The address of what is on the screen. It speaks the words of the old app's links, so one link opens the same place, hour, route or glide in
 * both; what only the new app has uses names the old one ignores.
 */
import type { Clock } from '@av/feed';
import { clamp } from '@av/sky/math';
import { dayOf, DAYS, heldToDay, hourOf } from '../time.ts';

export { isLayer } from './names.ts';
export { readLink, type Linked } from './read.ts';
export { writeLink } from './write.ts';
export { scaleOfZoom } from './zoom.ts';

/** The hour a link means, inside what the bar of time can show. */
export const linkedHour = (clock: Clock, ms: number): number => {
  const t = clock.t(ms);
  return clamp(dayOf(t), -1, DAYS - 1) * 24 + heldToDay(hourOf(t));
};
