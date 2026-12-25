/** What a check says, and how two checks compare. */
import { RULES } from '@av/sky';
import type { Limits } from '../limits.ts';
import type { Reason } from './reasons.ts';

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
/** Nobody knows. */
export const unknown = (reason: Reason): Judgement => ({ verdict: 'unknown', reason });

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
