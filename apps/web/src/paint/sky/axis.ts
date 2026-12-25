/** The scale of heights: numbers in the gutter, lines across the sky, and a dotted line at launch. */
import { signed } from '@av/pilot';
import { f } from '@av/sky/math';
import { group, path, rect, words } from '@av/sky/svg';
import { format } from '../../core/format.ts';
import { S } from '../../core/state.ts';
import { GUTTER } from '../sheet.ts';
import type { Paper } from './paper.ts';

interface Tick {
  readonly z: number;
  readonly text: string;
}
const FLAT_TICKS = [100, 300, 500, 1000, 2000] as const;
/** Thousands of metres above launch. */
const ABOVE_LAUNCH = [-1, 1, 2, 3] as const;
const plain = (number: string): string => number.replace(',', '');
function ticksOf({ spot, scale: { lo, hi, flat } }: Paper): readonly Tick[] {
  if (flat) return FLAT_TICKS.map(up => ({ z: spot.alt + up, text: plain(signed(up, format().up)) }));
  if (!S.above)
    return format()
      .ticks(lo + 60, hi)
      .map(z => ({ z, text: format().axis(z) }));
  return ABOVE_LAUNCH.map(thousands => {
    const up = thousands * 1000;
    return { z: spot.alt + up, text: signed(up, format().axis) };
  });
}
/** Lines start at `from`, px. `shown` is the opacity of the numbers, which fade between the day and the week. */
export function axis(paper: Paper, from: number, shown: number): string {
  const { spot, scale, w, y } = paper;
  const launch = y(spot.alt);
  /* the number of the launch is just above its line */
  const isFree = (at: number): boolean => scale.flat || at - launch > 14 || launch - at > 25;
  const ticks = ticksOf(paper)
    .filter(({ z }) => z > scale.lo + 60 && z < scale.hi - 40)
    .map(({ z, text }) => ({ at: y(z), text }));
  const lines = ticks.map(({ at }) => `M${from} ${f(at)}H${w}`).join('');
  const numbers = ticks
    .filter(({ at }) => isFree(at))
    .map(({ at, text }) => words('axis-number', GUTTER - 4, at + 4.5, text, { size: 'xs', anchor: 'end' }));
  return path('grid-line', lines) + group('shown', numbers.join(''), { shown });
}
export function launchLine({ spot, scale, w, y }: Paper, from: number, hasNumber: boolean): string {
  if (scale.flat) return '';
  const at = y(spot.alt);
  const text = S.above ? '0' : plain(format().height(spot.alt));
  const number = hasNumber ? words('number', GUTTER - 9, at - 8, text, { size: 'xs', anchor: 'end' }) : '';
  return path('launch-line', `M${from} ${f(at)}H${w}`) + number;
}
/** A tap on the scale switches between heights above launch and above the sea. */
export function axisButton({ h, scale }: Paper, width: number): string {
  const area = { width, height: h };
  if (scale.flat) return rect('touch', area, { hold: 'Heights above the field' });
  return rect('touch tap', area, { act: 'above', hold: S.above ? 'Heights above launch' : 'Heights above the sea' });
}
