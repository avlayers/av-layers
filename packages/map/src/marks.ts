/** Where the marks of launches stand, how large, and which of them get a name. The open one, the pilot's own and the best come first. */
import { edges, type Size } from './camera.ts';
import { Room, type Rect } from './room.ts';

export interface MarkWish {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly name: string;
  /** The open launch always shows, whatever is in its way. */
  readonly open: boolean;
  /** A name is wanted. */
  readonly named: boolean;
  /** On a colour layer: what the layer says here. The mark carries it. */
  readonly value?: string;
}
export interface PlacedMark {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly form: 'full' | 'value' | 'dot';
  readonly side: 'left' | 'right' | 'below' | null;
  /** Where the name of the open launch fits on neither side: the room it has, px. */
  readonly most?: number;
}
interface MarkStyle {
  /** Zoomed far out every mark is a dot. */
  readonly far: boolean;
  /** Width of a text in pixels. */
  measure(text: string, kind: 'name' | 'value'): number;
}
const FULL = 21;
const DOT = 9;
const VALUE = 14;

/** `wishes` in the order of their importance. */
export function placeMarks(
  wishes: readonly MarkWish[],
  size: Size,
  room: Room,
  { far, measure }: MarkStyle
): PlacedMark[] {
  /* a name under a number waits until every launch has its mark */
  const placed: PlacedMark[] = [];
  const names: (() => void)[] = [];
  const [edge, floor] = edges(size);
  const around = (x: number, y: number, r: number): Rect => [x - r, y - r, x + r, y + r];
  for (const { id, x, y, name, open, named, value } of wishes) {
    const put = (form: PlacedMark['form'], side: PlacedMark['side'] = null, most?: number) =>
      placed.push({ id, x, y, form, side, ...(most === undefined ? {} : { most }) });
    const dot = () => {
      if (room.free(around(x, y, DOT))) {
        room.take(around(x, y, DOT + 2));
        put('dot');
      }
    };
    if (value !== undefined) {
      const half = (measure(value, 'value') + 32) / 2;
      const box: Rect = [x - half, y - VALUE, x + half, y + VALUE];
      if (open || (room.free(box) && box[0] > 3 && box[2] < edge - 3 && box[1] > 0 && box[3] < floor)) {
        room.take(box);
        const half = (measure(name, 'name') + 6) / 2;
        const under: Rect = [x - half, y + VALUE, x + half, y + VALUE + 19];
        const i = placed.length;
        put('value');
        if (named || open)
          names.push(() => {
            if (under[0] > 2 && under[2] < edge - 2 && under[3] < floor && room.claim(under))
              placed[i] = { ...placed[i]!, side: 'below' };
          });
      } else dot();
      continue;
    }
    if (!open && (far || !room.free(around(x, y, FULL)))) {
      dot();
      continue;
    }
    room.take(around(x, y, FULL));
    if (!named && !open) {
      put('full');
      continue;
    }
    const wide = measure(name, 'name') + 6;
    const right: Rect = [x + 22, y - 10, x + 24 + wide, y + 10];
    const left: Rect = [x - 24 - wide, y - 10, x - 22, y + 10];
    if (right[2] < edge - 2 && room.claim(right)) put('full', 'right');
    else if (left[0] > 2 && room.claim(left)) put('full', 'left');
    else if (!open) put('full');
    else put('full', x > edge / 2 ? 'left' : 'right', Math.max(x, edge - x) - 26);
  }
  for (const name of names) name();
  return placed;
}

/** A point with a label beside it: a landing, a station, a turnpoint. `side` is where the label found room, null when there was none. */
export function placeLabel(
  x: number,
  y: number,
  wide: number,
  size: Size,
  room: Room,
  leftFirst = false
): 'left' | 'right' | null {
  const right: Rect = [x + 20, y - 10, x + 24 + wide, y + 10];
  const left: Rect = [x - 24 - wide, y - 10, x - 20, y + 10];
  for (const side of leftFirst ? (['left', 'right'] as const) : (['right', 'left'] as const)) {
    const box = side === 'left' ? left : right;
    if (box[0] > 2 && box[2] < edges(size)[0] - 2 && room.claim(box)) return side;
  }
  return null;
}
