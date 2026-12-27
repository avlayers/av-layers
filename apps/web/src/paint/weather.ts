/** Clouds, rain and storms above a row of hours. */
import { shapes } from '@av/sky';
import { f } from '@av/sky/math';
import { path } from '@av/sky/svg';
import type { Bar, Bars } from '../core/bar.ts';
import { runsOf } from './runs.ts';

interface Look {
  /** Height of the clouds, px. */
  readonly bank: number;
  /** Between streaks of rain, px. Null leaves them out. */
  readonly gap: number | null;
  /** The most bolts, and their distance, height and size. */
  readonly bolts: { readonly max: number; readonly apart: number; readonly drop: number; readonly size: number };
}
const SMALL: Look = { bank: 6, gap: 6, bolts: { max: 1, apart: 60, drop: 11, size: 0.62 } };
/** In a list the rain of every row would draw more attention than the hills, so only the grey of the clouds shows it. */
const LOOKS = {
  large: { bank: 9, gap: 9, bolts: { max: 3, apart: 34, drop: 15, size: 0.95 } },
  small: SMALL,
  list: { ...SMALL, gap: null }
} as const satisfies Record<string, Look>;
const SKIES = { 0: null, 1: 'cloud', 2: 'rain', 3: 'storm' } as const satisfies Record<Bar['sky'], string | null>;

function bank(a: number, b: number, y: number, h: number, sky: string): string {
  const count = Math.max(2, Math.round((b - a) / Math.max(7, h * 1.5)));
  const w = (b - a) / count;
  const puff = (i: number): string => {
    const deep = i % 2 ? 0.5 : 0.42;
    const side = i % 2 ? 0.62 : 0.5;
    return `q${f(-w * 0.08)} ${f(h * side)} ${f(-w / 2)} ${f(h * deep)}q${f(-w * 0.46)} ${f(h * 0.02)} ${f(-w / 2)} ${f(-h * deep)}`;
  };
  const puffs = Array.from({ length: count }, (_, i) => puff(i)).join('');
  return path('cloud-bank', `M${f(a)} ${f(y)}H${f(b)}V${f(y + h * 0.45)}${puffs}Z`, { sky });
}
function bolts(a: number, b: number, top: number, { max, apart, drop, size }: Look['bolts']): string {
  const first = a + Math.min(12, (b - a) / 2);
  const places = Array.from({ length: max }, (_, i) => first + i * apart).filter(x => x < b - 1);
  return places.map(x => shapes.bolt(x, top + drop, size)).join('');
}

/** `x0` is the left edge and `w` the width of an hour. */
export function weather(
  bars: Bars,
  x0: number,
  w: number,
  top: number,
  bottom: number,
  size: keyof typeof LOOKS = 'large'
): string {
  const look: Look = LOOKS[size];
  const rain = (a: number, b: number): string =>
    look.gap === null
      ? ''
      : shapes.fall(a, b, top + look.bank - 1, bottom - 3, { kind: 'rain', rate: 1, melt: null, gap: look.gap });
  return runsOf(bars, bar => bar.sky)
    .map(({ from, to, first }) => {
      const sky = SKIES[first.sky];
      if (!sky) return '';
      const a = x0 + from * w;
      const b = x0 + (to + 1) * w;
      return (
        (sky === 'cloud' ? '' : rain(a, b)) +
        bank(a, b, top, look.bank, sky) +
        (sky === 'storm' ? bolts(a, b, top, look.bolts) : '')
      );
    })
    .join('');
}
