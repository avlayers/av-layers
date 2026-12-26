/** The verdict of a check, and of several checks together. */
import { verdictOf } from '@av/sky';
import { KMH, minBy } from '@av/sky/math';
import type { Limits } from '../limits.ts';
import { REASONS, type Reason } from './reasons.ts';

export type Verdict = 'ok' | 'care' | 'no' | 'unknown';
export type Known = Exclude<Verdict, 'unknown'>;
export const isWarning = (verdict: Verdict | undefined): verdict is 'care' | 'no' =>
  verdict === 'care' || verdict === 'no';
export const isFlyable = (verdict: Verdict): boolean => verdict === 'ok' || verdict === 'care';
/** Best first. */
export const RANK: Readonly<Record<Verdict, number>> = { ok: 0, care: 1, no: 2, unknown: 3 };
export const worse = (a: Known, b: Known): Known => (RANK[a] > RANK[b] ? a : b);

export interface Judgement {
  readonly verdict: Verdict;
  readonly reason: Reason | null;
  /** What decides, if it is known: the height of a cloud, m above the sea, or a wind, m/s. */
  readonly value?: number;
  /** A part of the check was not possible. */
  readonly soft?: boolean;
}
export const FINE: Judgement = { verdict: 'ok', reason: null };
export const care = (reason: Reason): Judgement => ({ verdict: 'care', reason });
export const no = (reason: Reason): Judgement => ({ verdict: 'no', reason });
type Blocking = 'missing' | 'unlisted';
/** The forecast is missing, so there is no verdict. */
export const unknown = (reason: Blocking): Judgement => ({ verdict: 'unknown', reason });
/** This check was not possible. The others still give a verdict. */
export const unchecked = (reason: Exclude<Reason, Blocking>): Judgement => ({ verdict: 'unknown', reason });

export interface Settled extends Judgement {
  /** A check was not possible, or the forecast is a rough one. Drawn with a dashed outline. Never with a `no`. */
  readonly soft: boolean;
  /** The forecast is loading. */
  readonly waiting?: true;
}
/** A single check, or the verdict of a part of a flight. */
type Part = Judgement & Partial<Settled>;
const BLOCKING: ReadonlySet<Reason | null> = new Set([null, 'missing', 'unlisted'] satisfies (Blocking | null)[]);
const isMissing = ({ verdict, reason }: Part): boolean => verdict === 'unknown' && BLOCKING.has(reason);
const isOpen = ({ verdict, soft = false }: Part): boolean => soft || verdict === 'unknown';
const ORDER = new Map(Object.keys(REASONS).map((reason, i) => [reason, i]));
/** The part that decides: a no, then a missing forecast, then a care, then an open check. Equal ones are ordered as in REASONS. */
export function decisive<P extends Part>(parts: readonly P[]): P | null {
  const first = (counts: (part: P) => boolean): P | null =>
    minBy(parts.filter(counts), ({ reason }) => (reason && ORDER.get(reason)) ?? ORDER.size);
  const has = (verdict: Verdict) => (part: P) => part.verdict === verdict;
  return first(has('no')) ?? first(isMissing) ?? first(has('care')) ?? first(isOpen);
}
/** The verdict of several parts. */
export function settle(parts: readonly Part[], isRough = false): Settled {
  const one = decisive(parts);
  const reason = one?.reason ?? (isRough ? 'rough' : null);
  if (one?.verdict === 'no') return { verdict: 'no', reason, soft: false };
  const isDecided = one !== null && (one.verdict === 'care' || isMissing(one));
  return {
    verdict: isDecided ? one.verdict : 'ok',
    reason,
    soft: isRough || parts.some(isOpen),
    ...(one?.waiting && { waiting: true })
  };
}

/** The verdict of a single check that was not possible. */
export const unsure = (reason: Parameters<typeof unchecked>[0]): Settled => settle([unchecked(reason)]);

/** Steps in which speeds and climb rates are shown, m/s, unless the units of the pilot give others. */
const STEPS = { wind: 1 / KMH, climb: 0.1 };
type Shown = keyof typeof STEPS;
const inSteps = (value: number, { steps }: Limits, what: Shown): number => Math.round(value / (steps ?? STEPS)[what]);
/** Comparisons of two values as they are rounded on the screen: 25.4 km/h is shown as 25, so it is not over 25. */
export const isOver = (value: number, limit: number, limits: Limits, what: Shown = 'wind'): boolean =>
  inSteps(value, limits, what) > inSteps(limit, limits, what);
export const isFrom = (value: number, least: number, limits: Limits, what: Shown = 'wind'): boolean =>
  inSteps(value, limits, what) >= inSteps(least, limits, what);
/** Multiple of the limit from which a wind is a no. */
const FAR_OVER = 1.35;
/** The speed from which a wind is over its limit, both rounded as on the screen, and the one from which it is a no. Any speed over the limit that is over `max` is one. */
export function overAndFar(limit: number, { steps }: Limits, max = Infinity): readonly [over: number, far: number] {
  const step = (steps ?? STEPS).wind;
  const over = (Math.round(limit / step) + 0.5) * step;
  return [over, Math.max(over, Math.min(limit * FAR_OVER, max))];
}
/** A speed relative to its limit: from 1 it is over the limit, from 2 it is a no. */
export function strain(speed: number, limit: number, limits: Limits, max?: number): number {
  const [over, far] = overAndFar(limit, limits, max);
  if (speed < over) return speed / over;
  return far === over ? 2 : 1 + (speed - over) / (far - over);
}
export const compare = (speed: number, limit: number, limits: Limits, max?: number): Known =>
  verdictOf(strain(speed, limit, limits, max));
