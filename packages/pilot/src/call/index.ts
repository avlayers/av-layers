/** The call: whether a pilot can launch at a place in an hour, or fly over it. Map, pages, lists and shared pictures all use it. */
import { isSparseWind, NO_DATA, RULES, windAt } from '@av/air';
import { minBy } from '@av/air/math';
import type { AirAt, Facts, Spot } from '../facts.ts';
import type { Limits } from '../limits.ts';
import { airChecks, launchChecks, type Around, type Check, type CheckId, type InAir } from './checks.ts';
import { isWarning, settle, type Settled, type Verdict } from './judge.ts';
import { nameOf } from './reasons.ts';
import { isDirection } from './wind.ts';

export { isGrounded, type Around, type Check, type CheckId } from './checks.ts';
export { BEYOND, FAR_OVER, RANK, settle, isWarning, openCall, strainIn, type Settled, type Verdict } from './judge.ts';
export { nameOf, REASONS, wayReason, type Reason } from './reasons.ts';
export { rainCall, SIGHT } from './weather.ts';
export { ALOFT, aloftBounds, HARD_LIMITS, launchBounds, OFF_SECTOR, strainAloft, windVerdict } from './wind.ts';
export { reachCheck } from './zone.ts';

export interface Call extends Settled {
  readonly checks: readonly Check[];
}
export function call(facts: Facts, spot: Spot, limits: Limits, around: Around = {}): Call {
  const { aloft } = spot;
  const checks =
    aloft === undefined
      ? launchChecks({ facts, spot, limits, around })
      : airChecks({ at: facts, z: aloft, wind: windAt(facts.hour, aloft), airspace: around.airspace, limits });
  const rough =
    facts.hour.rough ??
    (aloft === undefined && isSparseWind(facts.hour, spot.alt + RULES.overLaunch) ? 'nearby' : null);
  return { ...settle(checks, rough), checks };
}
/** The call for a pilot in the air, `z` m above the sea. */
export function airCall(at: AirAt, z: number, limits: Limits, airspace: InAir['airspace']): Settled {
  const { hour } = at.air;
  return settle(airChecks({ at, z, wind: windAt(hour, z), airspace, limits }), hour.rough);
}
/** For several checks in one row: the worst one, and an open check before a passed one. */
const WORST: readonly Verdict[] = ['no', 'care', 'unknown', 'ok'];
export function checkOf({ checks }: Call, ids: readonly CheckId[]): Check | undefined {
  const own = checks.filter(({ id }) => ids.includes(id));
  return minBy(own, ({ verdict }) => WORST.indexOf(verdict)) ?? undefined;
}

/** The warning about the direction of the wind at launch, for its arrow. Numbers have the warnings about speeds. */
export const directionCheck = ({ checks }: Call): Check | undefined => checks.find(({ reason }) => isDirection(reason));

/** Without a forecast, without a signal to load it, and while it is loading. */
const NOTHING = { verdict: 'unknown', soft: true, checks: [] } as const;
export const NO_CALL: Call = { ...NOTHING, reason: 'missing' };
export const NO_SIGNAL: Call = { ...NOTHING, reason: 'offline' };
export const WAITING: Call = { ...NOTHING, reason: null, waiting: true };

export const VERDICTS: Readonly<Record<Verdict, string>> = {
  ok: 'In limits',
  care: 'Marginal',
  no: 'No-go',
  unknown: NO_DATA
};
/** A verdict in words, for screen readers and shared pictures: `Marginal, Gusts over limit`. Without data only what is missing. */
export const verdictText = (verdict: Verdict, why = ''): string => {
  if (!why) return VERDICTS[verdict];
  return verdict === 'unknown' ? why : `${VERDICTS[verdict]}, ${why}`;
};
/** An incomplete warning says so. Without a warning the reason is what is missing. */
export function callText({ verdict, reason, waiting, soft }: Settled, why = nameOf(reason)): string {
  if (waiting) return 'Loading';
  return verdictText(verdict, why) + (soft && isWarning(verdict) ? ', incomplete' : '');
}

export type Span = readonly [first: number, last: number];
type Hours = readonly (readonly [hour: number, call: Pick<Settled, 'verdict'>])[];
/** Every run of hours with one verdict. */
export function spansOf(hours: Hours, verdict: Verdict): readonly Span[] {
  const spans: Span[] = [];
  hours.forEach(([hour, { verdict: is }], i) => {
    if (is !== verdict) return;
    const start = i > 0 && hours[i - 1]![1].verdict === verdict ? spans.pop()![0] : hour;
    spans.push([start, hour]);
  });
  return spans;
}
/** The longest one; the earlier of two equal ones. */
export const longest = (hours: Hours, verdict: Verdict): Span | null =>
  minBy(spansOf(hours, verdict), ([first, last]) => first - last);
