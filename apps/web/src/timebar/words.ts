/** The time bars in words: for screen readers, a long press and the mouse at rest. */
import { barsOf, barText, dayVerdictText, NO_BAR, type Bar, type Bars } from '../core/bar.ts';
import { dayBars } from '../core/bars.ts';
import { dayLabel } from '../core/clock.ts';
import { format } from '../core/format.ts';
import { whyMissing } from '../core/lack.ts';
import { S } from '../core/state.ts';
import { barHour, dayOf, hourIndex } from '../core/time.ts';
import { trendOf } from '../core/trend.ts';
import { LAYERS } from '../map/layers.ts';

function nameOf(day: number): string {
  const { long, number } = dayLabel(day);
  return `${long} ${number}`;
}
const TREND = { [-1]: '. Worse than in the last run', 0: '', 1: '. Better than in the last run' } as const;
/** A day with its verdict and its trend. */
export function dayWords(day: number): string {
  const reading = dayBars(day);
  return `${nameOf(day)}: ${whyMissing(reading)?.name ?? dayVerdictText(barsOf(reading))}${TREND[trendOf(day)]}`;
}
/** An hour with its verdict and its lift. */
export function hourWords(t: number, bars: Bars): string {
  const { clock, climbRate } = format();
  const bar = bars[hourIndex(t)] ?? NO_BAR;
  const lift = bar.climb === null ? '' : `. ${LAYERS.climb.name} ${climbRate(bar.climb)}`;
  return `${clock(barHour(t))} ${barText(bar)}${lift}`;
}
/** The open day and hour. */
export const openWords = (bar: Bar): string => `${nameOf(dayOf(S.t))}, ${format().clock(S.t)}, ${barText(bar)}`;
