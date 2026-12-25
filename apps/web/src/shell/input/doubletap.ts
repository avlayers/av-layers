/** The first tap of a double tap can move another element under the finger. The second one counts only for the element of the first. */
import { DOUBLE_TAP_PX } from '@av/map';

/** Longest time between the two taps, ms. */
const WITHIN_MS = 350;
interface Tap {
  readonly ms: number;
  readonly x: number;
  readonly y: number;
  readonly act: string;
}
let last: Tap | null = null;

/** Called for each tap that ran a command. */
export function rememberTap({ timeStamp, clientX, clientY }: MouseEvent, act: string): void {
  last = { ms: timeStamp, x: clientX, y: clientY, act };
}
/** Whether a touch is the second tap of a double tap, on an element that the first one brought here. */
export function isStray({ timeStamp, clientX, clientY, target }: PointerEvent): boolean {
  if (!last || timeStamp - last.ms > WITHIN_MS) return false;
  if (Math.hypot(clientX - last.x, clientY - last.y) > DOUBLE_TAP_PX) return false;
  return (target as Element).closest<HTMLElement>('[data-act]')?.dataset['act'] !== last.act;
}
