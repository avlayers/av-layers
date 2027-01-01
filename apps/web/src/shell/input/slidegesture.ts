/** A touch or the mouse on a slider. */
import { TAP_PX } from '@av/map';
import { render } from '@av/state';
import { sliderOf, type Slider, type Touch } from '../../dom/touch.ts';
import type { Gesture } from './gesture.ts';
import { cancelHold, isHeld } from './hold.ts';

export class SlideGesture implements Gesture {
  readonly id: number;
  isDrag: boolean;
  #el: HTMLElement;
  readonly #slider: Slider;
  readonly #arg: string;
  readonly #from: PointerEvent;
  #last: PointerEvent;
  readonly #restore: (() => void) | undefined;

  /** `from` is the start of the touch, if it moved before the slider took over. Returns null if the element has no slider. */
  static start(el: HTMLElement, event: PointerEvent, from = event): SlideGesture | null {
    const found = sliderOf(el);
    return found && new SlideGesture(el, found, event, from);
  }
  private constructor(el: HTMLElement, found: readonly [Slider, string], event: PointerEvent, from: PointerEvent) {
    [this.#slider, this.#arg] = found;
    this.#restore = this.#slider.snapshot?.(this.#arg);
    this.id = event.pointerId;
    this.#el = el;
    this.#from = from;
    this.#last = event;
    this.isDrag = from !== event;
    /* the element with the capture gets the click of the mouse in place of a button on the slider */
    if (this.isDrag || event.pointerType !== 'mouse') this.#capture();
    if (this.#slider.start) this.#slider.start(this.#touch(from));
    else this.#slider.move(this.#touch(from));
    if (this.isDrag) this.#slider.move(this.#touch(event));
  }
  #capture(): void {
    if (this.#el.hasPointerCapture?.(this.id) !== false) return;
    try {
      this.#el.setPointerCapture(this.id);
    } catch {
      /* the pointer is already gone */
    }
  }
  #touch({ clientX, clientY }: PointerEvent): Touch {
    const el = this.#el;
    const arg = this.#arg;
    const from = this.#from;
    const box = el.getBoundingClientRect();
    return {
      el,
      arg,
      x: (clientX - box.left) / box.width,
      y: (clientY - box.top) / box.height,
      dx: clientX - from.clientX,
      dy: clientY - from.clientY,
      clientX
    };
  }
  /** Finds the element again if a draw has replaced it. */
  #follow(): boolean {
    if (this.#el.isConnected) return true;
    const again = document.querySelector<HTMLElement>(`[data-slide="${this.#el.dataset['slide']}"]`);
    if (again) this.#el = again;
    return again !== null;
  }
  move(event: PointerEvent): Gesture {
    if (!this.#follow()) return this;
    this.#last = event;
    const touch = this.#touch(event);
    if (!this.isDrag && Math.hypot(touch.dx, touch.dy) > TAP_PX) {
      this.isDrag = true;
      this.#capture();
      cancelHold();
    }
    this.#slider.move(touch);
    return this;
  }
  end(event: PointerEvent | null): void {
    /* Only the owner lifting commits. A second pointer, page hide or back swipe interrupts the edit. */
    const commit = event?.type === 'pointerup';
    if (!commit && this.#restore) {
      this.#restore();
      render();
    }
    const isTap = commit && !this.isDrag && !isHeld();
    this.#slider.end?.(this.#touch(event ?? this.#last), isTap);
  }
}
