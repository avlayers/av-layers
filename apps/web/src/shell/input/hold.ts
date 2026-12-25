/** A long press shows the name of an element, or the explanation of a position in a drawing. */
import { HOLD_MS } from '@av/map';
import { explanationOf } from '../../core/touch.ts';
import { hideTip, showTip } from './tip.ts';

/** Time until the text is hidden after the release, ms. */
const HIDE_MS = 900;
/** Distance of an explanation above the touch, px. */
const OVER_TOUCH = 26;
/** A movement of this distance cancels the hold, px. */
const MOVED = 6;
/** The start of the hold. */
let from: PointerEvent | null = null;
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
export function startHold(event: PointerEvent): void {
  cancelHold();
  const at = event.target as Element;
  const element = at.closest<HTMLElement>('[data-hold],[aria-label],[data-explain]');
  if (!element || element.matches('[data-map]')) return;
  const drawing = at.closest<HTMLElement>('[data-explain]');
  from = event;
  timer = setTimeout(() => show(element, drawing, event.clientX, event.clientY), HOLD_MS);
}
export const endHold = (): void => clearTimeout(timer);
export function cancelHold(): void {
  endHold();
  hideTip();
  from = null;
  isShown = false;
}
/** A movement cancels the hold, unless the text is already visible. */
export function moveHold({ pointerId, clientX, clientY }: PointerEvent): void {
  if (from?.pointerId !== pointerId || isShown) return;
  if (Math.hypot(clientX - from.clientX, clientY - from.clientY) > MOVED) cancelHold();
}
export const isTipShown = (): boolean => isShown;
export function hideSoon(): void {
  if (isShown) setTimeout(hideTip, HIDE_MS);
}
/** Whether the last touch showed a text. The click after it is ignored. */
export function wasHold(): boolean {
  const was = isShown;
  isShown = false;
  return was;
}
