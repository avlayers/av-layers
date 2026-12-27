/**
 * An hour as a bar: the lift at a place and its weather, and a verdict, which is that of the launch, or of the open glide, route or airspace.
 */
import type { Reading } from '@av/feed';
import {
  isGrounded,
  longest,
  nameOf,
  REASONS,
  spansOf,
  VERDICTS,
  verdictText,
  type Facts,
  type Settled,
  type Span,
  type Verdict
} from '@av/pilot';
import { isStormy, isWet, NO_DATA, rises } from '@av/sky';
import { clamp, minBy, mix } from '@av/sky/math';
import type { IconName } from '@av/tokens/icons';
import { dayHours, firstHour } from './time.ts';

/** What an hour offers to a pilot at a place, whatever the launch is like. */
interface Offer {
  /** Mean climb rate, m/s; null without lift. */
  readonly climb: number | null;
  /** 0 nobody can fly, 0.3 without lift, 1 lift up to 1,900 m above the place. */
  readonly height: number;
  /** 0 clear, 1 cloud, 2 rain, 3 storm. */
  readonly sky: 0 | 1 | 2 | 3;
  /** Several days ahead. */
  readonly isRough: boolean;
}
export interface Bar extends Offer {
  readonly verdict: Verdict;
  readonly soft: boolean;
  /** Icon and name of the reason. */
  readonly sign: IconName | null;
  readonly name: string;
  /** Loading. Shown without a verdict, but with its hill if that is known; an hour without data is dotted. */
  readonly soon?: true;
}
export type Bars = readonly Bar[];

const NOTHING: Offer = { climb: null, height: 0, sky: 0, isRough: false };
export const NO_BAR: Bar = { ...NOTHING, verdict: 'unknown', soft: false, sign: null, name: NO_DATA };
const SOON_BAR: Bar = { ...NO_BAR, name: 'Loading', soon: true };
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
/** The hills of a day, without its verdicts. */
export const hillsOf = (bars: Bars): Bars =>
  bars.map(({ climb, height, sky, isRough }) => ({ ...SOON_BAR, climb, height, sky, isRough }));

/** Height of a bar without lift, and the lift above the place of a full bar, m. */
export const GLIDE_DOWN = 0.3;
const FULL_LIFT = 1900;
/** Height of a bar for lift that ends `room` above the place, m. */
const tallFor = (room: number): number => mix(GLIDE_DOWN, 1, clamp(room / FULL_LIFT) ** 0.68);
/** The share of a full bar that is lift. Below 0 for hours in which only some launches have lift. */
export const liftIn = (height: number): number => (height - GLIDE_DOWN) / (1 - GLIDE_DOWN);

export function wetOf(air: Pick<Facts, 'storm' | 'rain'> | null): 0 | 2 | 3 {
  if (isStormy(air?.storm)) return 3;
  return isWet(air?.rain) ? 2 : 0;
}
export const skyOf = (known: Pick<Facts, 'storm' | 'rain' | 'deck'> | null): Offer['sky'] =>
  wetOf(known) || (known?.deck ? 1 : 0);
type Lift = Pick<Facts, 'climb' | 'top'>;
/** `lift` is the one along a flight, in place of the lift over the place. */
export function offerOf(known: Facts, alt: number, lift: Lift = known): Offer {
  const { climb, top } = lift;
  const isRising = rises(climb) && top !== null;
  const open = isRising ? tallFor(top - alt) : GLIDE_DOWN;
  return {
    climb: isRising ? climb : null,
    height: isGrounded(known) ? 0 : open,
    sky: skyOf(known),
    isRough: known.hour.rough === 'outlook'
  };
}
/** `offer` is null without a forecast. */
export function barFrom({ verdict, soft, reason, waiting }: Settled, offer: Offer | null): Bar {
  if (waiting) return { ...SOON_BAR, ...offer };
  const name = nameOf(reason);
  if (!offer) return { ...NO_BAR, name: name || NO_BAR.name };
  const isKnown = verdict !== 'unknown';
  const sign = isKnown && reason && verdict !== 'ok' ? REASONS[reason].icon : null;
  return { ...offer, verdict, soft: soft && isKnown, sign, name: name || (isKnown ? '' : NO_DATA) };
}
/** The bar of a launch at height `alt`. */
export const barOf = (call: Settled, known: Facts | null, alt: number): Bar =>
  barFrom(call, known && offerOf(known, alt));
export function barsOf(reading: Reading<Bars>): Bars {
  if (reading.state === 'ready') return reading.value;
  return reading.state === 'loading' ? soonBars() : noBars();
}

export const barText = ({ verdict, name, soon }: Bar): string => (soon ? name : verdictText(verdict, name));
const fromTo = ([from, to]: Span): string => (from === to ? String(from) : `${from}–${to}`);
const callsOf = (bars: Bars) => bars.map((bar, i) => [dayHours()[i]!, bar] as const);
/** The verdict of the flyable hours of a day: the better one that it has. */
const flyableOf = (bars: Bars): 'ok' | 'care' | null =>
  (['ok', 'care'] as const).find(verdict => bars.some(bar => bar.verdict === verdict)) ?? null;
interface Best extends Pick<Bar, 'soft'> {
  readonly verdict: 'ok' | 'care';
  readonly from: number;
  readonly to: number;
}
/** The longest flyable span of a day. */
export function bestOf(bars: Bars): Best | null {
  const verdict = flyableOf(bars);
  const span = verdict && longest(callsOf(bars), verdict);
  if (!span) return null;
  const [from, to] = span;
  const soft = bars.slice(from - firstHour(), to - firstHour() + 1).some(bar => bar.soft);
  return { from, to, verdict, soft };
}
/** The hours for which a test is true: `10–13, 16`. */
const hoursText = (bars: Bars, test: (bar: Bar) => boolean): string =>
  spansOf(
    callsOf(bars).map(([hour, bar]) => [hour, { verdict: test(bar) ? 'ok' : 'no' }]),
    'ok'
  )
    .map(fromTo)
    .join(', ');
/** The hours of a day within the limits: `In limits 10–13, 15–19`. Undefined without any. */
export function goodHoursText(bars: Bars): string | undefined {
  const hours = hoursText(bars, ({ verdict }) => verdict === 'ok');
  return hours ? `${VERDICTS.ok} ${hours}` : undefined;
}
/**
 * A day in words, with all its flyable hours and what limits most of them: `Marginal 10–13, 16: Crosswind`, or with its hours if it is not
 * for all of them: `In limits 10–16. 16: No gust data`.
 */
export function dayVerdictText(bars: Bars): string {
  if (bars.some(({ soon }) => soon)) return SOON_BAR.name;
  const verdict = flyableOf(bars);
  if (verdict) {
    const names = bars.flatMap(bar => (bar.verdict === verdict && bar.name ? [bar.name] : []));
    const why = minBy(names, name => -names.filter(one => one === name).length);
    const all = hoursText(bars, bar => bar.verdict === verdict);
    const limited = hoursText(bars, bar => bar.verdict === verdict && bar.name === why);
    const reason = limited === all ? `: ${why}` : `. ${limited}: ${why}`;
    return `${VERDICTS[verdict]} ${all}${why ? reason : ''}`;
  }
  if (bars.every(bar => bar.verdict === 'no')) return `${VERDICTS.no} all day`;
  if (bars.some(bar => bar.verdict === 'no')) return `${VERDICTS.no}, some hours without data`;
  const [why, ...others] = new Set(bars.map(({ name }) => name));
  return (!others.length && why) || VERDICTS.unknown;
}
