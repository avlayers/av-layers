/** Mountain wave from the side: rising air purple, sinking air brown, a curl where it turns over, a lens where it clouds. */
import type { AirColumn } from '@av/feed';
import { pointName } from '@av/pilot';
import { clamp, f, mix } from '@av/sky/math';
import { light } from '@av/tokens';
import { U } from '../../core/world.ts';
import { EDGE, GUTTER, INK, PAPER, SOFT, text } from '../../paint/text.ts';
import { windChip } from '../../paint/windchip.ts';
import { lensesIn, rotorsIn, windAt, type Wave } from './cut.ts';

type Rgb = readonly [red: number, green: number, blue: number];
const UP: readonly Rgb[] = [
  [243, 248, 252],
  [228, 218, 243],
  [198, 176, 227],
  [162, 127, 208],
  [125, 84, 184],
  [87, 47, 147]
];
const DOWN: readonly Rgb[] = [
  [243, 248, 252],
  [240, 227, 220],
  [224, 196, 184],
  [199, 154, 138],
  [168, 112, 96]
];
/** Colours of each ramp for one m/s up or down. */
const UP_STEPS = 2.3;
const DOWN_STEPS = 1.35;
/** Weaker than this the air is still, m/s. */
const STILL = 0.12;
function tone(rise: number): string {
  const [ramp, steps] = rise > 0 ? [UP, UP_STEPS] : [DOWN, DOWN_STEPS];
  const place = clamp(Math.abs(rise) * steps, 0, ramp.length - 1.001);
  const i = Math.max(1, Math.floor(place));
  const [from, to] = [ramp[i]!, ramp[Math.min(i + 1, ramp.length - 1)]!];
  const color = from.map((value, n) => Math.round(mix(value, to[n]!, clamp(place - i))));
  return `rgba(${color.join()},${clamp(place * 0.95).toFixed(2)})`;
}

/** Height of the picture, px. */
const H = 236;
interface Paper {
  readonly wave: Wave;
  readonly wide: number;
  x(metres: number): number;
  y(z: number): number;
}
/** Heights drawn, m. */
const LOW = 500;
const HIGH = 6500;
/** Tiles from the bottom to the top. */
const ROWS = 44;
/** Further under the lowest level than this nobody knows the air, m. */
const UNDER = 200;
/** Air that rises at a height, between the levels of its column. */
function riseAt({ z, rise }: AirColumn, height: number): number | null {
  const above = z.findIndex(level => level >= height);
  if (above < 0 || (above === 0 && z[0]! > height + UNDER)) return null;
  const i = Math.max(1, above);
  const [low, high] = [rise[i - 1] ?? null, rise[i] ?? null];
  if (low === null || high === null) return null;
  return mix(low, high, clamp((height - z[i - 1]!) / (z[i]! - z[i - 1]! || 1)));
}
/** Small tiles, each as wide as its column, softened into one picture. */
function airArt({ wave: { columns }, wide, x }: Paper): string {
  const tall = (H - 4) / ROWS;
  const middle = (i: number): number => (x(columns[i - 1]!.metres) + x(columns[i]!.metres)) / 2;
  const tiles = columns.flatMap((column, i) => {
    const left = i ? middle(i) : GUTTER;
    const right = i < columns.length - 1 ? middle(i + 1) : GUTTER + wide;
    return Array.from({ length: ROWS }, (_, row) => {
      const rise = riseAt(column, HIGH - ((row + 0.5) * (HIGH - LOW)) / ROWS);
      if (rise === null || Math.abs(rise) <= STILL) return '';
      return `<rect x="${f(left - 0.3)}" y="${f(row * tall)}" width="${f(right - left + 0.6)}" height="${f(tall + 0.6)}" fill="${tone(rise)}"/>`;
    });
  });
  const box = `x="${GUTTER}" width="${wide}" height="${H}"`;
  return (
    `<defs><filter id="wave-soft" x="0" y="0" width="1" height="1"><feGaussianBlur stdDeviation="${f(wide / columns.length)} 3"/></filter></defs>` +
    `<rect ${box} fill="var(--wm-sky-low)"/><g filter="url(#wave-soft)"><rect ${box} fill="none"/>${tiles.join('')}</g>`
  );
}
const lensArt = ({ wave, x, y }: Paper): string =>
  lensesIn(wave.columns)
    .map(
      ({ metres, z }) =>
        `<path d="M${f(x(metres) - 25)} ${f(y(z))}c10-9 38-9 50 0-12 5-38 5-50 0z" fill="#fff" stroke="#64748a" stroke-width="1.300"/>`
    )
    .join('');
function groundArt({ wave, x, y }: Paper): string {
  const line = wave.columns.map(({ metres, ground }) => `L${f(x(metres))} ${f(y(ground ?? LOW))}`);
  return `<path d="M${GUTTER} ${H}${line.join('')}V${H}Z" fill="var(--wm-ground)" stroke="#2f4a40" stroke-width="1.300" stroke-opacity=".55"/>`;
}
const rotorArt = ({ wave, x, y }: Paper): string =>
  rotorsIn(wave.columns)
    .map(
      ({ metres, z }) =>
        `<g transform="translate(${f(x(metres))} ${f(y(z))})" data-hold="Rotor: air that turns over"><circle r="13" fill="${PAPER}" fill-opacity=".85"/><path d="M-2 7.500a7.500 7.500 0 1 1 6-3M7.500 -1.500L4.500 5l-6-2" fill="none" stroke="${light.no}" stroke-width="2.800" stroke-linecap="round" stroke-linejoin="round"/></g>`
    )
    .join('');
/** Every second round height has a line and its number. */
const heightArt = ({ wide, y }: Paper): string =>
  U()
    .ticks(LOW, HIGH)
    .filter((_, i) => i % 2)
    .map(z => {
      const number = text(GUTTER - 6, y(z) + 5, U().axis(z), { align: 'end', color: SOFT });
      return `<path d="M${GUTTER} ${f(y(z))}h${wide}" stroke="${INK}" stroke-opacity=".14"/>${number}`;
    })
    .join('');
/** Heights with their wind, m. */
const WINDS = [3000, 4000, 5000, 6000];
/** The cut runs along the wind, so on paper it always blows to the right. */
const windArt = ({ wave: { at }, y }: Paper): string =>
  WINDS.map(z => {
    const wind = windAt(at, z);
    return wind ? windChip(GUTTER, y(z), 1, { speed: wind.speed, from: 270 }) : '';
  }).join('');

export function wavePicture(wave: Wave, w: number): string {
  const wide = w - GUTTER - EDGE;
  const length = wave.columns.at(-1)!.metres;
  const paper: Paper = {
    wave,
    wide,
    x: metres => GUTTER + (metres / length) * wide,
    y: z => H - ((z - LOW) / (HIGH - LOW)) * (H - 4)
  };
  const parts = [airArt, lensArt, groundArt, rotorArt, heightArt, windArt].map(paint => paint(paper));
  return `<svg viewBox="0 0 ${w} ${H}" width="${w}" height="${H}" role="img" aria-label="Mountain wave along the wind from ${pointName(wave.from)}">${parts.join('')}</svg>`;
}
