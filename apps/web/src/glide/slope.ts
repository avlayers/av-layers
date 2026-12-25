/** What the goal asks for against what the wing makes. Flag: the glide you need. Wing: the glide you get in this wind. Flag left of the wing: you arrive. */
import type { Glide } from '@av/pilot';
import { clamp, f } from '@av/sky/math';
import { light } from '@av/tokens';
import { S } from '../core/state.ts';
import { INK, SOFT, text } from '../paint/text.ts';
import { wing } from '../paint/wing.ts';
import { lineTone } from './model.ts';

const HIGH = 50;
const LINE = HIGH / 2;
const RIM = 20;
/** The scale ends between these two, a little beyond the greatest glide on it. */
const SCALE = { least: 12, most: 24, beyond: 1.15 };
/** Closer to the right edge than this numbers stand on the left, px. */
const NUMBER = 74;
const ratio = (value: number): string => (value > 99 || !Number.isFinite(value) ? '–' : value.toFixed(1));

export function glideSlope(line: Glide, w: number): string {
  const { need, have } = line;
  const greatest = Math.max(S.wing.ratio, Number.isFinite(need) ? need : SCALE.most, have);
  const scale = clamp(Math.ceil(greatest * SCALE.beyond), SCALE.least, SCALE.most);
  const x = (value: number): number => RIM + clamp(value / scale) * (w - 2 * RIM);
  const flag = x(need);
  const glider = x(have);
  const isEnough = line.ok && have >= need;
  const ticks = Array.from({ length: Math.floor(scale / 2) + 1 }, (_, i) => {
    const strength = i % 2 ? 0.35 : 0.7;
    return `<path d="M${f(x(i * 2))} ${LINE - 4}v8" stroke="${SOFT}" stroke-width="1.400" stroke-opacity="${strength}"/>`;
  });
  /* the wing above the line, the flag below it, so they never cover each other */
  const number = { size: 17, weight: 800 };
  const wingNumber = glider > w - NUMBER ? { dx: -15, align: 'end' as const } : { dx: 15, align: 'start' as const };
  const flagNumber = flag > w - NUMBER ? { dx: -7, align: 'end' as const } : { dx: 15, align: 'start' as const };
  const between = `M${f(Math.min(flag, glider))} ${LINE}H${f(Math.max(flag, glider))}`;
  return (
    `<svg viewBox="0 0 ${w} ${HIGH}" width="${w}" height="${HIGH}" role="img" data-hold="Flag: the glide you need. Wing: the glide you get in this wind" aria-label="You need ${ratio(need)} to 1, you get ${ratio(have)} to 1">` +
    `<path d="M${RIM} ${LINE}H${w - RIM}" stroke="var(--wm-line)" stroke-width="5" stroke-linecap="round"/>` +
    `<path d="${between}" stroke="${light[lineTone(line)]}" stroke-width="8" stroke-linecap="round"${isEnough ? '' : ' stroke-dasharray="1 10"'}/>${ticks.join('')}` +
    `<g transform="translate(${f(glider)} ${LINE - 9})">${wing(1.05)}</g>` +
    text(glider + wingNumber.dx, LINE - 8, ratio(have), { ...number, align: wingNumber.align, color: INK }) +
    `<path d="M${f(flag)} ${LINE + 1}v19M${f(flag)} ${LINE + 6}l10 3.500 -10 4z" stroke="${INK}" stroke-width="2" fill="${INK}" stroke-linejoin="round" stroke-linecap="round"/>` +
    text(flag + flagNumber.dx, LINE + 21, ratio(need), {
      ...number,
      align: flagNumber.align,
      color: isEnough ? INK : 'var(--wm-no-text)'
    }) +
    `</svg>`
  );
}
