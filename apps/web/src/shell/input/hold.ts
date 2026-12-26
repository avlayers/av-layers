/** A long press, or the mouse at rest, shows the name of an element or the explanation of a position in a drawing. */
import { HOLD_MS, TAP_PX } from '@av/map';
import { explanationOf } from '../../core/touch.ts';
import { hideTip, showTip } from './tip.ts';

/** Time until the text is hidden after the release, ms. */
const HIDE_MS = 900;
/** Distance of an explanation above the touch, px. */
const OVER_TOUCH = 26;
/** The start of the hold, or where the mouse came to rest. */
let from: PointerEvent | null = null;
/** Until the text is shown, and after the release until it is hidden. */
let timer: ReturnType<typeof setTimeout> | undefined;
let isShown = false;

/** Shows `data-hold`, or the explanation of the drawing, or the label for screen readers. */
function show(element: HTMLElement, drawing: HTMLElement | null, x: number, y: number): void {
  const name = element.dataset['hold'];
  const explain = name === undefined && drawing ? explanationOf(drawing) : null;
  const text = name ?? (explain ? explain(x, y, drawing!) : element.getAttribute('aria-label')) ?? '';
  if (!text) return;
  isShown = true;
  showTip(text, explain ? { x, y: y - OVER_TOUCH } : element);
}
function start(event: PointerEvent): void {
  cancelHold();
  const at = event.target as Element;
  const element = at.closest<HTMLElement>('[data-hold],[aria-label],[data-explain]');
  if (!element || element.matches('[data-map]')) return;
  const drawing = at.closest<HTMLElement>('[data-explain]');
  from = event;
  timer = setTimeout(() => show(element, drawing, event.clientX, event.clientY), HOLD_MS);
}
const isMouse = ({ pointerType }: PointerEvent): boolean => pointerType === 'mouse';
/** The mouse button is for clicks only. */
export const startHold = (event: PointerEvent): void => (isMouse(event) ? cancelHold() : start(event));
export function hover(event: PointerEvent): void {
  if (isMouse(event) && !event.buttons) start(event);
}
export const endHold = (): void => clearTimeout(timer);
export function cancelHold(): void {
  endHold();
  hideTip();
  from = null;
  isShown = false;
}
/** The mouse has left the page. A finger leaves it at every touch up, and its text stays for a moment. */
export function leaveHold(event: PointerEvent): void {
  if (isMouse(event)) cancelHold();
}
/** A movement cancels the hold of a finger, unless the text is already visible. The mouse has to rest again. */
export function moveHold(event: PointerEvent): void {
  if (from?.pointerId !== event.pointerId) return;
  if (Math.hypot(event.clientX - from.clientX, event.clientY - from.clientY) < TAP_PX) return;
  if (isMouse(event)) start(event);
  else if (!isShown) cancelHold();
}
export const isTipShown = (): boolean => isShown;
export function hideSoon(): void {
  if (isShown) timer = setTimeout(hideTip, HIDE_MS);
}
/** Whether the last touch showed a text. The click after it is ignored. */
export function wasHold(): boolean {
  const was = isShown;
  isShown = false;
  return was;
}
