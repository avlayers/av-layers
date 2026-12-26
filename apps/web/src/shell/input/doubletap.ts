/** The first tap of a double tap can move another element under the finger. The second one counts only for the element of the first. */
import { DOUBLE_TAP_PX } from '@av/map';

/** Longest time between the two taps, ms. */
const WITHIN_MS = 350;
interface Tap {
  readonly ms: number;
  readonly x: number;
  readonly y: number;
  readonly on: string | null;
}
let last: Tap | null = null;

export const isOnMap = ({ target }: Event): boolean =>
  target instanceof Element && target.closest('[data-map]') !== null;
/** What a tap is for: the map with its marks, or the command of an element. */
const subjectOf = (event: Event): string | null =>
  isOnMap(event) ? 'map' : ((event.target as Element).closest<HTMLElement>('[data-act]')?.dataset['act'] ?? null);
/** Called for each tap on the map, and for each one that runs a command. */
export function rememberTap(event: MouseEvent): void {
  last = { ms: event.timeStamp, x: event.clientX, y: event.clientY, on: subjectOf(event) };
}
/** Whether a touch is the second tap of a double tap, on something that the first one brought here. */
export function isStray(event: PointerEvent): boolean {
  if (!last || event.timeStamp - last.ms > WITHIN_MS) return false;
  if (Math.hypot(event.clientX - last.x, event.clientY - last.y) > DOUBLE_TAP_PX) return false;
  return subjectOf(event) !== last.on;
}
