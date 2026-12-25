/** One hour of anything a pilot can plan, as a bar: a launch, a glide, a route, an airspace, or all launches in view. */
import type { Reading } from '@av/feed';
import { closedDeck, inWords, longest, REASONS, type Facts, type Settled, type Verdict } from '@av/pilot';
import { isStormy, read, rises, type Hour } from '@av/sky';
import { clamp, mix } from '@av/sky/math';
import type { IconName } from '@av/tokens/icons';
import { FIRST_HOUR, HOURS } from './time.ts';

export interface Bar {
  readonly verdict: Verdict;
  readonly soft: boolean;
  /** 0 no, 0.3 only a glide down, 1 lift 1,900 m over launch. */
  readonly height: number;
  /** What hangs over the hour: 0 clear, 1 cloud, 2 rain, 3 storm. */
  readonly sky: 0 | 1 | 2 | 3;
  /** Sign and name of what stops the hour. */
  readonly sign: IconName | null;
  readonly name: string;
  /** On its way: an empty place, where an hour nobody knows gets dots. */
  readonly soon?: true;
}
export type Bars = readonly Bar[];

export const NO_BAR: Bar = { verdict: 'unknown', soft: false, height: 0, sky: 0, sign: null, name: 'No data' };
export const NO_BARS: Bars = HOURS.map(() => NO_BAR);
export const SOON_BAR: Bar = { ...NO_BAR, name: 'Loading', soon: true };
export const SOON_BARS: Bars = HOURS.map(() => SOON_BAR);

/** Height of an hour with nothing but a glide down, and the lift over launch that makes a full one, m. */
export const GLIDE_DOWN = 0.3;
const FULL_LIFT = 1900;
/** Height of an hour whose lift goes this far up over the ground one starts from, m. */
export const tallFor = (room: number): number => mix(GLIDE_DOWN, 1, clamp(room / FULL_LIFT) ** 0.68);
/** The other way round: how much lift a height stands for, 0 only a glide down, 1 a full hour. Below 0 for hours in which only some launches work. */
export const liftIn = (height: number): number => (height - GLIDE_DOWN) / (1 - GLIDE_DOWN);
/** `alt` is the height of the launch. */
export function heightOf(verdict: Verdict, known: Pick<Facts, 'climb' | 'top'> | null, alt: number): number {
  if (verdict === 'no' || verdict === 'unknown') return 0;
  const { climb = null, top = null } = known ?? {};
  return top === null || !rises(climb) ? GLIDE_DOWN : tallFor(top - alt);
}
/** Rain that shows, mm/h. */
const WET = 0.3;
/** Rain or a storm, out of whatever knows about them. */
export function wetOf(air: Pick<Facts, 'storm' | 'rain'> | null): 0 | 2 | 3 {
  if (isStormy(air?.storm)) return 3;
  return (air?.rain ?? 0) > WET ? 2 : 0;
}
export const skyOf = (known: Pick<Facts, 'storm' | 'rain' | 'deck'> | null): Bar['sky'] =>
  wetOf(known) || (known?.deck ? 1 : 0);
/** The same for an hour of air. */
export const skyIn = (hour: Hour | null): Bar['sky'] => skyOf(hour && { ...hour, deck: closedDeck(read(hour)) });
/** The bar of one judged hour. `height` counts where it can be flown. */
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
/** Hours that are on their way are empty places; hours nobody has are dots. */
export function barsOf(reading: Reading<Bars>): Bars {
  if (reading.state === 'ready') return reading.value;
  return reading.state === 'loading' ? SOON_BARS : NO_BARS;
}

/** One hour in words. */
export const sayBar = ({ verdict, name, soon }: Bar): string => (soon ? name : inWords(verdict, name));
type Span = readonly [from: number, to: number];
const fromTo = ([from, to]: Span): string => (from === to ? `at ${from}` : `${from} to ${to}`);
const longestOf = (bars: Bars, verdict: 'ok' | 'care'): Span | null =>
  longest(
    bars.map((bar, i) => [HOURS[i]!, bar] as const),
    verdict
  );
/** The best hours of a day, and the bar they begin with. */
export function bestOf(bars: Bars): { readonly from: number; readonly to: number; readonly bar: Bar } | null {
  const span = longestOf(bars, 'ok') ?? longestOf(bars, 'care');
  return span && { from: span[0], to: span[1], bar: bars[span[0] - FIRST_HOUR]! };
}
/** A day in words: "in limits 10 to 13", or "in limits 10 to 13, unsure" where something about those hours is open. */
export function sayDay(bars: Bars): string {
  if (bars.some(({ soon }) => soon)) return 'loading';
  const best = bestOf(bars);
  if (best) {
    const { from, to, bar } = best;
    const isOpen = bars.slice(from - FIRST_HOUR, to - FIRST_HOUR + 1).some(({ soft }) => soft);
    return `${bar.verdict === 'ok' ? 'in limits' : 'care'} ${fromTo([from, to])}${isOpen ? ', unsure' : ''}`;
  }
  if (bars.every(({ verdict }) => verdict === 'no')) return 'no all day';
  return bars.some(({ verdict }) => verdict === 'no') ? 'no, as far as known' : 'not known';
}
