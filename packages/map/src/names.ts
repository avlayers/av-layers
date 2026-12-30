/** Names of towns and summits, and the highest and lowest values in view. */
import { xNear, type Pos } from '@av/pilot';
import { drawn, type MapStyle } from '@av/tokens';
import { edges, toScreen, type Size, type View } from './camera.ts';
import { textWidth, writeOn } from './pen.ts';
import type { Room } from './room.ts';

export interface Name {
  readonly text: string;
  readonly at: Pos;
  /** 0 city, 1 town, 2 village, 3 hamlet; summits 4 and small summits 5. */
  readonly rank: 0 | 1 | 2 | 3 | 4 | 5;
  /** Height of a summit, m. */
  readonly height?: number;
}
interface NameStyle {
  readonly style: MapStyle['names'];
  /** Names appear at smaller scales. */
  readonly wordy: boolean;
  /** A height in the unit of the pilot. */
  height(metres: number): string;
}
/** Pixels per world unit from which a rank is shown, and the same with `wordy`. */
const FROM: Record<Name['rank'], readonly [number, number]> = {
  0: [0, 0],
  1: [0.7, 0.7],
  2: [2.3, 2.3],
  3: [99, 4],
  4: [1.9, 1],
  5: [3.2, 3.2]
};
const RANKS = {
  0: 'city',
  1: 'town',
  2: 'village',
  3: 'village',
  4: 'summit',
  5: 'summit'
} as const satisfies Record<Name['rank'], keyof MapStyle['names']>;
/** Pixels per unit from which summits get their height. */
const HEIGHTS_FROM = 3.2;
export const isSummit = ({ rank }: Name): boolean => rank >= 4;
/** Cities, towns and larger villages. */
export const isTown = ({ rank }: Name): boolean => rank < 3;

/** Important names first. */
export function writeNames(
  c: CanvasRenderingContext2D,
  names: readonly Name[],
  { view, size }: { readonly view: View; readonly size: Size },
  room: Room,
  { style, wordy, height }: NameStyle
): void {
  const { k } = view;
  const gap = wordy ? 3 : 16;
  const [right, floor] = edges(size);
  c.textAlign = 'left';
  const shown = names.filter(({ rank }) => k >= FROM[rank][wordy ? 1 : 0]).sort((a, b) => a.rank - b.rank);
  for (const name of shown) {
    const [x, y] = toScreen(view, size, xNear(name.at[0], view.x), name.at[1]);
    if (x < 0 || y < 0 || x > right || y > floor + 20) continue;
    const summit = isSummit(name);
    const high = summit && (wordy || k > HEIGHTS_FROM) ? name.height : undefined;
    const words = high === undefined ? name.text : `${name.text} ${height(high)}`;
    const lettering = style[RANKS[name.rank]];
    const wide = textWidth(c, words, lettering.font);
    const left = summit ? x + 8 : x - wide / 2;
    const base = y + 4;
    const isSeen = left >= 3 && left + wide <= right - 3 && base >= 12;
    if (!isSeen || !room.fits([left - gap, base - 11 - gap / 2, left + wide + gap, base + 5 + gap / 2])) continue;
    room.take([left - 3, base - 11, left + wide + 3, base + 5]);
    writeOn(c, lettering, words, left, base);
    if (summit) triangle(c, x, y);
  }
}
function triangle(c: CanvasRenderingContext2D, x: number, y: number): void {
  c.beginPath();
  c.moveTo(x, y - 4);
  c.lineTo(x + 4.5, y + 4);
  c.lineTo(x - 4.5, y + 4);
  c.closePath();
  c.fill();
}

/** The highest or lowest place in view, and its value. */
interface Peak {
  readonly at: readonly [x: number, y: number];
  readonly words: string;
  readonly isHigh: boolean;
  /** The top left corner of the tag, and its width. */
  readonly corner: readonly [x: number, y: number];
  readonly width: number;
}
/** Sizes of a peak, px: the ring at the place, the height of the tag, and the space beside its text. */
export const PEAK = { ring: 3.6, height: 23, before: 20, after: 6 } as const;
/** Corners of the tag of a high place; the one of a low place is round. */
const CORNERS = 6;
/** A ring at the place, and a tag: dark with a triangle up for the highest, pale with a triangle down for the lowest. */
export function writePeak(c: CanvasRenderingContext2D, { at, words, isHigh, corner: [x, y], width }: Peak): void {
  const { font, ink, paper, high, low, width: line } = drawn.peak;
  const [ground, text] = isHigh ? [ink, paper] : [paper, ink];
  const fill = (color: string): void => {
    c.fillStyle = color;
    c.fill();
  };
  c.lineWidth = line;
  c.strokeStyle = ink;
  c.beginPath();
  c.arc(...at, PEAK.ring, 0, 7);
  fill(paper);
  c.stroke();
  c.strokeStyle = text;
  c.beginPath();
  c.roundRect(x, y, width, PEAK.height, isHigh ? CORNERS : PEAK.height / 2);
  fill(ground);
  c.stroke();
  const [cx, cy, up] = [x + PEAK.height / 2, y + PEAK.height / 2, isHigh ? -1 : 1];
  c.beginPath();
  c.moveTo(cx - 4.6, cy - 3.4 * up);
  c.lineTo(cx + 4.6, cy - 3.4 * up);
  c.lineTo(cx, cy + 4.2 * up);
  c.closePath();
  fill(isHigh ? high : low);
  c.font = font;
  c.fillStyle = text;
  c.fillText(words, x + PEAK.before, y + 16.4);
}
