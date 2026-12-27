/** The time bars in words: for screen readers, a long press and the mouse at rest. */
import { barsOf, barText, dayVerdictText, NO_BAR, type Bar } from '../core/bar.ts';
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
/** An hour of a day with its verdict and its lift, or why it has none. */
export function hourWords(day: number, hour: number): string {
  const { clock, climbRate } = format();
  const reading = dayBars(day);
  const why = whyMissing(reading);
  const bar = barsOf(reading)[hourIndex(hour)] ?? NO_BAR;
  const lift = bar.climb === null ? '' : `. ${LAYERS.climb.name} ${climbRate(bar.climb)}`;
  return `${clock(barHour(hour))} ${why?.name ?? barText(bar)}${why ? '' : lift}`;
}
/** The open day and hour. */
export function openWords(bar: Bar): string {
  const day = dayOf(S.t);
  const why = whyMissing(dayBars(day));
  return `${nameOf(day)}, ${format().clock(S.t)}, ${why?.name ?? barText(bar)}`;
}
