/**
 * The call: may this pilot launch here in this hour? One function answers for the map, the launch, the lists, the week and every share.
 * A failed check beats everything good, and something unknown never reads as fine.
 */
import { isClosed, type AirZone } from '../airspace.ts';
import type { Facts, Spot } from '../facts.ts';
import type { Limits } from '../limits.ts';
import { cloudCheck } from './cloud.ts';
import { care, FINE, isOver, no, unknown, type Judgement, type Verdict } from './judge.ts';
import { REASONS, type Reason } from './reasons.ts';
import { rainCheck, stormCheck } from './weather.ts';
import { aloftCheck, gustCheck, landingCheck, leeCheck, shearCheck, windCheck } from './wind.ts';

export { isFlyable, RANK, warns, type Verdict } from './judge.ts';
export { REASONS, type Reason } from './reasons.ts';
export { landingVerdict, MOST, windVerdict } from './wind.ts';

export interface Around {
  /** Wind on the landing field, m/s; undefined where no landing is known. */
  readonly landing?: number | null;
  /** Airspace that starts at the ground over a launch; undefined while nobody knows. */
  readonly shut?: Pick<AirZone, 'kind'> | null;
}

/** Closed, open, or nobody says. */
function siteCheck({ closed }: Spot): Judgement | null {
  if (closed === null) return unknown('unlisted');
  return closed ? no('closed') : null;
}
/** Airspace over a launch: closed, only with a permission, none, or nobody knows. */
function airCheck(shut: Around['shut']): Judgement | null {
  if (shut === undefined) return unknown('air-unchecked');
  if (shut === null) return null;
  return isClosed(shut) ? no('airspace') : care('airspace');
}
function climbCheck({ climb }: Facts, limits: Limits): Judgement {
  if (climb === null) return unknown('climb-unchecked');
  return isOver(climb, limits.climb, limits, 'climb') ? care('strong') : FINE;
}

/** A judgement, or null where the check does not count at this place. */
type Judge = (facts: Facts, spot: Spot, limits: Limits, around: Around) => Judgement | null;
/** Every check, in the order they are named when several of them fail. */
const CHECKS = {
  site: (_, spot) => siteCheck(spot),
  light: ({ dark }) => (dark ? no('dark') : null),
  storm: stormCheck,
  rain: rainCheck,
  air: (_facts, _spot, _limits, { shut }) => airCheck(shut),
  cloud: ({ air }, { alt }, { gap }) => cloudCheck(air, alt, gap),
  gust: (facts, _, limits) => gustCheck(facts, limits),
  wind: windCheck,
  aloft: aloftCheck,
  shear: (facts, { flat }) => (flat ? shearCheck(facts) : null),
  lee: (facts, spot) => (spot.flat ? null : leeCheck(facts, spot)),
  land: (_, { flat }, limits, { landing }) => (flat || landing === undefined ? null : landingCheck(landing, limits)),
  lift: (facts, _, limits) => climbCheck(facts, limits)
} as const satisfies Record<string, Judge>;
export type CheckId = keyof typeof CHECKS;
/** Without these there is no call at all. */
const NEEDED: ReadonlySet<CheckId> = new Set(['site', 'rain', 'cloud', 'wind']);

export interface Check extends Judgement {
  readonly id: CheckId;
  /** Cloud: the height that decides, m above the sea. */
  readonly z?: number | null;
}
export interface Call {
  readonly verdict: Verdict;
  /** Something could not be checked, or the forecast is only a rough one. Drawn with a dashed edge. */
  readonly soft: boolean;
  readonly reason: Reason | null;
  readonly checks: readonly Check[];
  /** The forecast is still on its way: nothing to say yet, which is not the same as not known. */
  readonly waiting?: true;
}

export function call(facts: Facts, spot: Spot, limits: Limits, around: Around = {}): Call {
  const checks = (Object.entries(CHECKS) as [CheckId, Judge][]).flatMap(([id, judge]): Check[] => {
    const judged = judge(facts, spot, limits, around);
    return judged ? [{ id, ...judged }] : [];
  });
  const { rough } = facts.hour;
  const failed = checks.find(({ verdict }) => verdict === 'no');
  if (failed) return { verdict: 'no', soft: rough, reason: failed.reason, checks };
  const lost = checks.find(({ id, verdict }) => verdict === 'unknown' && NEEDED.has(id));
  if (lost) return { verdict: 'unknown', soft: true, reason: lost.reason, checks };
  const warned = checks.find(({ verdict }) => verdict === 'care');
  const unsure = checks.find(({ verdict }) => verdict === 'unknown');
  return {
    verdict: warned ? 'care' : 'ok',
    soft: rough || unsure !== undefined,
    reason: (warned ?? unsure)?.reason ?? null,
    checks
  };
}
/** An hour without any forecast. */
export const NO_CALL: Call = { verdict: 'unknown', soft: true, reason: 'missing', checks: [] };
export const WAITING: Call = { verdict: 'unknown', soft: true, reason: null, checks: [], waiting: true };

export const VERDICTS: Readonly<Record<Verdict, string>> = {
  ok: 'In limits',
  care: 'Care',
  no: 'No',
  unknown: 'Unknown'
};
/** "Care, Gusty": a verdict in words, for screen readers and pictures that leave the phone. */
export const inWords = (verdict: Verdict, why = ''): string => `${VERDICTS[verdict]}${why ? `, ${why}` : ''}`;
export const sayCall = ({ verdict, reason, waiting }: Pick<Call, 'verdict' | 'reason' | 'waiting'>): string =>
  waiting ? 'Loading' : inWords(verdict, reason ? REASONS[reason].name : '');

/** The line under a verdict: what stands in the way, what nobody checked, or that all is fine. */
export function sayWhy({ reason, soft }: Pick<Call, 'reason' | 'soft'>): string {
  if (reason) return REASONS[reason].name;
  return soft ? 'Only a rough forecast' : 'All checks pass';
}

/** The longest run of hours with one verdict, first and last hour. The earlier of two equal ones. */
export function longest(
  hours: readonly (readonly [hour: number, call: Pick<Call, 'verdict'>])[],
  verdict: Verdict
): readonly [first: number, last: number] | null {
  let best: readonly [number, number] | null = null;
  let start: number | null = null;
  for (const [hour, { verdict: is }] of hours) {
    if (is !== verdict) {
      start = null;
      continue;
    }
    start ??= hour;
    if (!best || hour - start > best[1] - best[0]) best = [start, hour];
  }
  return best;
}
