/** An hour as a bar: its verdict, its lift and its weather. For launches, glides, routes, airspace and all launches in view. */
import type { Reading } from '@av/feed';
import { closedDeck, longest, REASONS, verdictText, type Facts, type Settled, type Verdict } from '@av/pilot';
import { isStormy, isWet, read, rises, type Hour } from '@av/sky';
import { clamp, mix } from '@av/sky/math';
import type { IconName } from '@av/tokens/icons';
import { dayHours, firstHour } from './time.ts';

export interface Bar {
  readonly verdict: Verdict;
  readonly soft: boolean;
  /** 0 not flyable, 0.3 without lift, 1 lift up to 1,900 m above launch. */
  readonly height: number;
  /** 0 clear, 1 cloud, 2 rain, 3 storm. */
  readonly sky: 0 | 1 | 2 | 3;
  /** Icon and name of the reason. */
  readonly sign: IconName | null;
  readonly name: string;
  /** Loading. Shown empty; an hour without data is dotted. */
  readonly soon?: true;
}
export type Bars = readonly Bar[];

export const NO_BAR: Bar = { verdict: 'unknown', soft: false, height: 0, sky: 0, sign: null, name: 'No data' };
export const SOON_BAR: Bar = { ...NO_BAR, name: 'Loading', soon: true };
/** A day of equal bars. It stays the same object, so drawings can compare it. */
function dayOfBars(bar: Bar): () => Bars {
  let bars: Bars = [];
  return () => {
    if (bars.length !== dayHours().length) bars = dayHours().map(() => bar);
    return bars;
  };
}
export const noBars = dayOfBars(NO_BAR);
export const soonBars = dayOfBars(SOON_BAR);

/** Height of a bar without lift, and the lift above launch of a full bar, m. */
export const GLIDE_DOWN = 0.3;
const FULL_LIFT = 1900;
/** Height of a bar for lift that ends `room` above the start, m. */
export const tallFor = (room: number): number => mix(GLIDE_DOWN, 1, clamp(room / FULL_LIFT) ** 0.68);
/** The share of a full bar that is lift. Below 0 for hours in which only some launches are flyable. */
export const liftIn = (height: number): number => (height - GLIDE_DOWN) / (1 - GLIDE_DOWN);
/** `alt` is the height of the launch. */
export function heightOf(verdict: Verdict, known: Pick<Facts, 'climb' | 'top'> | null, alt: number): number {
  if (verdict === 'no' || verdict === 'unknown') return 0;
  const { climb = null, top = null } = known ?? {};
  return top === null || !rises(climb) ? GLIDE_DOWN : tallFor(top - alt);
}
export function wetOf(air: Pick<Facts, 'storm' | 'rain'> | null): 0 | 2 | 3 {
  if (isStormy(air?.storm)) return 3;
  return isWet(air?.rain) ? 2 : 0;
}
export const skyOf = (known: Pick<Facts, 'storm' | 'rain' | 'deck'> | null): Bar['sky'] =>
  wetOf(known) || (known?.deck ? 1 : 0);
export const skyIn = (hour: Hour | null): Bar['sky'] => skyOf(hour && { ...hour, deck: closedDeck(read(hour)) });
/** `height` counts if the hour is flyable. */
export function barFrom({ verdict, soft, reason, waiting }: Settled, height: number, sky: Bar['sky']): Bar {
  if (waiting) return SOON_BAR;
  const name = reason ? REASONS[reason].name : '';
  if (verdict === 'unknown') return { ...NO_BAR, name: name || NO_BAR.name };
  const sign = reason && verdict !== 'ok' ? REASONS[reason].icon : null;
  return { verdict, soft, height: verdict === 'no' ? 0 : height, sky, sign, name };
}
/** The bar of a launch at height `alt`. */
export const barOf = (call: Settled, known: Facts | null, alt: number): Bar =>
  barFrom(call, heightOf(call.verdict, known, alt), skyOf(known));
export function barsOf(reading: Reading<Bars>): Bars {
  if (reading.state === 'ready') return reading.value;
  return reading.state === 'loading' ? soonBars() : noBars();
}

export const barText = ({ verdict, name, soon }: Bar): string => (soon ? name : verdictText(verdict, name));
type Span = readonly [from: number, to: number];
const fromTo = ([from, to]: Span): string => (from === to ? `at ${from}` : `${from} to ${to}`);
const longestOf = (bars: Bars, verdict: 'ok' | 'care'): Span | null =>
  longest(
    bars.map((bar, i) => [dayHours()[i]!, bar] as const),
    verdict
  );
interface Best extends Pick<Bar, 'verdict' | 'soft'> {
  readonly from: number;
  readonly to: number;
}
/** The longest flyable span of a day. It is unsure if one of its hours is. */
export function bestOf(bars: Bars): Best | null {
  const span = longestOf(bars, 'ok') ?? longestOf(bars, 'care');
  if (!span) return null;
  const [from, to] = span;
  const hours = bars.slice(from - firstHour(), to - firstHour() + 1);
  return { from, to, verdict: hours[0]!.verdict, soft: hours.some(({ soft }) => soft) };
}
/** A day in words: `in limits 10 to 13`, with `, unsure` if a check was not possible. */
export function dayVerdictText(bars: Bars): string {
  if (bars.some(({ soon }) => soon)) return 'loading';
  const best = bestOf(bars);
  if (best) {
    const { from, to, verdict, soft } = best;
    return `${verdict === 'ok' ? 'in limits' : 'care'} ${fromTo([from, to])}${soft ? ', unsure' : ''}`;
  }
  if (bars.every(({ verdict }) => verdict === 'no')) return 'no all day';
  return bars.some(({ verdict }) => verdict === 'no') ? 'no, as far as known' : 'not known';
}
export const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
