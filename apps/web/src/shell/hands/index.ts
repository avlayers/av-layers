/**
 * Fingers and mouse. The markup says what everything does: `data-act` (tap), `data-slide` (pull along), `data-hold` or `aria-label` (its
 * name, for a finger that waits), `data-type` (words go to the command of that name).
 */
import { drawNow, render } from '../../core/frames.ts';
import { act, isCommand } from '../../core/run.ts';
import { isWide } from '../../core/size.ts';
import { sliderOf } from '../../core/touch.ts';
import { onStoryScroll } from '../../parts/pane/index.ts';
import type { Gesture } from './gesture.ts';
import { letNameFade, moveName, stopWaiting, tookName, waitForName } from './names.ts';
import { OnPane } from './onpane.ts';
import { Slide } from './slide.ts';

/** A click this soon after a drag belongs to it, ms. */
const AFTER_DRAG_MS = 60;
let gesture: Gesture | null = null;
let dragged = -Infinity;

/** The signs left of a chart are buttons and names, not hours. */
function isOnSigns({ clientX }: PointerEvent, slide: HTMLElement): boolean {
  const signs = Number(slide.dataset['gutter'] ?? 0);
  return signs > 0 && clientX - slide.getBoundingClientRect().left < signs - 3;
}
/** What slides under a finger. A button inside something that slides is a button first; the days are both. */
function slideAt(event: PointerEvent): HTMLElement | null {
  const at = event.target as Element;
  const slide = at.closest<HTMLElement>('[data-slide]');
  if (!slide || !sliderOf(slide) || isOnSigns(event, slide)) return null;
  const button = at.closest('[data-act]');
  return button && button !== slide && slide.contains(button) ? null : slide;
}
function finish(event: PointerEvent | null): void {
  const last = gesture;
  gesture = null;
  if (!last) return;
  last.end(event);
  if (last.isDrag) dragged = performance.now();
}
function down(event: PointerEvent): void {
  if (event.button > 0) return;
  finish(null);
  waitForName(event);
  const slide = slideAt(event);
  const isPane = !isWide() && (event.target as Element).closest('[data-pane]') !== null;
  if (isPane && (!slide || sliderOf(slide)![0].sideways)) gesture = new OnPane(event, slide);
  else if (slide) gesture = Slide.start(slide, event);
}
function move(event: PointerEvent): void {
  moveName(event);
  if (gesture?.id !== event.pointerId) return;
  gesture = gesture.move(event);
}
function up(event: PointerEvent): void {
  stopWaiting();
  if (gesture?.id === event.pointerId) finish(event);
  letNameFade();
}
/** `detail` is 0 for a click made with the keyboard. */
function click(event: MouseEvent): void {
  const isFinger = event.detail > 0;
  if (isFinger && tookName()) {
    event.preventDefault();
    return;
  }
  if (isFinger && performance.now() - dragged < AFTER_DRAG_MS) return;
  const el = (event.target as Element).closest<HTMLElement>('[data-act],[data-key-act]');
  const text = el?.dataset['act'] ?? (isFinger ? undefined : el?.dataset['keyAct']);
  if (!text || !isCommand(text)) return;
  act(text);
  drawNow();
}
/**
 * Listens on the very node that was touched: a node that was redrawn during a pull has left the page and still gets its touches, but
 * nobody above it does.
 */
function guardPage({ target }: TouchEvent): void {
  const node = target as HTMLElement;
  const done = new AbortController();
  const { signal } = done;
  node.addEventListener(
    'touchmove',
    event => {
      const y = event.touches[0]?.clientY ?? 0;
      if (gesture instanceof OnPane && gesture.keepsPage(y) && event.cancelable) event.preventDefault();
    },
    { passive: false, signal }
  );
  node.addEventListener('touchend', () => done.abort(), { signal });
  node.addEventListener('touchcancel', () => done.abort(), { signal });
}
function type({ target }: Event): void {
  const { dataset, value } = target as HTMLInputElement;
  const name = dataset['type'];
  if (name) act(`${name}:${value}`);
}

export function listen(root: HTMLElement): void {
  root.addEventListener('pointerdown', down);
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);
  root.addEventListener('touchstart', guardPage, { passive: true });
  root.addEventListener('click', click);
  root.addEventListener('input', type);
  root.addEventListener('contextmenu', event => {
    if (!(event.target as Element).closest('a,input,textarea')) event.preventDefault();
  });
  root.addEventListener(
    'scroll',
    ({ target }) => {
      if ((target as Element).classList?.contains('story')) onStoryScroll();
    },
    true
  );
  render();
}
