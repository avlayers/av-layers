/** A finger, or the mouse, on a slider. */
import { S } from '../../core/state.ts';
import { sliderOf, type Slider, type Touch } from '../../core/touch.ts';
import type { Gesture } from './gesture.ts';
import { forgetName, isNameShown } from './names.ts';

/** A tap may slip this far, px. */
const SLOP = 10;
export class Slide implements Gesture {
  readonly id: number;
  isDrag: boolean;
  private el: HTMLElement;
  private readonly slider: Slider;
  private readonly arg: string;
  private readonly from: PointerEvent;
  private last: PointerEvent;
  /** The time at touch-down. */
  private readonly t = S.t;

  /** `from` is the touch-down, if the finger moved before the slider took over. null if the element has no slider. */
  static start(el: HTMLElement, event: PointerEvent, from = event): Slide | null {
    const found = sliderOf(el);
    return found && new Slide(el, found, event, from);
  }
  private constructor(el: HTMLElement, found: readonly [Slider, string], event: PointerEvent, from: PointerEvent) {
    [this.slider, this.arg] = found;
    this.id = event.pointerId;
    this.el = el;
    this.from = from;
    this.last = event;
    this.isDrag = from !== event;
    this.capture();
    if (this.slider.start) this.slider.start(this.touch(from));
    else this.slider.move(this.touch(from));
    if (this.isDrag) this.slider.move(this.touch(event));
  }
  private capture(): void {
    if (this.el.hasPointerCapture?.(this.id) !== false) return;
    try {
      this.el.setPointerCapture(this.id);
    } catch {
      /* the pointer is already gone */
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
  /** Finds the element again if a draw replaced it. false if it is gone. */
  private follow(): boolean {
    if (this.el.isConnected) return true;
    const again = document.querySelector<HTMLElement>(`[data-slide="${this.el.dataset['slide']}"]`);
    if (again) this.el = again;
    return again !== null;
  }
  move(event: PointerEvent): Gesture {
    if (!this.follow()) return this;
    this.last = event;
    const touch = this.touch(event);
    if (!this.isDrag && Math.hypot(touch.dx, touch.dy) > SLOP) {
      this.isDrag = true;
      forgetName();
    }
    this.slider.move(touch);
    return this;
  }
  end(event: PointerEvent | null): void {
    /* Android cancels the touch when it becomes a back swipe */
    if (event?.type === 'pointercancel') S.t = this.t;
    const isTap = event?.type === 'pointerup' && !this.isDrag && !isNameShown();
    this.slider.end?.(this.touch(event ?? this.last), isTap);
  }
}
