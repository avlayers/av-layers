/** Things a finger pulls along, and drawings that can say what lies under it. The part that owns one says here what a pull means. */
import { split } from './run.ts';

export interface Touch {
  readonly el: HTMLElement;
  readonly arg: string;
  /** Where the finger is, 0 to 1 across the element. */
  readonly x: number;
  readonly y: number;
  /** Pixels moved since it came down. */
  readonly dx: number;
  readonly dy: number;
  readonly clientX: number;
  readonly clientY: number;
}
export interface Slider {
  /** Touch-down. Without it the touch-down counts as the first move. */
  start?(touch: Touch): void;
  move(touch: Touch): void;
  /** `isTap`: the finger came and went without moving. */
  end?(touch: Touch, isTap: boolean): void;
  /** The same with an arrow key: one step up or down. */
  step?(by: 1 | -1, arg: string): void;
  /** Only a sideways movement or a tap counts. Up and down scrolls or moves the pane. */
  readonly sideways?: boolean;
  /** A tap does nothing. */
  readonly pullOnly?: boolean;
}
const sliders = new Map<string, Slider>();
/** The markup names a slider with `data-slide="name:argument"`. */
export function slider(name: string, is: Slider): void {
  if (sliders.has(name)) throw new Error(`Slider ${name} is defined twice`);
  sliders.set(name, is);
}
export function sliderOf(el: HTMLElement): readonly [slider: Slider, arg: string] | null {
  const [name, arg] = split(el.dataset['slide'] ?? '');
  const found = sliders.get(name);
  return found ? [found, arg] : null;
}

/** What lies under a place on the screen, in words. */
type Say = (x: number, y: number, el: HTMLElement) => string;
const drawings = new Map<string, Say>();
/** The markup names a drawing with `data-explain="name"`: a finger that waits on it reads what is there. */
export function explain(name: string, say: Say): void {
  drawings.set(name, say);
}
export const sayOf = (el: HTMLElement): Say | null => drawings.get(el.dataset['explain'] ?? '') ?? null;
