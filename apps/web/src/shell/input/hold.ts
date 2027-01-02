/** A long press, or the mouse at rest, shows the name of an element or the explanation of a position in a drawing. */
import { HOLD_MS, TAP_PX } from '@av/map';
import { explanationOf, sliderOf } from '../../dom/touch.ts';
import { hideTip, showTip } from './tip.ts';

/** Time until the text is hidden after the release, and after a tap, ms. */
const HIDE_MS = 900;
const READ_MS = 4000;
/** The mouse rests this long on a drawing before it is explained, ms: the explanation covers a part of it. */
const REST_MS = 900;
/** Distance of an explanation above the touch, px. */
const OVER_TOUCH = 26;
/** The start of the hold, or where the mouse came to rest. */
let from: PointerEvent | null = null;
/** Until the text is shown, and after the release until it is hidden. */
let timer: ReturnType<typeof setTimeout> | undefined;
/** The press was a hold, with or without a text. */
let isPressed = false;
/** The last press of the mouse, and the button or drawing there. There is no text until the mouse has left both: the press can show another button there. */
let press: { readonly at: PointerEvent; readonly on: Element | null } | null = null;
/** The visible text of a control. Its word is hidden, unless labels are on. */
const ownText = (el: Element): string =>
  el.textContent!.replace(el.querySelector('.word')?.textContent ?? '', '').trim();
/** With the mouse only signs have a name. What has a text or is a chart says more itself. */
const isSign = (el: Element): boolean =>
  el.matches('[data-hold],[data-explain],.mark,.mark-pin') || !(ownText(el) || el.querySelector('svg:not(.icon)'));

/** Shows `data-hold`, or the explanation of the drawing at this position, or the label for screen readers. */
function show(element: HTMLElement, { clientX: x, clientY: y }: PointerEvent): void {
  isPressed = true;
  const explain = explanationOf(element);
  const text = element.dataset['hold'] ?? (explain ? explain(x, y, element) : element.getAttribute('aria-label'));
  if (text) showTip(text, element, explain ? { x, y: y - OVER_TOUCH } : undefined);
}
const isMouse = ({ pointerType }: PointerEvent): boolean => pointerType === 'mouse';
const isSteady = (a: PointerEvent, b: PointerEvent): boolean =>
  Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY) < TAP_PX;
function start(event: PointerEvent): void {
  cancelHold();
  const at = event.target as Element;
  const element =
    at.closest<HTMLElement>('[data-hold],[data-explain]') ??
    at.closest<HTMLElement>(':is(button, a, [role]:not([role=img], [role=group]))[aria-label]');
  if (!element || element.matches('[data-map]') || (isMouse(event) && !isSign(element))) return;
  from = event;
  const wait = isMouse(event) && explanationOf(element) ? REST_MS : HOLD_MS;
  timer = setTimeout(() => show(element, event), wait);
}
/** A tap on something with a name and without a command. The name stays until the next touch, or for some seconds. */
export function showName(el: HTMLElement): void {
  showTip(el.dataset['hold']!, el);
  timer = setTimeout(hideTip, READ_MS);
}
/** A tap on a sign with a name of its own inside an explained drawing: its word, in place of the command of the drawing. */
export function showPart({ target, clientX, clientY }: MouseEvent): boolean {
  const drawing = (target as Element).closest<HTMLElement>('[data-part]')?.closest<HTMLElement>('[data-explain]');
  const text = drawing && explanationOf(drawing)?.(clientX, clientY, drawing);
  if (!text) return false;
  showTip(text, drawing, { x: clientX, y: clientY - OVER_TOUCH });
  timer = setTimeout(hideTip, READ_MS);
  return true;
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
  isPressed = false;
}
/** The mouse has left the page. A finger leaves it at every touch up, and its text stays for a moment. */
export function leaveHold(event: PointerEvent): void {
  if (isMouse(event)) cancelHold();
}
/** After the tip appears, allow twice the usual slip before a horizontal drag takes over. */
export function moveHold(event: PointerEvent): void {
  if (from?.pointerId !== event.pointerId) return;
  if (isSteady(from, event)) return;
  if (isMouse(event)) hover(event);
  else if (!isPressed) cancelHold();
  else {
    const at = from.target as Element;
    if (at.closest('[data-mark]')) hideTip();
    const dx = Math.abs(event.clientX - from.clientX);
    if (dx <= Math.max(2 * TAP_PX, Math.abs(event.clientY - from.clientY))) return;
    const slide = at.closest<HTMLElement>('[data-slide]');
    if (slide && sliderOf(slide)?.[0].dragAfterHold) cancelHold();
  }
}
/** Whether the touch is a hold, which changes nothing. */
export const isHeld = (): boolean => isPressed;
export function hideSoon(): void {
  if (isPressed) timer = setTimeout(hideTip, HIDE_MS);
}
/** Whether the last touch was a hold. The click after it is ignored. */
export function consumeHold(): boolean {
  const was = isPressed;
  isPressed = false;
  return was;
}
