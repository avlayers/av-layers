/** A long press, or the mouse at rest, shows the name of an element or the explanation of a position in a drawing. */
import { HOLD_MS, TAP_PX } from '@av/map';
import { explanationOf } from '../../core/touch.ts';
import { hideTip, showTip } from './tip.ts';

/** Time until the text is hidden after the release, and after a tap, ms. */
const HIDE_MS = 900;
const READ_MS = 4000;
/** The mouse rests this long on a drawing before it is explained, ms: the explanation covers a part of it. */
const REST_MS = 1500;
/** Distance of an explanation above the touch, px. */
const OVER_TOUCH = 26;
/** The start of the hold, or where the mouse came to rest. */
let from: PointerEvent | null = null;
/** Until the text is shown, and after the release until it is hidden. */
let timer: ReturnType<typeof setTimeout> | undefined;
let isShown = false;
/** The last press of the mouse, and the button or drawing there. There is no text until the mouse has left both: the press can show another button there. */
let press: { readonly at: PointerEvent; readonly on: Element | null } | null = null;
/** The visible text of a control. Its word is hidden, unless labels are on. */
const ownText = (el: Element): string =>
  el.textContent!.replace(el.querySelector('.word')?.textContent ?? '', '').trim();
/** With the mouse only signs have a name. What has a text or is a chart says more itself. */
const isSign = (el: Element): boolean =>
  el.matches('[data-hold],[data-explain],.mark,.mark-pin') || !(ownText(el) || el.querySelector('svg:not(.icon)'));

/** Shows `data-hold`, or the explanation of the drawing, or the label for screen readers. */
function show(element: HTMLElement, drawing: HTMLElement | null, x: number, y: number): void {
  const name = element.dataset['hold'];
  const explain = name === undefined && drawing ? explanationOf(drawing) : null;
  const text = name ?? (explain ? explain(x, y, drawing!) : element.getAttribute('aria-label')) ?? '';
  if (!text) return;
  isShown = true;
  showTip(text, explain ? { x, y: y - OVER_TOUCH } : element);
}
const isMouse = ({ pointerType }: PointerEvent): boolean => pointerType === 'mouse';
const isSteady = (a: PointerEvent, b: PointerEvent): boolean =>
  Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY) < TAP_PX;
function start(event: PointerEvent): void {
  cancelHold();
  const at = event.target as Element;
  const element = at.closest<HTMLElement>('[data-hold],[aria-label],[data-explain]');
  if (!element || element.matches('[data-map]') || (isMouse(event) && !isSign(element))) return;
  const drawing = at.closest<HTMLElement>('[data-explain]');
  from = event;
  const wait = isMouse(event) && drawing ? REST_MS : HOLD_MS;
  timer = setTimeout(() => show(element, drawing, event.clientX, event.clientY), wait);
}
/** A tap on something with a name and without a command. The name stays until the next touch, or for some seconds. */
export function showName(el: HTMLElement): void {
  showTip(el.dataset['hold']!, el);
  timer = setTimeout(hideTip, READ_MS);
}
/** The mouse button is for clicks only. */
export function startHold(event: PointerEvent): void {
  if (!isMouse(event)) {
    start(event);
    return;
  }
  press = { at: event, on: (event.target as Element).closest('button,[data-explain]') };
  cancelHold();
}
export function hover(event: PointerEvent): void {
  if (!isMouse(event) || event.buttons) return;
  if (press && (isSteady(press.at, event) || press.on?.contains(event.target as Element))) return;
  press = null;
  start(event);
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
/** A movement cancels the hold of a finger. A visible text stays, except over a mark that is dragged now. The mouse has to rest again. */
export function moveHold(event: PointerEvent): void {
  if (from?.pointerId !== event.pointerId) return;
  if (isSteady(from, event)) return;
  if (isMouse(event)) hover(event);
  else if (!isShown) cancelHold();
  else if ((from.target as Element).closest('[data-mark]')) hideTip();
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
