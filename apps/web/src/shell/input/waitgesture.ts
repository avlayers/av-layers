/** A finger on a slider: a movement drags it, a tap sets it, and a hold only shows its name or what is there. */
import { TAP_PX } from '@av/map';
import type { Gesture } from './gesture.ts';
import { cancelHold, isHeld } from './hold.ts';
import { SlideGesture } from './slidegesture.ts';

export class WaitGesture implements Gesture {
  readonly id: number;
  readonly isDrag = false;
  readonly #slide: HTMLElement;
  readonly #from: PointerEvent;
  constructor(slide: HTMLElement, event: PointerEvent) {
    this.id = event.pointerId;
    this.#slide = slide;
    this.#from = event;
  }
  move(event: PointerEvent): Gesture {
    const from = this.#from;
    const slide = this.#slide;
    /* the words are there: a slip of the finger is no drag */
    if (isHeld()) return this;
    if (Math.hypot(event.clientX - from.clientX, event.clientY - from.clientY) <= TAP_PX) return this;
    cancelHold();
    return SlideGesture.start(slide, event, from) ?? this;
  }
  end(event: PointerEvent | null): void {
    if (event?.type === 'pointerup' && !isHeld() && this.#slide.isConnected)
      SlideGesture.start(this.#slide, event)?.end(event);
  }
}
