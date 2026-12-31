/** Mountain wave from the side: rising and sinking air, rotors, and lens clouds. */
import type { AirColumn } from '@av/feed';
import { pointName } from '@av/pilot';
import { shapes } from '@av/sky';
import { clamp, f, minBy, mix } from '@av/air/math';
import { blur, circle, drawing, group, hatching, path, placed, rect, words } from '@av/sky/svg';
import { format } from '../../core/format.ts';
import { verdictAloft } from '../../core/limits.ts';
import { EDGE, GUTTER } from '../../paint/sheet.ts';
import { windChip } from '../../paint/windchip.ts';
import { lensesIn, rotorsIn, windNear, type Wave } from './cut.ts';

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
/** Rows of tiles. */
const ROWS = 44;
/** Lower than this below the lowest level the air is not known, m. */
const UNDER = 200;
/** Vertical wind at a height, interpolated between the levels. */
function riseAt({ z, rise }: AirColumn, height: number): number | null {
  const above = z.findIndex(level => level >= height);
  if (above < 0 || (above === 0 && z[0]! > height + UNDER)) return null;
  const i = Math.max(1, above);
  const [low, high] = [rise[i - 1] ?? null, rise[i] ?? null];
  if (low === null || high === null) return null;
  return mix(low, high, clamp((height - z[i - 1]!) / (z[i]! - z[i - 1]! || 1)));
}
/** Vertical wind of the darkest colour, m/s, and the number of steps up to it. Air slower than half a step has no colour. */
const FULL = { rising: 2.2, sinking: 3 } as const;
const STEPS = 10;
type Way = keyof typeof FULL;
function toneOf(rise: number): readonly [way: Way, step: number] {
  const way = rise > 0 ? 'rising' : 'sinking';
  return [way, Math.round(clamp(Math.abs(rise) / FULL[way]) * STEPS)];
}
/** A missing value can hide a wave, so one is enough. */
const isUnknown = ({ rise }: AirColumn): boolean => !rise.length || rise.includes(null);
const isCalm = (columns: readonly AirColumn[]): boolean =>
  columns.every(column => !isUnknown(column) && column.rise.every(one => toneOf(one ?? 0)[1] === 0));
/** Tiles of a cut, a path for each step of rising and of sinking air, blurred into one picture, and hatching where the air is unknown. */
function airArt({ wave: { columns }, wide, x }: Paper): string {
  const tall = (H - 4) / ROWS;
  const middle = (i: number): number => (x(columns[i - 1]!.metres) + x(columns[i]!.metres)) / 2;
  const tiles = { rising: Array<string>(STEPS + 1).fill(''), sinking: Array<string>(STEPS + 1).fill('') };
  let gaps = '';
  columns.forEach((column, i) => {
    const left = i ? middle(i) : GUTTER;
    const right = i < columns.length - 1 ? middle(i + 1) : GUTTER + wide;
    if (isUnknown(column)) gaps += `M${f(left)} 0H${f(right)}V${H}H${f(left)}z`;
    for (let row = 0; row < ROWS; row++) {
      const rise = riseAt(column, HIGH - ((row + 0.5) * (HIGH - LOW)) / ROWS) ?? 0;
      const [way, step] = toneOf(rise);
      const across = f(right - left + 0.6);
      tiles[way][step] += `M${f(left - 0.3)} ${f(row * tall)}h${across}v${f(tall + 0.6)}h-${across}z`;
    }
  });
  const air = (['rising', 'sinking'] as const).flatMap(way =>
    tiles[way].map((d, step) => (d && step ? path('wave-air', d, { way, strength: step / STEPS }) : ''))
  );
  const box = { x: GUTTER, width: wide, height: H };
  return (
    rect('chart-sky', box) +
    blur('wave-blur', wide / columns.length, 3) +
    group('', rect('', box) + air.join(''), { filter: 'wave-blur' }) +
    (gaps && hatching('wave-gap', 7) + path('', gaps, { fill: 'wave-gap' }))
  );
}
const lensArt = ({ wave, x, y }: Paper): string =>
  lensesIn(wave.columns)
    .map(({ metres, z }) => shapes.lens(x(metres), y(z), 50))
    .join('');
const groundArt = ({ wave: { columns }, x, y }: Paper): string => {
  const line = columns.map(({ metres, ground }) => `L${f(x(metres))} ${f(y(ground ?? LOW))}`);
  return path('ground', `M${GUTTER} ${H}${line.join('')}V${H}Z`);
};
const rotorArt = ({ wave, x, y }: Paper): string =>
  rotorsIn(wave.columns)
    .map(({ metres, z }) => {
      const curl = path('rotor', 'M-2 7.5a7.5 7.5 0 1 1 6-3M7.5 -1.5L4.5 5l-6-2');
      const sign = placed({ x: x(metres), y: y(z) }, circle('rotor-plate', 0, 0, 13) + curl);
      return group('', sign, { hold: 'Rotor: severe turbulence' });
    })
    .join('');
/** Lines at round heights, at least this far apart, m. */
const APART = 1500;
function heightArt({ wide, y }: Paper): string {
  const ticks = format().ticks(LOW, HIGH, APART);
  const number = (z: number): string =>
    words('label', GUTTER - 6, y(z) + 5, format().axis(z), { size: 'xs', anchor: 'end' });
  return path('grid-line', ticks.map(z => `M${GUTTER} ${f(y(z))}h${wide}`).join('')) + ticks.map(number).join('');
}
const calmText = ({ wave: { columns }, wide, y }: Paper): string =>
  isCalm(columns) ? words('label', GUTTER + wide / 2, y(4500), 'No wave', { anchor: 'middle' }) : '';
/** The name of a model on its plate. */
const NAME = { size: 'xs' } as const;
/** Heights with a wind, m. */
const WINDS = [3000, 4000, 5000, 6000];
/** North is up in their arrows, as on the page of the sky: only one of them blows exactly along the cut. */
function windArt({ wave: { at, other }, wide, y }: Paper): string {
  /* the winds of one model do not explain the wave of another one */
  if (other !== null) return shapes.plate(GUTTER + wide - 6 - shapes.plateWidth(other, NAME), 20, other, NAME);
  /* far above any launch */
  return WINDS.map(z => {
    const wind = windNear(at, z);
    return wind ? windChip(GUTTER, y(z), 1, wind, verdictAloft(wind.speed)) : '';
  }).join('');
}
/** The selected place in the middle of the cut, the directions of its ends, and its length. */
function placeArt({ wave: { from, columns }, wide, x, y }: Paper): string {
  const length = columns.at(-1)!.metres;
  const { ground } = minBy(columns, ({ metres }) => Math.abs(metres - length / 2))!;
  const foot = (at: number, text: string, anchor?: 'middle' | 'end'): string =>
    words('number', at, H - 6, text, { size: 'sm', on: 'ground', anchor });
  return (
    shapes.launchDot(x(length / 2), y(ground ?? LOW)) +
    foot(GUTTER + 6, pointName(from)) +
    foot(GUTTER + wide / 2, format().distance(length), 'middle') +
    foot(GUTTER + wide - 6, pointName(from + 180), 'end')
  );
}

export function wavePicture(wave: Wave, w: number): string {
  const wide = w - GUTTER - EDGE;
  const length = wave.columns.at(-1)!.metres;
  const paper: Paper = {
    wave,
    wide,
    x: metres => GUTTER + (metres / length) * wide,
    y: z => H - ((z - LOW) / (HIGH - LOW)) * (H - 4)
  };
  const parts = [airArt, lensArt, groundArt, rotorArt, heightArt, windArt, placeArt, calmText].map(paint =>
    paint(paper)
  );
  const label = `Mountain wave along the wind from ${pointName(wave.from)}`;
  return drawing('', { width: w, height: H, label }, parts.join(''));
}
