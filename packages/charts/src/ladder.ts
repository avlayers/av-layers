/** The wind by height as a column of chips, and beside the time line also the top of the lift. */
import { isInAir, verdictOf, type Wind } from '@av/air';
import { clamp } from '@av/air/math';
import { placed, widthOf, words } from '@av/sky/svg';
import { liftStep } from '@av/tokens';
import { hasLift, windBetween, type Moment } from './moment.ts';
import { windHeights, type Paper } from './paper.ts';
import { climbText, writtenWind } from './texts.ts';
import { heightText } from './view.ts';
import { windChip } from './windchip.ts';
import { wing } from './wing.ts';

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
/** `wingAt` is the height of a wing on the line, px, beside which a chip moves aside. */
export function winds(paper: Paper, { x, side, t, now }: Line, margin: Margin, wingAt = -Infinity): string {
  const { view, spot, h, y } = paper;
  const within = (at: number): boolean => at >= margin.top && at <= h - margin.bottom;
  const atLaunch = clamp(y(spot.alt), margin.top, h - margin.bottom);
  const chip = (at: number, wind: Wind | null, gust?: number | null): string => {
    if (!wind) return '';
    const verdict = gust === undefined ? verdictOf(view.strain(wind.speed)) : view.atLaunch(wind.speed, gust);
    const aside = Math.abs(at - wingAt) < WING.high ? WING.aside : 0;
    return windChip(view.format, x + side * aside, at, side, { ...writtenWind(view.format, wind, gust, now), verdict });
  };
  const isShown = (z: number): boolean => isInAir(now, z) && within(y(z)) && Math.abs(y(z) - atLaunch) > FROM_LAUNCH;
  const chips = windHeights(paper)
    .filter(isShown)
    .map(z => ({ z, art: chip(y(z), windBetween(view, z, t)) }));
  chips.push({ z: spot.alt, art: chip(atLaunch, now.wind, now.gust) });
  return chips
    .sort((a, b) => a.z - b.z)
    .map(({ art }) => art)
    .join('');
}
/** Half the height of a wing with the room of a chip, and its width beside the line, px. */
const WING = { high: 18, aside: 9 };
/** Distance of the numbers of the lift from the time line, px. */
const BESIDE = 17;
/** The room of these numbers above and below the top of the lift, and that of a barb around its place, px. */
const ABOVE = 14;
const BELOW = 18;
const BARB = 10;
/** Whether a barb at a place would be in the numbers of the lift. */
export function isInLift(
  { view, y }: Paper,
  { x, side, now }: Omit<Line, 't'>,
  at: readonly [number, number]
): boolean {
  if (!hasLift(now)) return false;
  const away = (x - at[0]) * side;
  const down = at[1] - y(now.top);
  const wide = BESIDE + widthOf(heightText(view, now.top, now), 'base');
  return away > 0 && away < wide + BARB && down > -ABOVE - BARB && down < BELOW + BARB;
}
/** The cloud base has a number if it is this far below the top of the lift, px. */
const OWN_BASE = 31;
function lift({ view, scale, y }: Paper, { x, side, now }: Line): string {
  if (!hasLift(now)) return '';
  const { climb, top, base } = now;
  const at = y(top);
  const anchor = side > 0 ? ({ anchor: 'end' } as const) : {};
  const hasBase = base !== null && y(top) - y(base) > OWN_BASE && base < scale.hi - 60;
  return (
    placed({ x, y: at - 5 }, wing(1.25)) +
    words('number', x - side * BESIDE, at - 1, heightText(view, top, now), { ...anchor, size: 'base' }) +
    words('number', x - side * BESIDE, at + 14, climbText(view.format, climb, now), {
      ...anchor,
      size: 'sm',
      lift: liftStep(climb)
    }) +
    (hasBase
      ? words('number', x - side * 10, y(base) + 13, heightText(view, base, now), { ...anchor, size: 'sm' })
      : '')
  );
}
export const ladder = (paper: Paper, line: Line): string =>
  winds(paper, line, ROWS, hasLift(line.now) ? paper.y(line.now.top) - 5 : undefined) + lift(paper, line);
