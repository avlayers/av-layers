/** What a check says, how two of them compare, and what many of them say together. */
import { RULES } from '@av/sky';
import { leastBy } from '@av/sky/math';
import type { Limits } from '../limits.ts';
import { REASONS, type Reason } from './reasons.ts';

export type Verdict = 'ok' | 'care' | 'no' | 'unknown';
export type Known = Exclude<Verdict, 'unknown'>;
/** A check that stands in the way, a little or entirely. */
export const warns = (verdict: Verdict | undefined): verdict is 'care' | 'no' => verdict === 'care' || verdict === 'no';
/** An hour somebody can fly. */
export const isFlyable = (verdict: Verdict): boolean => verdict === 'ok' || verdict === 'care';
/** Best first. */
export const RANK: Readonly<Record<Verdict, number>> = { ok: 0, care: 1, no: 2, unknown: 3 };
export const worse = (a: Known, b: Known): Known => (RANK[a] > RANK[b] ? a : b);

export interface Judgement {
  readonly verdict: Verdict;
  readonly reason: Reason | null;
}
export const FINE: Judgement = { verdict: 'ok', reason: null };
export const care = (reason: Reason): Judgement => ({ verdict: 'care', reason });
export const no = (reason: Reason): Judgement => ({ verdict: 'no', reason });
type Blocking = 'missing' | 'unlisted';
/** Nobody knows it, and without it there is nothing to say. */
export const unknown = (reason: Blocking): Judgement => ({ verdict: 'unknown', reason });
/** Nobody could check it. The rest still counts, on a dashed edge. */
export const unchecked = (reason: Exclude<Reason, Blocking>): Judgement => ({ verdict: 'unknown', reason });

export interface Settled extends Judgement {
  /** Something could not be checked, or the forecast is only a rough one. Drawn with a dashed edge. */
  readonly soft: boolean;
  /** The forecast is still on its way: nothing to say yet, which is not the same as not known. */
  readonly waiting?: true;
}
/** One check, or what a whole part of a flight came to. */
type Part = Judgement & Partial<Settled>;
const BLOCKING: ReadonlySet<Reason | null> = new Set([null, 'missing', 'unlisted'] satisfies (Blocking | null)[]);
const isLost = ({ verdict, reason }: Part): boolean => verdict === 'unknown' && BLOCKING.has(reason);
const isOpen = ({ verdict, soft = false }: Part): boolean => soft || verdict === 'unknown';
const ORDER = new Map(Object.keys(REASONS).map((reason, i) => [reason, i]));
/** The part that decides: what forbids it, else what nobody knows, else what asks for care, else what was left open. The most telling of several. */
export function deciding<P extends Part>(parts: readonly P[]): P | null {
  const tellingOf = (counts: (part: P) => boolean): P | null =>
    leastBy(parts.filter(counts), ({ reason }) => (reason && ORDER.get(reason)) ?? ORDER.size);
  const isA = (verdict: Verdict) => (part: P) => part.verdict === verdict;
  return tellingOf(isA('no')) ?? tellingOf(isLost) ?? tellingOf(isA('care')) ?? tellingOf(isOpen);
}
/** One answer out of many. A failed check stands however little is known about the others. */
export function settle(parts: readonly Part[], isRough = false): Settled {
  const one = deciding(parts);
  const reason = one?.reason ?? (isRough ? 'rough' : null);
  if (one?.verdict === 'no') return { verdict: 'no', reason, soft: isRough || one.soft === true };
  const isDecided = one !== null && (one.verdict === 'care' || isLost(one));
  const isWaiting = isDecided && one.waiting;
  return {
    verdict: isDecided ? one.verdict : 'ok',
    reason,
    soft: isRough || parts.some(isOpen),
    ...(isWaiting ? { waiting: true } : {})
  };
}

/** Speeds and climbs are shown in steps this fine, m/s, unless the units of the pilot say otherwise. */
const STEPS = { wind: 1 / 3.6, climb: 0.1 };
/** Whether a number is over a limit as the pilot reads both: 25.4 km/h stands on the screen as 25. */
export const isOver = (value: number, limit: number, { steps }: Limits, what: keyof typeof STEPS): boolean => {
  const step = (steps ?? STEPS)[what];
  return Math.round(value / step) > Math.round(limit / step);
};
/** Care up to `RULES.farOver` times the limit, or less far where `most` ends it. */
export function against(speed: number, limit: number, limits: Limits, most = Infinity): Known {
  if (!isOver(speed, limit, limits, 'wind')) return 'ok';
  return speed <= limit * RULES.farOver && speed < most ? 'care' : 'no';
}
