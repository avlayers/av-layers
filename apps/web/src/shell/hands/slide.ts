/** One finger that pulls something along. */
import { sliderOf, type Slider, type Touch } from '../../core/touch.ts';
import type { Gesture } from './gesture.ts';
import { forgetName } from './names.ts';

/** Less than this is a tap, px. */
const MOVED = 4;
export class Slide implements Gesture {
  readonly id: number;
  isDrag: boolean;
  private el: HTMLElement;
  private readonly is: Slider;
  private readonly arg: string;
  private readonly from: PointerEvent;
  private last: PointerEvent;

  /** `from` is where the finger came down, when it first had to show its direction. null for something without a meaning. */
  static start(el: HTMLElement, event: PointerEvent, from = event): Slide | null {
    const found = sliderOf(el);
    return found && new Slide(el, found, event, from);
  }
  private constructor(el: HTMLElement, [is, arg]: readonly [Slider, string], event: PointerEvent, from: PointerEvent) {
    this.id = event.pointerId;
    this.el = el;
    this.is = is;
    this.arg = arg;
    this.from = from;
    this.last = event;
    this.isDrag = from !== event;
    this.capture();
    is.start?.(this.touch(from));
    if (this.isDrag) is.move(this.touch(event));
  }
  private capture(): void {
    if (this.el.hasPointerCapture?.(this.id) !== false) return;
    try {
      this.el.setPointerCapture(this.id);
    } catch {
      /* the finger left already */
    }
  }
  private touch({ clientX, clientY }: PointerEvent): Touch {
    const { el, arg, from } = this;
    const box = el.getBoundingClientRect();
    return {
      el,
      arg,
      x: (clientX - box.left) / box.width,
      y: (clientY - box.top) / box.height,
      dx: clientX - from.clientX,
      dy: clientY - from.clientY,
      clientX,
      clientY
    };
  }
  /** A draw may have replaced the element under the finger. */
  private follow(): void {
    if (this.el.isConnected) return;
    this.el = document.querySelector<HTMLElement>(`[data-slide="${this.el.dataset['slide']}"]`) ?? this.el;
  }
  move(event: PointerEvent): Gesture {
    this.follow();
    this.last = event;
    const touch = this.touch(event);
    if (!this.isDrag && Math.hypot(touch.dx, touch.dy) > MOVED) {
      this.isDrag = true;
      forgetName();
    }
    this.is.move(touch);
    return this;
  }
  end(event: PointerEvent | null): void {
    this.is.end?.(this.touch(event ?? this.last), !this.isDrag && event?.type === 'pointerup');
  }
}
