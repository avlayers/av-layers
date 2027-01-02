/** A wing on a line: a tap or a drag on the side view moves it, the arrow keys do so in steps, and it flies to the end while the pane plays. */
import type { MapDrag } from '@av/map';
import { metresTo, type Pos } from '@av/pilot';
import { clamp } from '@av/air/math';
import { film, isIn3d, isInView, render, S, stopPlay, type Pane } from '@av/state';
import { WING_MARK } from '@av/charts';
import { rollback, slider, type Touch } from '../dom/touch.ts';
import { flyTo, isFlying } from './camera.ts';
import { mapHour, type Extra } from './tools.ts';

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
export function rides(pane: Extract<Pane, 'route' | 'glide'>, ride: Ride): Ride {
  const { length, along, under, move, seconds } = ride;
  const place = ({ x, arg }: Touch): void => {
    const all = length();
    const w = Number(arg);
    if (all !== null) move(under(x * w, w, all));
  };
  slider(pane, {
    snapshot: () => (pane === 'route' ? rollback(S.route, 'along', 'selected') : rollback(S.glide, 'along')),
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
    has: () => length() !== null,
    start: () => {
      if (!isIn3d()) fly(along() < length()! ? along() : 0);
    },
    step(dt) {
      if (isIn3d()) return true;
      const all = length();
      if (all === null || along() !== last) return false;
      fly(Math.min(all, last + (dt / seconds) * all));
      return last < all;
    }
  });
  return ride;
}
/** Places on a line that are this close together are equally near to a finger, px. */
const EQUAL = 16;
/** Moves the wing along its line on the map. */
export const dragWing = (path: readonly Pos[], { along, move }: Pick<Ride, 'along' | 'move'>): MapDrag => ({
  move: to => move(metresTo(path, to, { metres: along(), within: EQUAL / S.map.k })),
  end: render
});
/** The mark of a wing that was moved from the start. */
export const wingMark = (mark: Pick<Extra, 'at' | 'label' | 'act'>, name: string): Extra => ({
  ...mark,
  id: 'wing',
  kind: 'wing',
  art: WING_MARK,
  name: `Position, ${name}`
});
/** The map follows the wing to a place that is not on the screen. */
export function followWing(at: Pos | undefined): void {
  if (at && !isIn3d() && !isInView(at) && !isFlying()) flyTo(at);
}
