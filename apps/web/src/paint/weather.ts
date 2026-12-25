/** Cloud, rain and storms that hang over a row of hours. */
import { shapes } from '@av/sky';
import { f } from '@av/sky/math';
import { light } from '@av/tokens';
import type { Bar, Bars } from '../core/bar.ts';
import { runsOf } from './runs.ts';

interface Look {
  /** Height of the cloud bank, px. */
  readonly bank: number;
  /** Pixels between streaks of rain, and how thick they are. */
  readonly gap: number;
  readonly thick: number;
  /** Bolts: how many at most, how far apart, how low and how large. */
  readonly bolts: { readonly most: number; readonly apart: number; readonly drop: number; readonly size: number };
}
const LARGE: Look = { bank: 9, gap: 9, thick: 1.5, bolts: { most: 3, apart: 34, drop: 15, size: 0.95 } };
const SMALL: Look = { bank: 6, gap: 6, thick: 1.1, bolts: { most: 1, apart: 60, drop: 11, size: 0.62 } };
/** Colours of the bank by what hangs there, and of what falls out of it. */
const BANK: Readonly<Record<Bar['sky'], string>> = { 0: '', 1: '#a3b1c0', 2: '#74869a', 3: '#33404f' };
const FALL = { rain: '#4c8fc4', storm: '#4f6e8e' };
const RAIN = 2;
const STORM = 3;

/** A cartoon cloud bank from `a` to `b`. */
function bank(a: number, b: number, y: number, h: number, color: string): string {
  const count = Math.max(2, Math.round((b - a) / Math.max(7, h * 1.5)));
  const w = (b - a) / count;
  const puff = (i: number): string => {
    const deep = i % 2 ? 0.5 : 0.42;
    const side = i % 2 ? 0.62 : 0.5;
    return `q${f(-w * 0.08)} ${f(h * side)} ${f(-w / 2)} ${f(h * deep)}q${f(-w * 0.46)} ${f(h * 0.02)} ${f(-w / 2)} ${f(-h * deep)}`;
  };
  const puffs = Array.from({ length: count }, (_, i) => puff(i)).join('');
  return `<path d="M${f(a)} ${f(y)}H${f(b)}V${f(y + h * 0.45)}${puffs}Z" fill="${color}"/>`;
}
const bolt = (x: number, y: number, size: number): string =>
  `<path transform="translate(${f(x)} ${f(y)}) scale(${size})" d="${shapes.BOLT}" fill="#ffd54a" stroke="${light.ink}" stroke-width="${f(1.2 / Math.max(size, 0.6))}" stroke-linejoin="round" paint-order="stroke"/>`;
function streaks(a: number, b: number, top: number, bottom: number, color: string, { gap, thick }: Look): string {
  const lean = Math.min(0.22, 11 / Math.max(1, bottom - top));
  let d = '';
  let i = 0;
  for (let x = a + gap * 0.4; x < b; x += gap, i++)
    for (let y = top + ((i * 7) % 5); y < bottom - 3; y += 11)
      d += `M${f(x - (y - top) * lean)} ${f(y)}l-1.300 ${f(Math.min(5.5, bottom - y))}`;
  return `<path d="${d}" stroke="${color}" stroke-width="${thick}" stroke-linecap="round"/>`;
}
function bolts(a: number, b: number, top: number, { most, apart, drop, size }: Look['bolts']): string {
  const first = a + Math.min(12, (b - a) / 2);
  const places = Array.from({ length: most }, (_, i) => first + i * apart).filter(x => x < b - 1);
  return places.map(x => bolt(x, top + drop, size)).join('');
}

/** `x0` is the left edge and `w` the width of an hour. Drawn only where there is some. */
export function weather(bars: Bars, x0: number, w: number, top: number, bottom: number, isSmall: boolean): string {
  const look = isSmall ? SMALL : LARGE;
  return runsOf(bars, bar => bar.sky)
    .filter(({ first }) => first.sky > 0)
    .map(({ from, to, first: { sky } }) => {
      const a = x0 + from * w;
      const b = x0 + (to + 1) * w;
      const fall = sky === STORM ? FALL.storm : FALL.rain;
      return (
        (sky >= RAIN ? streaks(a, b, top + look.bank - 1, bottom - 3, fall, look) : '') +
        bank(a, b, top, look.bank, BANK[sky]) +
        (sky === STORM ? bolts(a, b, top, look.bolts) : '')
      );
    })
    .join('');
}
