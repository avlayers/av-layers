/** Positions and sizes of the marks of launches, and which of them have a name. The chosen launch, saved ones and the best come first. */
import { by } from '@av/air/math';
import { edges, type Size } from './camera.ts';
import { Room, type Rect } from './room.ts';

export interface MarkRequest {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly name: string;
  /** The chosen launch has its room before all others. */
  readonly chosen: boolean;
  /** Show the name if there is room. The chosen one always has it, cut if it is too long. */
  readonly named: boolean;
  /** A line below the name. */
  readonly note?: string | null;
  /** A number beside the sign. */
  readonly value?: string | null;
  /** Nothing is known of it. */
  readonly blank?: boolean;
}
/** Where a label is: its side of the mark, its distance from the centre, and its width if it is cut, px. */
export interface LabelPlace {
  readonly side: 'left' | 'right' | 'below';
  readonly from: number;
  readonly max?: number;
}
export interface PlacedMark {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  /** `point` marks a launch without a forecast; `small` is drawn on a canvas where there is no room for a button. */
  readonly form: 'full' | 'value' | 'dot' | 'point' | 'small';
  readonly label: LabelPlace | null;
}
interface MarkStyle {
  /** At small scales every mark is a dot. */
  readonly isFar: boolean;
  /** Most marks with a button; any further ones are `small`. */
  readonly max?: number;
  /** Width of a text, px. */
  measure(text: string, kind: 'name' | 'note' | 'value'): number;
}
/** Half the room of each form, px. */
const FULL = 21;
const DOT = 9;
const VALUE = 14;
/** From the centre of a mark to its label, and the same with a ring around the mark, px. A label starts outside `FULL`, the room of its own mark. */
const BESIDE = 20;
const BESIDE_RING = 28;
/** Where the name of a launch is drawn, px: closer than its room, because the sign is smaller than `FULL`. */
const NAME = 15;
const NAME_RING = 21;
/** Distance of a name from the edges of the map, px. */
const MARGIN = 2;
const square = (x: number, y: number, half: number): Rect => [x - half, y - half, x + half, y + half];

/** `requests`: most important first. */
export function placeMarks(
  requests: readonly MarkRequest[],
  size: Size,
  room: Room,
  { isFar, max, measure }: MarkStyle
): PlacedMark[] {
  const [edge, floor] = edges(size);
  type Place = Omit<PlacedMark, 'id' | 'x' | 'y'>;
  const small: Place = { form: 'small', label: null };
  const dot = ({ x, y }: MarkRequest, form: 'dot' | 'point' = 'dot'): Place => {
    if (!room.free(square(x, y, DOT))) return small;
    room.take(square(x, y, DOT + 2));
    return { form, label: null };
  };
  const value = (wish: MarkRequest, words: string): Place => {
    const { x, y } = wish;
    const half = (measure(words, 'value') + 32) / 2;
    const box: Rect = [x - half, y - VALUE, x + half, y + VALUE];
    const isSeen = box[0] > 3 && box[2] < edge - 3 && box[1] > 0 && box[3] < floor;
    if (!isSeen || !room.free(box)) return dot(wish);
    room.take(box);
    return { form: 'value', label: null };
  };
  const full = (wish: MarkRequest): Place => {
    const { x, y, name, note, chosen, named } = wish;
    if (!chosen && (isFar || !room.free(square(x, y, FULL)))) return dot(wish);
    room.take(square(x, y, FULL));
    if (!named) return { form: 'full', label: null };
    const wide = Math.max(measure(name, 'name'), note ? measure(note, 'note') : 0) + 6;
    const label = placeLabel({ x, y, wide, lines: note ? 2 : 1, ring: chosen }, size, room);
    const from = chosen ? NAME_RING : NAME;
    if (label || !chosen) return { form: 'full', label: label && { ...label, from } };
    const side = x > edge / 2 ? 'left' : 'right';
    return { form: 'full', label: { side, from, max: Math.max(x, edge - x) - from - 6 } };
  };
  const choose = (wish: MarkRequest): Place => {
    if (wish.chosen) return full(wish);
    if (wish.blank) return dot(wish, 'point');
    return wish.value ? value(wish, wish.value) : full(wish);
  };
  let buttons = 0;
  const place = (wish: MarkRequest): Place => {
    if (!wish.chosen && max !== undefined && buttons >= max) return small;
    const at = choose(wish);
    if (at.form !== 'small') buttons++;
    return at;
  };
  const placed = requests
    .toSorted(by(({ chosen }) => (chosen ? 0 : 1)))
    .map((wish): PlacedMark & { readonly wish: MarkRequest } => ({
      id: wish.id,
      x: wish.x,
      y: wish.y,
      ...place(wish),
      wish
    }));
  /* names below a value come after all marks */
  const fitsBelow = ({ x, y, name }: MarkRequest): boolean => {
    const half = (measure(name, 'name') + 6) / 2;
    const under: Rect = [x - half, y + VALUE, x + half, y + VALUE + 19];
    return under[0] > MARGIN && under[2] < edge - MARGIN && under[3] < floor && room.claim(under);
  };
  return placed.map(({ wish, ...mark }) =>
    mark.form === 'value' && wish.named && fitsBelow(wish) ? { ...mark, label: { side: 'below', from: VALUE } } : mark
  );
}

/** Half the height of a label with one line and with two, px. */
const HALF_LINES = { 1: 10, 2: 18 } as const;
interface LabelRequest {
  readonly x: number;
  readonly y: number;
  readonly wide: number;
  readonly lines?: keyof typeof HALF_LINES;
  /** The mark is selected. */
  readonly ring?: boolean;
}
/** The side of a point with room for its label; null if neither has room. */
export function placeLabel(
  { x, y, wide, lines = 1, ring = false }: LabelRequest,
  size: Size,
  room: Room
): LabelPlace | null {
  const from = ring ? BESIDE_RING : BESIDE;
  const near = from + 2;
  const far = near + 2 + wide;
  const half = HALF_LINES[lines];
  const boxes = {
    right: [x + near, y - half, x + far, y + half],
    left: [x - far, y - half, x - near, y + half]
  } as const;
  const isSeen = (box: Rect) => box[0] > MARGIN && box[2] < edges(size)[0] - MARGIN;
  const side = (['right', 'left'] as const).find(one => isSeen(boxes[one]) && room.claim(boxes[one]));
  return side ? { side, from } : null;
}
