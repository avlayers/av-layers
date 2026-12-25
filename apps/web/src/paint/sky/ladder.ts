/** Beside the line of time: the wind by height on one side, the wing at the top of the lift on the other. */
import type { Blow } from '@av/pilot';
import { liftInk, RULES } from '@av/sky';
import { f } from '@av/sky/math';
import { isDark } from '../../core/state.ts';
import { heightText, U } from '../../core/world.ts';
import { windBetween, type Moment } from '../moment.ts';
import { INK, SKY_LOW, text } from '../text.ts';
import { windChip } from '../windchip.ts';
import { wing } from '../wing.ts';
import { windHeights, type Paper } from './paper.ts';

interface Line {
  readonly x: number;
  /** The side of the wind: 1 right, −1 left. */
  readonly side: 1 | -1;
  readonly t: number;
  readonly now: Moment;
}
/** Closer to the top and to the bottom of the paper a chip would be cut, px. */
const MARGIN = { top: 10, bottom: 11 };
function winds(paper: Paper, { x, side, t, now }: Line): string {
  const { spot, scale, h, y } = paper;
  const chip = (z: number, wind: Blow | null, gust: number | null = null): string => {
    const at = y(z);
    return wind && at >= MARGIN.top && at <= h - MARGIN.bottom ? windChip(x, at, side, wind, gust) : '';
  };
  const chips = windHeights(paper).map(z => ({ z, art: chip(z, windBetween(spot, z, t)) }));
  if (!scale.flat) chips.push({ z: spot.alt, art: chip(spot.alt, now.wind, now.gust) });
  return chips
    .sort((a, b) => a.z - b.z)
    .map(({ art }) => art)
    .join('');
}
/** The base of the cloud gets a number of its own where it is this far below the top, px. */
const OWN_BASE = 31;
function lift({ spot, scale, y }: Paper, { x, side, now }: Line): string {
  const { climb, top, base, storm } = now;
  if (climb < RULES.climbMin || storm >= 2) return '';
  const at = y(top);
  const style = { align: side > 0 ? 'end' : 'start', halo: SKY_LOW } as const;
  const strong = { size: 15.5, weight: 800, color: liftInk(climb, isDark()) };
  const quiet = { weight: 740, color: INK };
  const hasBase = base !== null && y(top) - y(base) > OWN_BASE && base < scale.hi - 60;
  return (
    `<g transform="translate(${f(x)} ${f(at - 5)})">${wing(1.25)}</g>` +
    text(x - side * 17, at - 1, heightText(top, spot), { ...style, ...strong }) +
    text(x - side * 17, at + 14, U().climb(climb), { ...style, ...quiet }) +
    (hasBase ? text(x - side * 10, y(base) + 13, heightText(base, spot), { ...style, ...quiet, size: 13 }) : '')
  );
}
export const ladder = (paper: Paper, line: Line): string => winds(paper, line) + lift(paper, line);
