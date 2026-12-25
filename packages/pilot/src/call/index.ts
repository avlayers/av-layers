/** The call: whether a pilot can launch at a place in an hour. Map, pages, lists and shared pictures all use it. */
import type { AirZone } from '../airspace.ts';
import type { Facts, Spot } from '../facts.ts';
import type { Limits } from '../limits.ts';
import { zoneCheck } from './air.ts';
import { cloudCheck } from './cloud.ts';
import { no, settle, unknown, type Judgement, type Settled, type Verdict } from './judge.ts';
import { REASONS } from './reasons.ts';
import { climbCheck, rainCheck, stormCheck } from './weather.ts';
import { aloftCheck, gustCheck, landingCheck, leeCheck, shearCheck, windCheck } from './wind.ts';

export { airCall, airOver } from './air.ts';
export { isFlyable, RANK, settle, isWarning, type Settled, type Verdict } from './judge.ts';
export { REASONS, type Reason } from './reasons.ts';
export { rainCall } from './weather.ts';
export { landingVerdict, HARD_LIMITS, strainOver, windVerdict } from './wind.ts';

export interface Around {
  /** Wind at the landing, m/s; undefined without a known landing. */
  readonly landing?: number | null;
  /** Airspace that starts at the ground at the launch; undefined if it is not known. */
  readonly airspace?: Pick<AirZone, 'kind'> | null;
}

function siteCheck({ closed }: Spot): Judgement | null {
  if (closed === null) return unknown('unlisted');
  return closed ? no('closed') : null;
}

/** Null if the check does not apply at the place. */
type Judge = (facts: Facts, spot: Spot, limits: Limits, around: Around) => Judgement | null;
const CHECKS = {
  site: (_, spot) => siteCheck(spot),
  light: ({ dark }) => (dark ? no('dark') : null),
  storm: stormCheck,
  rain: rainCheck,
  air: (_facts, _spot, _limits, { airspace }) => zoneCheck(airspace),
  cloud: ({ air }, { alt }, { gap }) => cloudCheck(air, alt, gap),
  gust: (facts, _, limits) => gustCheck(facts, limits),
  wind: windCheck,
  aloft: aloftCheck,
  shear: (facts, { flat }) => (flat ? shearCheck(facts) : null),
  lee: (facts, spot) => (spot.flat ? null : leeCheck(facts, spot)),
  land: (_, { flat }, limits, { landing }) => (flat || landing === undefined ? null : landingCheck(landing, limits)),
  lift: ({ climb }, _, limits) => climbCheck(climb, limits)
} as const satisfies Record<string, Judge>;
export type CheckId = keyof typeof CHECKS;

export interface Check extends Judgement {
  readonly id: CheckId;
  /** Of the cloud check: the height that decides, m above the sea. */
  readonly z?: number | null;
}
export interface Call extends Settled {
  readonly checks: readonly Check[];
}

export function call(facts: Facts, spot: Spot, limits: Limits, around: Around = {}): Call {
  const checks = (Object.entries(CHECKS) as [CheckId, Judge][]).flatMap(([id, judge]): Check[] => {
    const judged = judge(facts, spot, limits, around);
    return judged ? [{ id, ...judged }] : [];
  });
  return { ...settle(checks, facts.hour.rough), checks };
}
/** For several checks in one row: the worst one, and an open check before a passed one. */
const WORST: readonly Verdict[] = ['no', 'care', 'unknown', 'ok'];
export function checkOf({ checks }: Call, ids: readonly CheckId[]): Verdict | undefined {
  const own = checks.filter(({ id }) => ids.includes(id));
  return WORST.find(verdict => own.some(check => check.verdict === verdict));
}

/** Without a forecast, and while it is loading. */
export const NO_CALL: Call = { verdict: 'unknown', soft: true, reason: 'missing', checks: [] };
export const WAITING: Call = { verdict: 'unknown', soft: true, reason: null, checks: [], waiting: true };

export const VERDICTS: Readonly<Record<Verdict, string>> = {
  ok: 'In limits',
  care: 'Care',
  no: 'No',
  unknown: 'Unknown'
};
/** A verdict in words, for screen readers and shared pictures: `Care, Gusts over limit`. */
export const verdictText = (verdict: Verdict, why = ''): string => `${VERDICTS[verdict]}${why ? `, ${why}` : ''}`;
export const callText = ({ verdict, reason, waiting }: Omit<Settled, 'soft'>): string =>
  waiting ? 'Loading' : verdictText(verdict, reason ? REASONS[reason].name : '');

/** The reason of a verdict. */
export const reasonText = ({ reason }: Pick<Settled, 'reason'>): string =>
  reason ? REASONS[reason].name : 'No warnings';

/** The longest run of hours with one verdict; the earlier of two equal ones. */
export function longest(
  hours: readonly (readonly [hour: number, call: Pick<Settled, 'verdict'>])[],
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
