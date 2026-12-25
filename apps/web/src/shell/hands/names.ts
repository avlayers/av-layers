/** A finger that waits on a sign reads its name. */
import { sayOf } from '../../core/touch.ts';
import { hideTip, showTip } from './tip.ts';

const HOLD_MS = 420;
/** The name stays a moment after the finger left, ms. */
const STAYS_MS = 900;
/** The name of a place in a drawing stands this far above the finger, px. */
const OVER_FINGER = 26;
let waiting: ReturnType<typeof setTimeout> | undefined;
let isShown = false;

/** Shows the name of a sign: what it was given, what the drawing under the finger says, or what screen readers read. */
function show(sign: HTMLElement, drawing: HTMLElement | null, x: number, y: number): void {
  const own = sign.dataset['hold'];
  const say = own === undefined && drawing ? sayOf(drawing) : null;
  const words = own ?? (say ? say(x, y, drawing!) : sign.getAttribute('aria-label')) ?? '';
  if (!words) return;
  isShown = true;
  showTip(words, say ? { x, y: y - OVER_FINGER } : sign);
}
export function waitForName({ target, clientX, clientY }: PointerEvent): void {
  hideTip();
  isShown = false;
  stopWaiting();
  const at = target as Element;
  const sign = at.closest<HTMLElement>('[data-hold],[aria-label],[data-explain]');
  if (!sign || sign.matches('[data-map]')) return;
  const drawing = at.closest<HTMLElement>('[data-explain]');
  waiting = setTimeout(() => show(sign, drawing, clientX, clientY), HOLD_MS);
}
export const stopWaiting = (): void => clearTimeout(waiting);
/** The finger moves: it wants something else than a name. */
export function forgetName(): void {
  stopWaiting();
  hideTip();
}
export const isNameShown = (): boolean => isShown;
export function letNameFade(): void {
  if (isShown) setTimeout(hideTip, STAYS_MS);
}
/** Whether the finger read a name; the tap that ends it means nothing else. */
export function tookName(): boolean {
  const was = isShown;
  isShown = false;
  return was;
}
