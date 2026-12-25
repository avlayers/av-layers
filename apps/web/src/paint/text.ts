/** Text and gradients inside drawings. */
import { f } from '@av/sky/math';

interface TextStyle {
  readonly size?: number;
  readonly weight?: number;
  readonly color?: string;
  readonly align?: 'start' | 'middle' | 'end';
  /** Colour of a soft edge that keeps the text readable over anything. */
  readonly halo?: string;
}
export const INK = 'var(--wm-ink)';
export const SOFT = 'var(--wm-ink-soft)';
export const PAPER = 'var(--wm-paper)';
export const SKY_LOW = 'var(--wm-sky-low)';
export const TIME = 'var(--wm-time)';
/** What a day of hours leaves free on the left for numbers and on the right for the thumb, the same in every drawing. */
export const GUTTER = 44;
export const EDGE = 8;
/** With a capital letter in front. */
export const capital = (words: string): string => words.replace(/^./, letter => letter.toUpperCase());
/** Height of the small picture of an hour. */
export const PICTURE_H = 132;
export const text = (
  x: number,
  y: number,
  words: string,
  { size = 12.5, weight = 680, color = SOFT, align = 'start', halo }: TextStyle = {}
): string =>
  `<text x="${f(x)}" y="${f(y)}" font-size="${size}" font-weight="${weight}" fill="${color}" text-anchor="${align}" letter-spacing="-.3"${halo ? ` stroke="${halo}" stroke-width="3.400" stroke-opacity=".88" paint-order="stroke" stroke-linejoin="round"` : ''}>${words}</text>`;
export const skyGradient = (id: string): string =>
  `<linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="var(--wm-sky-top)"/><stop offset="1" stop-color="var(--wm-sky-low)"/></linearGradient>`;
/** The orange line of time, from the top of a chart to `y`. */
export const timeLine = (x: number, y: number): string =>
  `<path d="M${f(x)} 0V${f(y)}" stroke="#fff" stroke-width="5" stroke-opacity=".85"/><path d="M${f(x)} 0V${f(y)}" stroke="${TIME}" stroke-width="2.200"/>`;
