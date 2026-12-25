/** A finger on the pane can start three things: sideways moves time, up and down moves the pane, neither is a tap. */
import { isBeside } from '../../core/size.ts';
import { S } from '../../core/state.ts';
import { sliderOf } from '../../core/touch.ts';
import { drag, drop, grab } from '../../parts/pane/index.ts';
import type { Gesture } from './gesture.ts';
import { forgetName, isNameShown } from './names.ts';
import { Slide } from './slide.ts';

/** A finger shows its direction within this many pixels. */
const STILL = 7;
/** What the finger turned out to move. `list`: a list scrolls by itself. */
type Way = 'open' | 'pane' | 'list' | 'nowhere';

const scrollerOf = (el: Element): HTMLElement | null => {
  const list = el.closest<HTMLElement>('[data-scroll]');
  return list && list.scrollHeight > list.clientHeight + 2 ? list : null;
};
export class OnPane implements Gesture {
  readonly id: number;
  private way: Way = 'open';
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
    return this.way === 'pane';
  }
  move(event: PointerEvent): Gesture {
    const { from } = this;
    const dx = event.clientX - from.clientX;
    const dy = event.clientY - from.clientY;
    if (this.way === 'pane') drag(event.clientY);
    if (this.way !== 'open' || Math.max(Math.abs(dx), Math.abs(dy)) < STILL) return this;
    forgetName();
    if (Math.abs(dx) >= Math.abs(dy)) {
      this.way = 'nowhere';
      return (this.slide?.isConnected && Slide.start(this.slide, event, from)) || this;
    }
    this.way = this.wayFor(dy);
    if (this.way === 'pane') grab(event.clientY);
    return this;
  }
  private wayFor(dy: number): Way {
    if (this.list && (this.list.scrollTop > 0 || dy < 0)) return 'list';
    return isBeside() || !S.pane ? 'nowhere' : 'pane';
  }
  end(event: PointerEvent | null): void {
    if (this.way === 'pane') {
      drop();
      return;
    }
    const { slide } = this;
    const isTap = this.way === 'open' && event?.type === 'pointerup' && !isNameShown();
    /* a tap on a chart picks that hour */
    if (isTap && slide?.isConnected && !sliderOf(slide)?.[0].pullOnly) Slide.start(slide, event)?.end(event);
  }
  /** While the pane is pulled the browser must not scroll the page under it. `y` is where the finger is now. */
  keepsPage(y: number): boolean {
    if (this.way === 'pane') return true;
    return this.way === 'open' && this.list !== null && this.list.scrollTop <= 0 && y > this.from.clientY + 3;
  }
}
