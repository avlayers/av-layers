/** Things a finger pulls along. The markup names one with `data-slide="name:argument"`; the file that owns it says here what a pull means. */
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
  start?(touch: Touch): void;
  move(touch: Touch): void;
  /** `tap`: the finger came and went without moving. */
  end?(touch: Touch, tap: boolean): void;
  /** Inside the pane a finger first shows its direction: sideways slides, up and down moves the pane. */
  readonly sideways?: boolean;
  /** A tap alone does nothing. */
  readonly pullOnly?: boolean;
}
const sliders = new Map<string, Slider>();
export function slider(name: string, is: Slider): void {
  if (sliders.has(name)) throw new Error(`Slider ${name} is defined twice`);
  sliders.set(name, is);
}
export const sliderOf = (el: HTMLElement): readonly [Slider, string] | null => {
  const text = el.dataset.slide ?? '';
  const at = text.indexOf(':');
  const is = sliders.get(at < 0 ? text : text.slice(0, at));
  return is ? [is, at < 0 ? '' : text.slice(at + 1)] : null;
};
