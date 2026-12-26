/** Round heights as lines across a side view of a glide or a route, with their numbers at the left edge. */
import { f } from '@av/sky/math';
import { path, words } from '@av/sky/svg';
import { format } from '../core/format.ts';

interface Paper {
  readonly w: number;
  /** Heights at the lower and the upper edge, m above the sea. */
  readonly lo: number;
  readonly hi: number;
  y(z: number): number;
}
/** Least distance between two lines, and from a line to the marks at the top and to the lower edge, px. */
const APART = 30;
const TOP = 36;
const FOOT = 14;
const HALF = 500;
export function heightLines({ w, lo, hi, y }: Paper): string {
  const { axis, ticks } = format();
  const isFine = y(lo) - y(lo + HALF) >= APART;
  const lines = ticks(lo, hi, isFine)
    .map(z => ({ at: y(z), text: axis(z) }))
    .filter(({ at }) => at > TOP && at < y(lo) - FOOT);
  return (
    path('grid-line', lines.map(({ at }) => `M0 ${f(at)}H${w}`).join('')) +
    lines.map(({ at, text }) => words('axis-number', 4, at - 3, text, { size: '2xs' })).join('')
  );
}
