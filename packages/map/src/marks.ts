/** Positions and sizes of the marks of launches, and which of them have a name. The open launch, saved ones and the best come first. */
import { edges, type Size } from './camera.ts';
import { Room, type Rect } from './room.ts';

export interface MarkRequest {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly name: string;
  /** The open launch is always shown in full. */
  readonly open: boolean;
  /** Show the name if there is room. */
  readonly named: boolean;
  /** The value of the coloured layer at this launch. */
  readonly value?: string;
}
export interface PlacedMark {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly form: 'full' | 'value' | 'dot';
  readonly side: 'left' | 'right' | 'below' | null;
  /** Width for the name of the open launch if it fits on neither side, px. */
  readonly max?: number;
}
interface MarkStyle {
  /** At small scales every mark is a dot. */
  readonly isFar: boolean;
  /** Width of a text, px. */
  measure(text: string, kind: 'name' | 'value'): number;
}
/** Half the size of each form, px. */
const FULL = 21;
const DOT = 9;
const VALUE = 14;
/** From the centre of a mark to its label, and the same with a ring around the mark, px. The same as `--beside` in the stylesheet. */
const BESIDE = 20;
const BESIDE_RING = 28;
/** Distance of a name from the edges of the map, px. */
const MARGIN = 2;
const square = (x: number, y: number, half: number): Rect => [x - half, y - half, x + half, y + half];

/** `requests`: most important first. */
export function placeMarks(
  requests: readonly MarkRequest[],
  size: Size,
  room: Room,
  { isFar, measure }: MarkStyle
): PlacedMark[] {
  const [edge, floor] = edges(size);
  type Place = Omit<PlacedMark, 'id' | 'x' | 'y'>;
  const dot = ({ x, y }: MarkRequest): Place | null => {
    if (!room.free(square(x, y, DOT))) return null;
    room.take(square(x, y, DOT + 2));
    return { form: 'dot', side: null };
  };
  const value = (wish: MarkRequest, words: string): Place | null => {
    const { x, y } = wish;
    const half = (measure(words, 'value') + 32) / 2;
    const box: Rect = [x - half, y - VALUE, x + half, y + VALUE];
    const isSeen = box[0] > 3 && box[2] < edge - 3 && box[1] > 0 && box[3] < floor;
    if (!wish.open && !(isSeen && room.free(box))) return dot(wish);
    room.take(box);
    return { form: 'value', side: null };
  };
  const full = (wish: MarkRequest): Place | null => {
    const { x, y, name, open, named } = wish;
    if (!open && (isFar || !room.free(square(x, y, FULL)))) return dot(wish);
    room.take(square(x, y, FULL));
    if (!named && !open) return { form: 'full', side: null };
    const side = placeLabel({ x, y, wide: measure(name, 'name') + 6, ring: open }, size, room);
    if (side || !open) return { form: 'full', side };
    return { form: 'full', side: x > edge / 2 ? 'left' : 'right', max: Math.max(x, edge - x) - BESIDE_RING - 6 };
  };
  const placed = requests.flatMap((wish): (PlacedMark & { readonly wish: MarkRequest })[] => {
    const place = wish.value === undefined ? full(wish) : value(wish, wish.value);
    return place ? [{ id: wish.id, x: wish.x, y: wish.y, ...place, wish }] : [];
  });
  /* names below a value come after all marks */
  const fitsBelow = ({ x, y, name }: MarkRequest): boolean => {
    const half = (measure(name, 'name') + 6) / 2;
    const under: Rect = [x - half, y + VALUE, x + half, y + VALUE + 19];
    return under[0] > MARGIN && under[2] < edge - MARGIN && under[3] < floor && room.claim(under);
  };
  return placed.map(({ wish, ...mark }) =>
    mark.form === 'value' && (wish.named || wish.open) && fitsBelow(wish) ? { ...mark, side: 'below' } : mark
  );
}

interface LabelRequest {
  readonly x: number;
  readonly y: number;
  readonly wide: number;
  /** The mark is selected. */
  readonly ring?: boolean;
  readonly leftFirst?: boolean;
}
/** The side of a point with room for its label, or null. */
export function placeLabel(
  { x, y, wide, ring = false, leftFirst = false }: LabelRequest,
  size: Size,
  room: Room
): 'left' | 'right' | null {
  const near = (ring ? BESIDE_RING : BESIDE) + 2;
  const far = near + 2 + wide;
  const boxes = {
    right: [x + near, y - 10, x + far, y + 10],
    left: [x - far, y - 10, x - near, y + 10]
  } as const;
  const isSeen = (box: Rect) => box[0] > MARGIN && box[2] < edges(size)[0] - MARGIN;
  const order = leftFirst ? (['left', 'right'] as const) : (['right', 'left'] as const);
  return order.find(side => isSeen(boxes[side]) && room.claim(boxes[side])) ?? null;
}
