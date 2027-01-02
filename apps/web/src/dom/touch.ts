/** Sliders, and drawings with an explanation for each position. */
import { splitCommand, update, type SliderName } from '@av/state';

export interface Touch {
  readonly el: HTMLElement;
  readonly arg: string;
  /** Position in the element, 0 to 1. */
  readonly x: number;
  readonly y: number;
  /** Movement since the start, px. */
  readonly dx: number;
  readonly dy: number;
  readonly clientX: number;
}
/** Snapshot just the fields owned by one gesture, before its first move. */
export function rollback<T extends object, K extends keyof T>(target: T, ...keys: K[]): () => void {
  const before: Partial<T> = {};
  for (const key of keys) before[key] = target[key];
  return () => update(target, before);
}
export interface Slider {
  /** Returns the undo for a system-cancelled touch. */
  snapshot?(arg: string): () => void;
  /** Without it the start counts as the first move. */
  start?(touch: Touch): void;
  move(touch: Touch): void;
  /** `isTap`: there was no movement. */
  end?(touch: Touch, isTap: boolean): void;
  /** One step with an arrow key. */
  step?(by: 1 | -1, arg: string): void;
  /** Vertical movements scroll or move the pane instead. */
  readonly sideways?: boolean;
  /** A deliberate horizontal movement can take over from a long press. */
  readonly dragAfterHold?: boolean;
  /** Taps are ignored. */
  readonly pullOnly?: boolean;
}
/** Distance of a drag for one step of a value, px. */
export const DIAL_PX = 10;
/** A drag sideways that counts in steps of `px`. `turn` gets the steps since its last call, to the right as positive ones. */
export function inSteps(px: number, turn: (steps: number, arg: string) => void): Pick<Slider, 'start' | 'move'> {
  let turned = 0;
  return {
    start() {
      turned = 0;
    },
    move({ dx, arg }) {
      const steps = Math.trunc(dx / px);
      if (steps !== turned) turn(steps - turned, arg);
      turned = steps;
    }
  };
}
const sliders = new Map<string, Slider>();
/** Defines the slider for `data-slide="name:argument"`. */
export function slider(name: SliderName, is: Slider): void {
  if (sliders.has(name)) throw new Error(`Duplicate slider ${name}`);
  sliders.set(name, is);
}
export function sliderOf(el: HTMLElement): readonly [slider: Slider, arg: string] | null {
  const [name, arg] = splitCommand(el.dataset['slide'] ?? '');
  const found = sliders.get(name);
  return found ? [found, arg] : null;
}

/** The explanation for a position on the screen. */
type Explain = (x: number, y: number, el: HTMLElement) => string;
const explanations = new Map<string, Explain>();
/**
 * Defines the explanations of a drawing with `data-explain="name"`, shown by a long press and to the mouse at rest. A slider follows only a movement or a tap of a
 * finger, so asking changes nothing.
 */
export function explain(name: string, textAt: Explain): void {
  explanations.set(name, textAt);
}
export const explanationOf = (el: HTMLElement): Explain | null => explanations.get(el.dataset['explain'] ?? '') ?? null;
