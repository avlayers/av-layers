/** Names of towns and summits, and the highest and lowest values in view. */
import type { Pos } from '@av/pilot';
import { drawn, type MapStyle } from '@av/tokens';
import { edges, type Size } from './camera.ts';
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
const isSummit = ({ rank }: Name): boolean => rank >= 4;

/** Important names first. */
export function writeNames(
  c: CanvasRenderingContext2D,
  names: readonly Name[],
  k: number,
  size: Size,
  toScreen: (at: Pos) => readonly [number, number],
  room: Room,
  { style, wordy, height }: NameStyle
): void {
  const gap = wordy ? 3 : 16;
  const [right, floor] = edges(size);
  c.textAlign = 'left';
  const shown = names.filter(({ rank }) => k >= FROM[rank][wordy ? 1 : 0]).sort((a, b) => a.rank - b.rank);
  for (const name of shown) {
    const [x, y] = toScreen(name.at);
    if (x < 0 || y < 0 || x > right || y > floor + 20) continue;
    const summit = isSummit(name);
    const high = summit && (wordy || k > HEIGHTS_FROM) ? name.height : undefined;
    const words = high === undefined ? name.text : `${name.text} ${height(high)}`;
    const lettering = style[RANKS[name.rank]];
    const wide = textWidth(c, words, lettering.font);
    const left = summit ? x + 8 : x - wide / 2;
    const base = y + 4;
    const isSeen = left >= 3 && left + wide <= right - 3 && base >= 12;
    if (!isSeen || !room.free([left - gap, base - 11 - gap / 2, left + wide + gap, base + 5 + gap / 2])) continue;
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

/** The tag of the highest place in view, dark with a triangle up, or of the lowest one, pale with a triangle down. */
export function writePeak(
  c: CanvasRenderingContext2D,
  words: string,
  at: readonly [number, number],
  corner: readonly [number, number],
  wide: number,
  isHigh: boolean
): void {
  const { font, ink, paper, high, low, width } = drawn.peak;
  const [x, y] = corner;
  const cx = x + 11.5;
  const cy = y + 11.5;
  const down = isHigh ? -1 : 1;
  const [ground, text] = isHigh ? [ink, paper] : [paper, ink];
  c.fillStyle = paper;
  c.strokeStyle = ink;
  c.lineWidth = width;
  c.beginPath();
  c.arc(at[0], at[1], 3.6, 0, 7);
  c.fill();
  c.stroke();
  c.beginPath();
  c.roundRect(x, y, wide, 23, isHigh ? 6 : 11.5);
  c.fillStyle = ground;
  c.fill();
  c.strokeStyle = text;
  c.stroke();
  c.beginPath();
  c.moveTo(cx - 4.6, cy - 3.4 * down);
  c.lineTo(cx + 4.6, cy - 3.4 * down);
  c.lineTo(cx, cy + 4.2 * down);
  c.closePath();
  c.fillStyle = isHigh ? high : low;
  c.fill();
  c.font = font;
  c.fillStyle = text;
  c.fillText(words, x + 20, y + 16.4);
}
