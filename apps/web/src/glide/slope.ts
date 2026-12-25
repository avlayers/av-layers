/** The glide ratio that is needed (flag) and the one the wing has in this wind (wing), on one scale. */
import type { Glide } from '@av/pilot';
import { shapes } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { drawing, path, placed, words } from '@av/sky/svg';
import { glideWing, S } from '../core/state.ts';
import { wing } from '../paint/wing.ts';
import { lineTone } from './model.ts';

const HIGH = 50;
const LINE = HIGH / 2;
const RIM = 20;
/** The scale ends between these two ratios, a little above the greatest one on it. */
const SCALE = { min: 12, max: 24, beyond: 1.15 };
/** Closer to the right edge than this, px, a number is on the left. */
const NUMBER = 74;
const ratio = (value: number): string => (value > 99 || !Number.isFinite(value) ? '–' : value.toFixed(1));
/** The number of a sign, on its right, or `left` px before it near the right edge. */
function numberAt(x: number, w: number, y: number, value: number, left: number, short = false): string {
  const isLeft = x > w - NUMBER;
  const look = { size: 'lg', verdict: short ? 'no' : null, anchor: isLeft ? 'end' : undefined } as const;
  return words('value', x + (isLeft ? -left : 15), y, ratio(value), look);
}
export function glideSlope(line: Glide, w: number): string {
  const { neededRatio, wingRatio } = line;
  const greatest = Math.max(glideWing(S).ratio, Number.isFinite(neededRatio) ? neededRatio : SCALE.max, wingRatio);
  const scale = clamp(Math.ceil(greatest * SCALE.beyond), SCALE.min, SCALE.max);
  const x = (value: number): number => RIM + clamp(value / scale) * (w - 2 * RIM);
  const flag = x(neededRatio);
  const glider = x(wingRatio);
  const isEnough = line.ok && wingRatio >= neededRatio;
  const ticks = [0, 1].map(odd => {
    const marks = Array.from({ length: Math.floor((scale / 2 - odd) / 2) + 1 }, (_, i) => (2 * i + odd) * 2);
    return path('tick', marks.map(value => `M${f(x(value))} ${LINE - 4}v8`).join(''), { minor: odd === 1 });
  });
  const between = `M${f(Math.min(flag, glider))} ${LINE}H${f(Math.max(flag, glider))}`;
  const art =
    path('ratio-scale', `M${RIM} ${LINE}H${w - RIM}`) +
    path('ratio-margin', between, { verdict: lineTone(line), short: !isEnough }) +
    ticks.join('') +
    /* the wing is above the line and the flag below it, so they never overlap */
    placed({ x: glider, y: LINE - 9 }, wing(1.05)) +
    numberAt(glider, w, LINE - 8, wingRatio, 15) +
    shapes.flag(flag, LINE + 20) +
    numberAt(flag, w, LINE + 21, neededRatio, 7, !isEnough);
  const sheet = {
    width: w,
    height: HIGH,
    label: `Glide ratio needed ${ratio(neededRatio)}, available ${ratio(wingRatio)}`
  };
  return drawing('ratio', sheet, art, { hold: 'Flag: the glide you need. Wing: the glide you get in this wind' });
}
