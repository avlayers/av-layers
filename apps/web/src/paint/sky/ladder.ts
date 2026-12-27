/** The wind by height as a column of chips, and beside the time line also the top of the lift. */
import { isLifting, windVerdict } from '@av/pilot';
import { verdictOf, type Wind } from '@av/sky';
import { placed, widthOf, words } from '@av/sky/svg';
import { liftStep } from '@av/tokens';
import { format, heightText } from '../../core/format.ts';
import { limitsNow } from '../../core/limits.ts';
import { windBetween, type Moment } from '../moment.ts';
import { strainAt } from '../place.ts';
import { windChip } from '../windchip.ts';
import { wing } from '../wing.ts';
import { windHeights, type Paper } from './paper.ts';

interface Line {
  readonly x: number;
  /** The side of the wind: 1 right, -1 left. */
  readonly side: 1 | -1;
  readonly t: number;
  readonly now: Moment;
}
/** Least distance of a chip from the upper and the lower edge, px. */
interface Margin {
  readonly top: number;
  readonly bottom: number;
}
/** With rows above and below the weather. */
const ROWS: Margin = { top: 38, bottom: 24 };
/** Least distance of a chip from the one of the launch, px. */
const FROM_LAUNCH = 23;
export function winds(paper: Paper, { x, side, t, now }: Line, margin: Margin): string {
  const { spot, scale, h, y } = paper;
  const strain = strainAt(spot);
  const chip = (z: number, wind: Wind | null, gust?: number | null): string => {
    const at = y(z);
    if (!wind || at < margin.top || at > h - margin.bottom) return '';
    const judged = gust === undefined ? verdictOf(strain(z, wind.speed)) : windVerdict(limitsNow(), wind.speed, gust);
    return windChip(x, at, side, wind, judged, gust);
  };
  const isFree = (z: number): boolean => scale.flat || Math.abs(y(z) - y(spot.alt)) > FROM_LAUNCH;
  const chips = windHeights(paper)
    .filter(isFree)
    .map(z => ({ z, art: chip(z, windBetween(spot, z, t)) }));
  if (!scale.flat) chips.push({ z: spot.alt, art: chip(spot.alt, now.wind, now.gust) });
  return chips
    .sort((a, b) => a.z - b.z)
    .map(({ art }) => art)
    .join('');
}
/** Distance of the numbers of the lift from the time line, px. */
const BESIDE = 17;
/** The room of these numbers above and below the top of the lift, and that of a barb around its place, px. */
const ABOVE = 14;
const BELOW = 18;
const BARB = 10;
/** Whether a barb at a place would be in the numbers of the lift. */
export function isInLift(
  { spot, y }: Paper,
  { x, side, now }: Omit<Line, 't'>,
  at: readonly [number, number]
): boolean {
  if (!isLifting(now)) return false;
  const away = (x - at[0]) * side;
  const down = at[1] - y(now.top);
  const wide = BESIDE + widthOf(heightText(now.top, spot), 'base');
  return away > 0 && away < wide + BARB && down > -ABOVE - BARB && down < BELOW + BARB;
}
/** The cloud base has a number if it is this far below the top of the lift, px. */
const OWN_BASE = 31;
function lift({ spot, scale, y }: Paper, { x, side, now }: Line): string {
  if (!isLifting(now)) return '';
  const { climb, top, base } = now;
  const at = y(top);
  const anchor = side > 0 ? ({ anchor: 'end' } as const) : {};
  const hasBase = base !== null && y(top) - y(base) > OWN_BASE && base < scale.hi - 60;
  return (
    placed({ x, y: at - 5 }, wing(1.25)) +
    words('number', x - side * BESIDE, at - 1, heightText(top, spot), {
      ...anchor,
      size: 'base',
      lift: liftStep(climb)
    }) +
    words('number', x - side * BESIDE, at + 14, format().climb(climb), { ...anchor, size: 'sm' }) +
    (hasBase ? words('number', x - side * 10, y(base) + 13, heightText(base, spot), { ...anchor, size: 'sm' }) : '')
  );
}
export const ladder = (paper: Paper, line: Line): string => winds(paper, line, ROWS) + lift(paper, line);
