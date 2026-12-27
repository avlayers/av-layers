/** A touch on the pane: horizontal movements change the time, vertical ones move the pane or scroll, and no movement is a tap. */
import { TAP_PX } from '@av/map';
import { inPane, isPaneBeside } from '../../core/size.ts';
import { sliderOf } from '../../core/touch.ts';
import { drag, drop, grab } from '../../parts/pane/index.ts';
import type { Gesture } from './gesture.ts';
import { cancelHold, isHeld } from './hold.ts';
import { SlideGesture } from './slidegesture.ts';

/** What the touch moves. A list is scrolled by the browser. */
type Target = 'unknown' | 'pane' | 'list' | 'none';

/** The list around an element, if it has more than it shows. */
export const scrollerOf = (el: Element): HTMLElement | null => {
  const list = el.closest<HTMLElement>('[data-scroll]');
  return list && list.scrollHeight > list.clientHeight + 2 ? list : null;
};
export class PaneGesture implements Gesture {
  readonly id: number;
  private target: Target = 'unknown';
  private readonly from: PointerEvent;
  private readonly slide: HTMLElement | null;
  private readonly list: HTMLElement | null;
  constructor(event: PointerEvent, slide: HTMLElement | null) {
    this.id = event.pointerId;
    this.from = event;
    this.slide = slide;
    this.list = scrollerOf(event.target as Element);
  }
  get isDrag(): boolean {
    return this.target === 'pane';
  }
  move(event: PointerEvent): Gesture {
    const { from } = this;
    const dx = event.clientX - from.clientX;
    const dy = event.clientY - from.clientY;
    if (this.target === 'pane') drag(event.clientY);
    if (this.target === 'unknown' && isHeld()) return this;
    if (this.target !== 'unknown' || Math.max(Math.abs(dx), Math.abs(dy)) <= TAP_PX) return this;
    cancelHold();
    if (Math.abs(dx) >= Math.abs(dy)) {
      this.target = 'none';
      return (this.slide?.isConnected && SlideGesture.start(this.slide, event, from)) || this;
    }
    this.target = this.targetFor(dy);
    if (this.target === 'pane') grab(event.clientY);
    return this;
  }
  private targetFor(dy: number): Target {
    if (this.list && (this.list.scrollTop > 0 || dy < 0)) return 'list';
    return isPaneBeside() || !inPane() ? 'none' : 'pane';
  }
  end(event: PointerEvent | null): void {
    if (this.target === 'pane') {
      drop();
      return;
    }
    const { slide } = this;
    const isTap = this.target === 'unknown' && event?.type === 'pointerup' && !isHeld();
    /* a tap on a chart selects the hour */
    if (isTap && slide?.isConnected && !sliderOf(slide)?.[0].pullOnly) SlideGesture.start(slide, event)?.end(event);
  }
  /** Whether the browser must not scroll. `y` is the current position. */
  preventsScroll(y: number): boolean {
    if (this.target === 'pane') return true;
    return this.target === 'unknown' && this.list !== null && this.list.scrollTop <= 0 && y > this.from.clientY + 3;
  }
}
