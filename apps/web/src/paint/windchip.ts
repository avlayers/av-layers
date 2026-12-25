/** Wind at a height as a small chip: an arrow, the speed, and the gusts behind it. Amber and red as in the call. */
import { windVerdict, type Blow } from '@av/pilot';
import { shapes } from '@av/sky';
import { f } from '@av/sky/math';
import { light } from '@av/tokens';
import { S } from '../core/state.ts';
import { U } from '../core/world.ts';
import { INK, PAPER, SOFT, text } from './text.ts';

const LETTER = 8.4;
const SMALL_LETTER = 6.6;
const LOOKS = {
  ok: { fill: PAPER, ink: INK, soft: SOFT, opacity: 0.94 },
  care: { fill: light.care, ink: light.ink, soft: light.ink, opacity: 1 },
  no: { fill: light.no, ink: '#fff', soft: '#fff', opacity: 1 }
} as const;
/** `x` is the line it stands beside, on the right with side 1 and on the left with side −1. */
export function windChip(x: number, y: number, side: 1 | -1, wind: Blow, gust: number | null = null): string {
  const { fill, ink, soft, opacity } = LOOKS[windVerdict(S.limits, wind.speed, gust)];
  const format = U();
  const mean = format.wind(wind.speed);
  const more = gust === null ? '' : format.wind(gust);
  const wide = 25 + mean.length * LETTER + (more ? more.length * SMALL_LETTER + 5 : 0);
  const left = side > 0 ? x + 6 : x - 6 - wide;
  return (
    `<rect x="${f(left)}" y="${f(y - 10)}" width="${f(wide)}" height="20" rx="10" fill="${fill}" fill-opacity="${opacity}"/>` +
    shapes.arrow(left + 12, y, wind, ink, 0.72) +
    text(left + 22, y + 5, mean, { size: 14.5, weight: 780, color: ink }) +
    (more ? text(left + 25 + mean.length * LETTER, y + 4.8, more, { color: soft }) : '')
  );
}
