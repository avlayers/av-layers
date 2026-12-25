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
/** Half the size of a mark in each form, px. */
const FULL = 21;
const DOT = 9;
const VALUE = 14;
/** From the middle of a mark to its label, px; with a ring around the mark. `--beside` in the styles of the map puts it there. */
const BESIDE = 20;
const BESIDE_RING = 28;
/** A name keeps this far from the edges of the map, px. */
const RIM = 2;
const square = (x: number, y: number, half: number): Rect => [x - half, y - half, x + half, y + half];

/** `wishes` in the order of their importance. */
export function placeMarks(
  wishes: readonly MarkWish[],
  size: Size,
  room: Room,
  { far, measure }: MarkStyle
): PlacedMark[] {
  const [edge, floor] = edges(size);
  type Place = Omit<PlacedMark, 'id' | 'x' | 'y'>;
  const dot = ({ x, y }: MarkWish): Place | null => {
    if (!room.free(square(x, y, DOT))) return null;
    room.take(square(x, y, DOT + 2));
    return { form: 'dot', side: null };
  };
  const value = (wish: MarkWish, words: string): Place | null => {
    const { x, y } = wish;
    const half = (measure(words, 'value') + 32) / 2;
    const box: Rect = [x - half, y - VALUE, x + half, y + VALUE];
    const isSeen = box[0] > 3 && box[2] < edge - 3 && box[1] > 0 && box[3] < floor;
    if (!wish.open && !(isSeen && room.free(box))) return dot(wish);
    room.take(box);
    return { form: 'value', side: null };
  };
  const full = (wish: MarkWish): Place | null => {
    const { x, y, name, open, named } = wish;
    if (!open && (far || !room.free(square(x, y, FULL)))) return dot(wish);
    room.take(square(x, y, FULL));
    if (!named && !open) return { form: 'full', side: null };
    const side = placeLabel({ x, y, wide: measure(name, 'name') + 6, ring: open }, size, room);
    if (side || !open) return { form: 'full', side };
    return { form: 'full', side: x > edge / 2 ? 'left' : 'right', most: Math.max(x, edge - x) - BESIDE_RING - 6 };
  };
  const placed = wishes.flatMap((wish): (PlacedMark & { readonly wish: MarkWish })[] => {
    const place = wish.value === undefined ? full(wish) : value(wish, wish.value);
    return place ? [{ id: wish.id, x: wish.x, y: wish.y, ...place, wish }] : [];
  });
  /* a name under a number waits until every launch has its mark */
  const fitsBelow = ({ x, y, name }: MarkWish): boolean => {
    const half = (measure(name, 'name') + 6) / 2;
    const under: Rect = [x - half, y + VALUE, x + half, y + VALUE + 19];
    return under[0] > RIM && under[2] < edge - RIM && under[3] < floor && room.claim(under);
  };
  return placed.map(({ wish, ...mark }) =>
    mark.form === 'value' && (wish.named || wish.open) && fitsBelow(wish) ? { ...mark, side: 'below' } : mark
  );
}

interface LabelWish {
  readonly x: number;
  readonly y: number;
  readonly wide: number;
  /** The mark is the chosen one. */
  readonly ring?: boolean;
  readonly leftFirst?: boolean;
}
/** The side of a point where its label finds room, null when there is none. */
export function placeLabel(
  { x, y, wide, ring = false, leftFirst = false }: LabelWish,
  size: Size,
  room: Room
): 'left' | 'right' | null {
  const near = (ring ? BESIDE_RING : BESIDE) + 2;
  const far = near + 2 + wide;
  const boxes = {
    right: [x + near, y - 10, x + far, y + 10],
    left: [x - far, y - 10, x - near, y + 10]
  } as const;
  const isSeen = (box: Rect) => box[0] > RIM && box[2] < edges(size)[0] - RIM;
  const order = leftFirst ? (['left', 'right'] as const) : (['right', 'left'] as const);
  return order.find(side => isSeen(boxes[side]) && room.claim(boxes[side])) ?? null;
}
