/** Towns and summits, written by our own hand: above the moving wind, clear of every mark, and in whatever script the map has. */
import type { Pos } from '@av/pilot';
import { light } from '@av/tokens';
import { edges, type Size } from './camera.ts';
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
  readonly dark: boolean;
  /** Everything gets its name earlier, for pilots who read more than signs. */
  readonly wordy: boolean;
  readonly family: string;
  /** A height the way the pilot reads it. */
  height(metres: number): string;
}
/** Pixels per world unit from which a rank shows, and from which it shows in the wordy look. */
const FROM: Record<Name['rank'], readonly [number, number]> = {
  0: [0, 0],
  1: [0.7, 0.7],
  2: [2.3, 2.3],
  3: [99, 4],
  4: [1.9, 1],
  5: [3.2, 3.2]
};
const FONT: Record<Name['rank'], string> = {
  0: '700 16px',
  1: '620 14px',
  2: '540 13px',
  3: '540 13px',
  4: '540 12.5px',
  5: '540 12.5px'
};

const widths = new Map<string, number>();
export function textWidth(c: CanvasRenderingContext2D, text: string, font: string): number {
  const key = font + text;
  let w = widths.get(key);
  if (w === undefined) {
    if (widths.size > 4000) widths.clear();
    c.font = font;
    widths.set(key, (w = c.measureText(text).width));
  }
  return w;
}
export function writeNames(
  c: CanvasRenderingContext2D,
  names: readonly Name[],
  k: number,
  size: Size,
  toScreen: (at: Pos) => readonly [number, number],
  room: Room,
  style: NameStyle
): void {
  const { dark, wordy, family } = style;
  const gap = wordy ? 3 : 16;
  const halo = dark ? 'rgba(11,24,38,.75)' : 'rgba(255,255,255,.85)';
  const town = dark ? '#c9d6e3' : '#43566a';
  const summit = dark ? '#afc0d1' : '#5b5148';
  c.textAlign = 'left';
  c.lineJoin = 'round';
  c.lineWidth = 3.6;
  c.strokeStyle = halo;
  const [right, floor] = edges(size);
  for (const name of [...names].sort((a, b) => a.rank - b.rank)) {
    if (k < FROM[name.rank][wordy ? 1 : 0]) continue;
    const [x, y] = toScreen(name.at);
    const peak = name.rank >= 4;
    const words =
      peak && name.height !== undefined && (k > 3.2 || wordy) ? `${name.text} ${style.height(name.height)}` : name.text;
    if (x < 0 || y < 0 || x > right || y > floor + 20) continue;
    const font = `${FONT[name.rank]} ${family}`;
    const w = textWidth(c, words, font);
    const left = peak ? x + 8 : x - w / 2;
    const base = y + 4;
    if (
      left < 3 ||
      left + w > right - 3 ||
      base < 12 ||
      !room.free([left - gap, base - 11 - gap / 2, left + w + gap, base + 5 + gap / 2])
    )
      continue;
    room.take([left - 3, base - 11, left + w + 3, base + 5]);
    c.font = font;
    c.strokeText(words, left, base);
    c.fillStyle = peak ? summit : town;
    c.fillText(words, left, base);
    if (!peak) continue;
    c.beginPath();
    c.moveTo(x, y - 4);
    c.lineTo(x + 4.5, y + 4);
    c.lineTo(x - 4.5, y + 4);
    c.closePath();
    c.fill();
  }
}

/** A number on the map, with a soft edge. */
export function writeNumber(
  c: CanvasRenderingContext2D,
  words: string,
  x: number,
  y: number,
  dark: boolean,
  family: string
): void {
  c.font = `700 12.5px ${family}`;
  c.textAlign = 'center';
  c.lineJoin = 'round';
  c.lineWidth = 3.4;
  c.strokeStyle = dark ? 'rgba(11,24,38,.75)' : 'rgba(255,255,255,.88)';
  c.strokeText(words, x, y);
  c.fillStyle = dark ? '#fff' : light.ink;
  c.fillText(words, x, y);
  c.textAlign = 'left';
}
/** The tag of the highest or lowest place in view: dark with a triangle up, pale with one down. */
export function writePeak(
  c: CanvasRenderingContext2D,
  words: string,
  at: readonly [number, number],
  corner: readonly [number, number],
  wide: number,
  high: boolean,
  family: string
): void {
  const [x, y] = corner;
  const cx = x + 11.5;
  const cy = y + 11.5;
  const d = high ? -1 : 1;
  const ink = light.ink;
  c.fillStyle = 'rgba(255,255,255,.95)';
  c.strokeStyle = ink;
  c.lineWidth = 1.8;
  c.beginPath();
  c.arc(at[0], at[1], 3.6, 0, 7);
  c.fill();
  c.stroke();
  c.beginPath();
  c.roundRect(x, y, wide, 23, high ? 6 : 11.5);
  c.fillStyle = high ? ink : '#fff';
  c.fill();
  c.lineWidth = high ? 1.4 : 1.8;
  c.strokeStyle = high ? '#fff' : ink;
  c.stroke();
  c.beginPath();
  c.moveTo(cx - 4.6, cy - 3.4 * d);
  c.lineTo(cx + 4.6, cy - 3.4 * d);
  c.lineTo(cx, cy + 4.2 * d);
  c.closePath();
  c.fillStyle = high ? '#ffd54a' : '#2f7ec0';
  c.fill();
  c.font = `780 14px ${family}`;
  c.fillStyle = high ? '#fff' : ink;
  c.fillText(words, x + 20, y + 16.4);
}
