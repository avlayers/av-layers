/** The time bars in words: for screen readers, a long press and the mouse at rest. */
import {
  barHour,
  barsOf,
  barText,
  dayBars,
  dayLabel,
  dayOf,
  dayVerdictText,
  format,
  hourIndex,
  NO_BAR,
  S,
  trendOf,
  whyMissing,
  type Bar
} from '@av/state';
import { LAYERS } from '../map/layers.ts';

/** `Thursday 13`; on a tab `Thu 13, Thursday`, so the name starts with the words on it. */
function nameOf(day: number, isTab = false): string {
  const { short, long, number } = dayLabel(day);
  return isTab ? `${short} ${number}, ${long}` : `${long} ${number}`;
}
const TREND = { [-1]: '. Worse than in the last run', 0: '', 1: '. Better than in the last run' } as const;
/** A day with its verdict and its trend. */
export function dayWords(day: number, turn = trendOf(day), isTab = false): string {
  const reading = dayBars(day);
  return `${nameOf(day, isTab)}: ${whyMissing(reading)?.name ?? dayVerdictText(barsOf(reading))}${TREND[turn]}`;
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
