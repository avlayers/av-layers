/** The verdict of a check, and of several checks together. */
import { verdictOf, type Rough } from '@av/air';
import { KMH, minBy } from '@av/air/math';
import { WIND_ROUNDING_EPSILON } from '@av/contracts/units';
import type { Limits } from '../limits.ts';
import { REASONS, type Reason } from './reasons.ts';

export type Verdict = 'ok' | 'care' | 'no' | 'unknown';
export type Known = Exclude<Verdict, 'unknown'>;
export const isWarning = (verdict: Verdict | undefined): verdict is 'care' | 'no' =>
  verdict === 'care' || verdict === 'no';
/** Best first. */
export const RANK: Readonly<Record<Verdict, number>> = { ok: 0, care: 1, no: 2, unknown: 3 };
export const worse = (a: Known, b: Known): Known => (RANK[a] > RANK[b] ? a : b);

export interface Judgement {
  readonly verdict: Verdict;
  readonly reason: Reason | null;
  /** What decides, if it is known: the height of a cloud, m above the sea, a visibility, m, or a wind, m/s. */
  readonly value?: number;
  /** A part of the check was not possible. */
  readonly soft?: boolean;
}
export const FINE: Judgement = { verdict: 'ok', reason: null };
export const care = (reason: Reason): Judgement => ({ verdict: 'care', reason });
export const no = (reason: Reason): Judgement => ({ verdict: 'no', reason });
/** The forecast is missing, so there is no verdict. */
export const MISSING: Judgement = { verdict: 'unknown', reason: 'missing' };
/** The goal lies past the terrain that is loaded, so there is no verdict. */
export const BEYOND: Judgement = { verdict: 'unknown', reason: 'beyond' };
/** This check was not possible. The others still give a verdict. */
export const unchecked = (reason: Exclude<Reason, 'missing' | 'offline' | 'beyond'>): Judgement => ({
  verdict: 'unknown',
  reason
});

export interface Settled extends Judgement {
  /** A check was not possible, or the forecast is a rough one. Drawn with a dashed outline. Never with a `no`. */
  readonly soft: boolean;
  /** The forecast is loading. */
  readonly waiting?: true;
}
/** A single check, or the verdict of a part of a flight. */
type Part = Judgement & Partial<Settled>;
const isMissing = ({ verdict, reason }: Part): boolean =>
  verdict === 'unknown' && (reason === null || reason === 'missing' || reason === 'offline' || reason === 'beyond');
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
export function settle(parts: readonly Part[], rough: Rough | null = null): Settled {
  const one = decisive(parts);
  const reason = one?.reason ?? rough;
  if (one?.verdict === 'no') return { verdict: 'no', reason, soft: false };
  const isDecided = one !== null && (one.verdict === 'care' || isMissing(one));
  return {
    verdict: isDecided ? one.verdict : 'ok',
    reason,
    soft: rough !== null || parts.some(isOpen),
    ...(one?.waiting && { waiting: true })
  };
}

/** The verdict of a single check that was not possible. */
export const openCall = (reason: Parameters<typeof unchecked>[0]): Settled => settle([unchecked(reason)]);

/** The step in which speeds are shown, m/s, unless the units of the pilot give another one. */
const STEP = 1 / KMH;
const inSteps = (speed: number, { step = STEP }: Limits): number => Math.round(speed / step);
/** Comparisons of two values as they are rounded on the screen: 25.4 km/h is shown as 25, so it is not over 25. */
export const isOver = (speed: number, limit: number, limits: Limits): boolean =>
  inSteps(speed, limits) > inSteps(limit, limits);
export const isFrom = (speed: number, least: number, limits: Limits): boolean =>
  inSteps(speed, limits) >= inSteps(least, limits);
/** The least speed that is shown as `speed`, m/s. */
export const shownFrom = (speed: number, { step = STEP }: Limits): number => (Math.round(speed / step) - 0.5) * step;
/** Multiple of the limit from which a wind is a no. */
export const FAR_OVER = 1.35;
/** Steps from a displayed speed to the least one displayed above it. That of a gust, which is rounded up, is just past the tolerance of the rounding. */
const TO_NEXT = { wind: 0.5, gust: 1.001 * WIND_ROUNDING_EPSILON } as const;
type Rounded = keyof typeof TO_NEXT;
/** The speed from which a wind is over its limit, both rounded as on the screen, and the one from which it is a no. Any speed over the limit that is over `max` is one. */
export function overAndFar(
  limit: number,
  { step = STEP }: Limits,
  max = Infinity,
  rounded: Rounded = 'wind'
): readonly [over: number, far: number] {
  const above = (speed: number): number => (Math.round(speed / step) + TO_NEXT[rounded]) * step;
  return [above(limit), above(Math.max(limit, Math.min(limit * FAR_OVER, max)))];
}
/** A speed relative to its limit: from 1 it is over the limit, from 2 it is a no. */
export function strain(speed: number, limit: number, limits: Limits, max?: number, rounded?: Rounded): number {
  return strainIn(speed, overAndFar(limit, limits, max, rounded));
}
/** The same for two bounds. */
export function strainIn(speed: number, [over, far]: readonly [over: number, far: number]): number {
  if (speed < over) return speed / over;
  return far === over ? 2 : 1 + (speed - over) / (far - over);
}
export const compare = (speed: number, limit: number, limits: Limits, max?: number, rounded?: Rounded): Known =>
  verdictOf(strain(speed, limit, limits, max, rounded));
