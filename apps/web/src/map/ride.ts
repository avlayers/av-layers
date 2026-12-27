/** A wing on a line: a tap or a drag on the side view moves it, the arrow keys do so in steps, and it flies to the end while the pane plays. */
import type { Pos } from '@av/pilot';
import { clamp } from '@av/sky/math';
import { film, stopPlay } from '../core/clockwork.ts';
import { beat, render } from '../core/frames.ts';
import { isIn3d, type Pane } from '../core/state.ts';
import { slider, type Touch } from '../core/touch.ts';
import { isInView } from '../core/view.ts';
import { flyTo, isFlying } from './camera.ts';
import { mapHour } from './tools.ts';

interface Ride {
  /** Length of the line, m; null while there is none. */
  readonly length: () => number | null;
  /** Distance of the wing from the start, m. */
  readonly along: () => number;
  /** The distance at a position in a picture `w` px wide, m. */
  readonly under: (x: number, w: number, length: number) => number;
  readonly move: (metres: number) => void;
  /** Duration of a flight along the whole line, s. */
  readonly seconds: number;
}
/** Step of an arrow key as a share of the line. */
const STEP = 1 / 40;
/** `pane:w` is the slider of a picture `w` px wide. */
export function rides(pane: Pane, { length, along, under, move, seconds }: Ride): void {
  const place = ({ x, arg }: Touch): void => {
    const all = length();
    const w = Number(arg);
    if (all !== null) move(under(x * w, w, all));
  };
  slider(pane, {
    sideways: true,
    start(touch) {
      stopPlay();
      place(touch);
    },
    move: place,
    end: render,
    step(by) {
      const all = length();
      if (all !== null) move(clamp(along() + by * STEP * all, 0, all));
    }
  });
  /** Where the flight left the wing. Moved from there by hand, the flight is over. */
  let last = 0;
  const fly = (metres: number): void => {
    const hour = mapHour();
    move(metres);
    last = along();
    if (mapHour() !== hour) render();
  };
  film(pane, {
    start() {
      const all = length();
      if (all === null) return false;
      fly(along() < all ? along() : 0);
      return true;
    },
    step(dt) {
      const all = length();
      if (all === null || along() !== last) return false;
      fly(Math.min(all, last + (dt / seconds) * all));
      return last < all;
    }
  });
}
/** The map follows the wing to a place that is not on the screen. */
export function followWing(at: Pos | undefined): void {
  if (at && !isIn3d() && !isInView(at) && !isFlying()) flyTo(at);
  beat();
}
