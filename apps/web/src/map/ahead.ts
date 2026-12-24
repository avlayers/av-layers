/** The hour after this one loads before anybody turns to it, on the side the clock was last turned to: the marks of the map are then there at once. */
import { chosen, feed, viewBox } from '../core/world.ts';
import { S } from '../core/state.ts';
import { dayOf, FIRST_HOUR, hourOf, LAST_HOUR } from '../core/time.ts';

interface Link {
  readonly saveData?: boolean;
  readonly effectiveType?: string;
}
const sparse = (): boolean => {
  const { saveData, effectiveType = '' } = (navigator as Navigator & { connection?: Link }).connection ?? {};
  return !!saveData || effectiveType.includes('2g');
};

export const nextHour = (t: number, step: 1 | -1): number => {
  const hour = Math.round(hourOf(t)) + step;
  const day = dayOf(t);
  return hour > LAST_HOUR
    ? (day + 1) * 24 + FIRST_HOUR
    : hour < FIRST_HOUR
      ? (day - 1) * 24 + LAST_HOUR
      : day * 24 + hour;
};
let before = NaN;
let step: 1 | -1 = 1;
/** Called with every drawing of the map; `waits` while the hour on the screen is not all there itself. */
export function lookAhead(waits: boolean): void {
  if (S.t !== before) {
    step = S.t < before ? -1 : 1;
    before = S.t;
  }
  if (!waits && !sparse()) feed().launchHours(viewBox(), nextHour(S.t, step), chosen());
}
