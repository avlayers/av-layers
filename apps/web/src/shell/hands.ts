/**
 * Fingers and mouse. The markup says what everything does: `data-act` (tap), `data-slide` (pull along), `data-hold` or `aria-label` (its
 * name, for a finger that waits). On the pane one finger can start three things: sideways moves time, up and down moves the pane, neither is a tap.
 */
import { act, render, isCommand } from '../core/run.ts';
import { S } from '../core/state.ts';
import * as pane from './pane.ts';
import { isBeside, isWide } from './size.ts';
import { sliderOf, type Slider, type Touch } from './sliders.ts';
import { hideTip, showTip } from './tip.ts';

const HOLD_MS = 420;
const STILL = 7;
let named = false;
let waiting = 0;
let dragged = -1e9;

/* ---- the name of a sign ---- */
/** Drawings that can say what lies under a finger. */
const explains = new Map<string, (x: number, y: number, el: HTMLElement) => string>();
export const explain = (name: string, say: (x: number, y: number, el: HTMLElement) => string): void => {
  explains.set(name, say);
};
function waitForName(event: PointerEvent): void {
  const at = event.target as Element;
  const el = at.closest<HTMLElement>('[data-hold],[aria-label],[data-explain]');
  if (!el || el.closest('[data-map]') === el) return;
  waiting = window.setTimeout(() => {
    const drawing = at.closest<HTMLElement>('[data-explain]');
    const say = drawing && explains.get(drawing.dataset['explain']!);
    const words =
      el.dataset['hold'] ?? (say ? say(event.clientX, event.clientY, drawing) : el.getAttribute('aria-label')) ?? '';
    if (!words) return;
    named = true;
    showTip(words, say && !el.dataset['hold'] ? { x: event.clientX, y: event.clientY - 26 } : el);
  }, HOLD_MS);
}
const forget = (): void => {
  clearTimeout(waiting);
};

/* ---- something that slides ---- */
let sliding: {
  readonly is: Slider;
  readonly id: number;
  readonly start: Touch;
  moved: boolean;
  el: HTMLElement;
} | null = null;
function touchOf(event: PointerEvent, el: HTMLElement, arg: string, from?: Touch): Touch {
  const box = el.getBoundingClientRect();
  const { clientX, clientY } = event;
  return {
    el,
    arg,
    x: (clientX - box.left) / box.width,
    y: (clientY - box.top) / box.height,
    dx: from ? clientX - from.clientX : 0,
    dy: from ? clientY - from.clientY : 0,
    clientX,
    clientY
  };
}
function startSlide(el: HTMLElement, event: PointerEvent, from = event): boolean {
  const found = sliderOf(el);
  if (!found) return false;
  const [is, arg] = found;
  const start = touchOf(from, el, arg);
  sliding = { is, id: event.pointerId, start, el, moved: from !== event };
  if (el.hasPointerCapture?.(event.pointerId) === false)
    try {
      el.setPointerCapture(event.pointerId);
    } catch {
      /* the finger left already */
    }
  is.start?.(start);
  if (from !== event) is.move(touchOf(event, el, arg, start));
  return true;
}
function moveSlide(event: PointerEvent): void {
  const now = sliding!;
  if (!now.el.isConnected)
    now.el = document.querySelector<HTMLElement>(`[data-slide="${now.el.dataset['slide']}"]`) ?? now.el;
  const touch = touchOf(event, now.el, now.start.arg, now.start);
  if (!now.moved && Math.hypot(touch.dx, touch.dy) > 4) {
    now.moved = true;
    forget();
    hideTip();
  }
  now.is.move(touch);
}
function endSlide(event: PointerEvent): void {
  const now = sliding!;
  sliding = null;
  if (now.moved) dragged = performance.now();
  now.is.end?.(touchOf(event, now.el, now.start.arg, now.start), !now.moved && event.type === 'pointerup');
}

/* ---- a finger on the pane: wait for its direction ---- */
let resting: {
  readonly event: PointerEvent;
  readonly slide: HTMLElement | null;
  readonly list: HTMLElement | null;
  went: 'pane' | 'list' | 'nowhere' | null;
} | null = null;
const scroller = (el: Element): HTMLElement | null => {
  const list = el.closest<HTMLElement>('[data-scroll]');
  return list && list.scrollHeight > list.clientHeight + 2 ? list : null;
};
function moveOnPane(event: PointerEvent): void {
  const now = resting!;
  const dx = event.clientX - now.event.clientX;
  const dy = event.clientY - now.event.clientY;
  if (now.went === 'pane') {
    pane.drag(event.clientY);
    return;
  }
  if (now.went || Math.max(Math.abs(dx), Math.abs(dy)) < STILL) return;
  forget();
  hideTip();
  if (Math.abs(dx) >= Math.abs(dy)) {
    now.went = 'nowhere';
    if (now.slide?.isConnected && startSlide(now.slide, event, now.event)) resting = null;
    return;
  }
  if (now.list && (now.list.scrollTop > 0 || dy < 0)) {
    now.went = 'list';
    return;
  } /* the list scrolls by itself */
  if (isBeside() || !S.pane) {
    now.went = 'nowhere';
    return;
  }
  now.went = 'pane';
  dragged = performance.now();
  pane.grab(event.clientY);
}
function leavePane(event: PointerEvent): void {
  const now = resting!;
  resting = null;
  if (now.went === 'pane') {
    dragged = performance.now();
    pane.drop();
    return;
  }
  const found = now.slide && sliderOf(now.slide);
  /* a tap on a chart picks that hour */
  if (
    !now.went &&
    found &&
    !found[0].pullOnly &&
    event.type === 'pointerup' &&
    now.slide!.isConnected &&
    !named &&
    startSlide(now.slide!, event)
  )
    endSlide(event);
}

function down(event: PointerEvent): void {
  if (event.button > 0) return;
  hideTip();
  named = false;
  forget();
  const at = event.target as Element;
  const slide = at.closest<HTMLElement>('[data-slide]');
  const button = at.closest('[data-act]');
  /* a button inside something that slides is a button first; the days are both */
  const found = slide && sliderOf(slide);
  const own = found && (!button || button === slide || !slide.contains(button)) && !gutter(event, slide) ? slide : null;
  const inPane = at.closest('[data-pane]') !== null && !isWide();
  waitForName(event);
  if (inPane && (!own || found![0].sideways)) {
    resting = { event, slide: own, list: scroller(at), went: null };
    return;
  }
  if (own) startSlide(own, event);
}
/** The signs left of a chart are buttons and names, not hours. */
const gutter = (event: PointerEvent, el: HTMLElement): boolean => {
  const w = Number(el.dataset['gutter'] ?? 0);
  return w > 0 && event.clientX - el.getBoundingClientRect().left < w - 3;
};

function move(event: PointerEvent): void {
  if (sliding?.id === event.pointerId) moveSlide(event);
  else if (resting?.event.pointerId === event.pointerId) moveOnPane(event);
}
function up(event: PointerEvent): void {
  forget();
  if (sliding?.id === event.pointerId) endSlide(event);
  else if (resting?.event.pointerId === event.pointerId) leavePane(event);
  if (named) setTimeout(hideTip, 900);
}
function click(event: MouseEvent): void {
  if (named) {
    named = false;
    event.preventDefault();
    return;
  }
  if (event.detail && performance.now() - dragged < 60) return; /* that was a drag */
  const el = (event.target as Element).closest<HTMLElement>('[data-act],[data-key-act]');
  const text = el?.dataset['act'] ?? (event.detail ? undefined : el?.dataset['keyAct']);
  if (text && isCommand(text)) act(text);
}

/** While the pane is pulled the browser must not scroll the page under it. The listener sits on the very node that was touched: a node that
    was redrawn during the pull has left the page and still gets its touches, but nobody above it does. */
function guard(event: TouchEvent): void {
  const node = event.target as EventTarget;
  const hold = (e: TouchEvent): void => {
    const y = e.touches[0]?.clientY ?? 0;
    const pulls =
      resting &&
      (resting.went === 'pane' ||
        (!resting.went && resting.list !== null && resting.list.scrollTop <= 0 && y > resting.event.clientY + 3));
    if (pulls && e.cancelable) e.preventDefault();
  };
  const off = (): void => {
    node.removeEventListener('touchmove', hold as EventListener);
    node.removeEventListener('touchend', off);
    node.removeEventListener('touchcancel', off);
  };
  node.addEventListener('touchmove', hold as EventListener, { passive: false });
  node.addEventListener('touchend', off);
  node.addEventListener('touchcancel', off);
}

/** Text fields: `data-type="name"` hands every change to the command of that name. */
function typed(event: Event): void {
  const el = event.target as HTMLInputElement;
  const name = el.dataset['type'];
  if (name) act(`${name}:${el.value}`);
}

export function listen(root: HTMLElement): void {
  root.addEventListener('pointerdown', down);
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);
  root.addEventListener('touchstart', guard, { passive: true });
  root.addEventListener('click', click);
  root.addEventListener('input', typed);
  root.addEventListener('contextmenu', event => event.preventDefault());
  root.addEventListener(
    'scroll',
    event => {
      if ((event.target as Element).classList?.contains('story')) pane.onStoryScroll();
    },
    true
  );
  render();
}
