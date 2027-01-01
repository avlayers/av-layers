/**
 * Input for local controls. The markup defines the actions: `data-act` is the command of a tap, `data-slide` a slider, `data-hold` or
 * `aria-label` the name for a long press and for the mouse at rest, and `data-type` the command that gets the text of a field. A tap on
 * `data-hold` without a command shows the name at once.
 */
import {
  actText,
  beforeDraw,
  drawNow,
  isLoadingCommand,
  isWide,
  render,
  type Command,
  type CommandName
} from '@av/state';
import { sliderOf } from '../../dom/touch.ts';
import { onStoryScroll } from '../../parts/pane/index.ts';
import { isOnMap, isStray, rememberTap } from './doubletap.ts';
import type { Gesture } from './gesture.ts';
import { endHold, hideSoon, hover, leaveHold, moveHold, showName, showPart, startHold, wasHold } from './hold.ts';
import { PaneGesture, scrollerOf } from './panegesture.ts';
import { SlideGesture } from './slidegesture.ts';
import { WaitGesture } from './waitgesture.ts';

/** The attributes that carry a command: of a tap, of a tap on a mark of the map, of a button that the finger drags, and of a field, whose text follows. */
declare module 'preact' {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Preact declares its attributes in one
  namespace JSX {
    interface HTMLAttributes {
      'data-act'?: Command | undefined;
      'data-mark'?: Command | '' | undefined;
      'data-key-act'?: Command | undefined;
      'data-type'?: CommandName | undefined;
    }
  }
}

let gesture: Gesture | null = null;
/** The last touch was a drag, or the stray half of a double tap. The click after it is ignored, even if it is late. */
let isIgnored = false;
/** The touch came down on the map. A long press there brings a pane under the finger, which the click at touch up is not for. */
let isFromMap = false;
/** The touch came down on the ring of a chart, which moves in every direction with the finger. */
let isOnGrip = false;

/** The icons left of a chart are not part of its slider. */
function isOnIcons({ clientX }: PointerEvent, slide: HTMLElement): boolean {
  const icons = Number(slide.dataset['gutter'] ?? 0);
  return icons > 0 && clientX - slide.getBoundingClientRect().left < icons - 3;
}
/** The slider at the pointer. A button on the slider has priority, unless the slider ignores taps. */
function slideAt(event: PointerEvent): HTMLElement | null {
  const at = event.target as Element;
  const slide = at.closest<HTMLElement>('[data-slide]');
  const [slider] = (slide && sliderOf(slide)) ?? [];
  if (!slide || !slider || isOnIcons(event, slide)) return null;
  const button = at.closest('[data-act]');
  const isOnButton = button !== null && button !== slide && slide.contains(button);
  return isOnButton && !slider.pullOnly ? null : slide;
}
/** Vertical movements scroll the list around the slider, or move the pane. */
function needsDirection({ pointerType }: PointerEvent, slide: HTMLElement, isOnPane: boolean): boolean {
  if (isOnGrip) return false;
  const isFinger = pointerType !== 'mouse';
  return (isFinger && scrollerOf(slide) !== null) || ((isFinger || isOnPane) && !!sliderOf(slide)?.[0].sideways);
}
/** A finger can also be there to ask what it is on. */
const startSlide = (slide: HTMLElement, event: PointerEvent): Gesture | null =>
  event.pointerType === 'mouse' || isOnGrip ? SlideGesture.start(slide, event) : new WaitGesture(slide, event);
function finish(event: PointerEvent | null): void {
  const last = gesture;
  gesture = null;
  if (!last) return;
  last.end(event);
  isIgnored = last.isDrag;
}
function down(event: PointerEvent): void {
  if (event.button > 0) return;
  finish(null);
  isIgnored = isStray(event);
  isFromMap = isOnMap(event);
  isOnGrip = (event.target as Element).closest('[data-grip]') !== null;
  if (isIgnored) return;
  startHold(event);
  const slide = slideAt(event);
  const isOnPane = !isWide() && (event.target as Element).closest('[data-pane]') !== null;
  if (slide && !needsDirection(event, slide, isOnPane)) gesture = startSlide(slide, event);
  else if (slide || isOnPane) gesture = new PaneGesture(event, slide);
}
function move(event: PointerEvent): void {
  moveHold(event);
  if (gesture?.id !== event.pointerId) return;
  gesture = gesture.move(event);
}
function up(event: PointerEvent): void {
  endHold();
  /* places on the map open at touch up, before the click */
  if (isOnMap(event)) rememberTap(event);
  if (gesture?.id === event.pointerId) finish(event);
  hideSoon();
}
/** The button whose command waits for its code. It looks pressed until then. */
let busy: HTMLElement | null = null;
function setBusy(el: HTMLElement | null): void {
  delete busy?.dataset['busy'];
  busy = el;
  if (busy) busy.dataset['busy'] = '';
}
beforeDraw(() => {
  if (busy && !isLoadingCommand()) setBusy(null);
});
/** `detail` is 0 for a click made with the keyboard. */
function click(event: MouseEvent): void {
  const isFinger = event.detail > 0;
  if (isFinger && (wasHold() || isIgnored || (isFromMap && !isOnMap(event)))) {
    /* also not a link */
    event.preventDefault();
    return;
  }
  const el = (event.target as Element).closest<HTMLElement>('[data-act],[data-key-act],[data-hold]');
  const text = el?.dataset['act'] ?? (isFinger ? undefined : el?.dataset['keyAct']);
  if (!text) {
    if (el?.dataset['hold']) showName(el);
    return;
  }
  if (isFinger && showPart(event)) return;
  if (isFinger) rememberTap(event);
  actText(text);
  if (isLoadingCommand(text)) setBusy(el);
  drawNow();
}
/**
 * Prevents scrolling while the pane or a ring is dragged. The listener is on the touched node itself: if a draw removes the node, it still gets its
 * touches, but its former ancestors do not.
 */
function preventScroll({ target }: TouchEvent): void {
  const node = target as HTMLElement;
  const done = new AbortController();
  const { signal } = done;
  node.addEventListener(
    'touchmove',
    event => {
      const y = event.touches[0]?.clientY ?? 0;
      const isHeld = isOnGrip || (gesture instanceof PaneGesture && gesture.preventsScroll(y));
      if (isHeld && event.cancelable) event.preventDefault();
    },
    { passive: false, signal }
  );
  node.addEventListener('touchend', () => done.abort(), { signal });
  node.addEventListener('touchcancel', () => done.abort(), { signal });
}
function type({ target }: Event): void {
  const { dataset, value } = target as HTMLInputElement;
  const name = dataset['type'];
  if (name) actText(`${name}:${value}`);
}

/** The map has gestures of its own (`Gestures` in @av/map), which do not get the stray half of a double tap. */
function keepFromMap(event: PointerEvent): void {
  if (isOnMap(event) && isStray(event)) event.stopPropagation();
}

/* Keep the roving tab stop usable even while the shortcut module is in flight. */
function onChoice(event: KeyboardEvent): void {
  const { target, key, altKey, metaKey, ctrlKey, shiftKey } = event;
  if (
    event.defaultPrevented ||
    event.isComposing ||
    altKey ||
    metaKey ||
    ctrlKey ||
    shiftKey ||
    !(target instanceof HTMLElement)
  )
    return;
  const radio = target.matches('[role=radio]');
  if (!radio && !target.matches('[role=tab]')) return;
  const by = (radio && { ArrowDown: 1, ArrowUp: -1 }[key]) || { ArrowRight: 1, ArrowLeft: -1 }[key];
  if (!by && key !== 'Home' && key !== 'End') return;
  const options = [...target.parentElement!.querySelectorAll<HTMLElement>('[role=tab],[role=radio]')];
  const edge = key === 'Home' ? 0 : options.length - 1;
  const next = options[by ? (options.indexOf(target) + by + options.length) % options.length : edge]!;
  event.preventDefault();
  next.focus();
  if (!next.matches('[aria-checked=true],[aria-selected=true]')) {
    actText(next.dataset['act'] ?? next.dataset['keyAct']!);
    drawNow();
  }
}

export function listen(root: HTMLElement): void {
  root.addEventListener('keydown', onChoice);
  root.addEventListener('pointerdown', keepFromMap, true);
  root.addEventListener('pointerdown', down);
  root.addEventListener('pointerover', hover);
  root.addEventListener('pointerleave', leaveHold);
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);
  root.addEventListener('touchstart', preventScroll, { passive: true });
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
