/**
 * The call: may this pilot launch here in this hour? One function answers for the map, the launch, the lists, the week and every share.
 * A failed check beats everything good, and something unknown never reads as fine.
 */
import { RULES, type Hour } from '@av/sky';
import { isClosed, type AirZone } from './airspace.ts';
import type { Facts, Spot } from './facts.ts';
import { kmh, type Limits } from './limits.ts';

export type Verdict = 'ok' | 'care' | 'no' | 'unknown';
/** A check that stands in the way, a little or entirely. */
export const warns = (verdict: Verdict | undefined): verdict is 'care' | 'no' => verdict === 'care' || verdict === 'no';
/** An hour somebody can fly. */
export const isFlyable = (verdict: Verdict): boolean => verdict === 'ok' || verdict === 'care';
export type CheckId = 'site' | 'light' | 'rain' | 'cloud' | 'wind' | 'lee' | 'land' | 'shear' | 'air' | 'lift';
/** Why a check is not fine. Words and signs for each live in `REASONS`. */
export type Reason =
  | 'closed'
  | 'dark'
  | 'storm'
  | 'storm-near'
  | 'storm-grow'
  | 'rain'
  | 'showers'
  | 'in-cloud'
  | 'over-cloud'
  | 'low-cloud'
  | 'cloud-close'
  | 'wind'
  | 'wind-far'
  | 'gust'
  | 'gust-far'
  | 'behind'
  | 'across'
  | 'aloft'
  | 'lee'
  | 'lee-maybe'
  | 'lee-unchecked'
  | 'landing'
  | 'landing-far'
  | 'jump'
  | 'airspace'
  | 'air-unchecked'
  | 'strong'
  | 'missing';
interface Check {
  readonly id: CheckId;
  readonly verdict: Verdict;
  readonly reason: Reason | null;
}
export interface Call {
  readonly verdict: Verdict;
  /** Something could not be checked, or the day is too far off to be sure. Drawn with a dashed edge. */
  readonly soft: boolean;
  readonly reason: Reason | null;
  readonly checks: readonly Check[];
  /** The forecast is still on its way: nothing to say yet, which is not the same as not known. */
  readonly waiting?: true;
}

export interface Around {
  /** Wind on the landing field, m/s; undefined where no landing is known. */
  readonly landing?: number | null;
  /** Airspace that starts at the ground over a launch; undefined while nobody knows. */
  readonly shut?: Pick<AirZone, 'kind'> | null;
}

/** Wind and gusts that end every "care": over their own limit, nobody launches in more. */
export const MOST = { wind: kmh(32), gust: kmh(42) };
/** Half a km/h over the limit is still the limit: numbers are shown rounded. */
const SLACK = kmh(0.5);
const MIN_WIND = kmh(5);
const CROSS_WIND = kmh(10);
/** mm/h: from when rain counts as showers, and as rain. */
const SHOWERS = 0.15;
const RAIN = 1;

type Known = Exclude<Verdict, 'unknown'>;
/** Best first. */
export const RANK: Readonly<Record<Verdict, number>> = { ok: 0, care: 1, no: 2, unknown: 3 };
const worse = (a: Known, b: Known): Known => (RANK[a] > RANK[b] ? a : b);
type Judgement = Omit<Check, 'id'>;
const FINE: Judgement = { verdict: 'ok', reason: null };
const MISSING: Judgement = { verdict: 'unknown', reason: 'missing' };
const care = (reason: Reason): Judgement => ({ verdict: 'care', reason });
const no = (reason: Reason): Judgement => ({ verdict: 'no', reason });

/** `most` ends the band of care above the limit early. */
function against(value: number, limit: number, most = Infinity): Known {
  if (value <= limit + SLACK) return 'ok';
  return value <= limit * RULES.farOver && value < most ? 'care' : 'no';
}

/** What a wind means beside the limits for launching, anywhere: on launch, high above it, at a station. */
export const windVerdict = ({ wind, gust: most }: Limits, speed: number, gust: number | null = null): Known =>
  worse(against(speed, wind, MOST.wind), gust === null ? 'ok' : against(gust, most, MOST.gust));
/** And beside the one for landing. */
export const landingVerdict = ({ land }: Limits, speed: number): Known => against(speed, land);

/** Storms, here or around: the same for a launch and for a stretch of a route. */
export function stormCheck({ storm, risks }: Pick<Hour, 'storm' | 'risks'>): Judgement {
  if (storm) return no('storm');
  if (risks?.storm === 2) return no('storm-near');
  if (risks?.showers) return no('showers');
  if (risks?.storm) return care('storm-near');
  return risks?.grows ? care('storm-grow') : FINE;
}
function rainCheck(facts: Facts): Judgement {
  const { rain } = facts;
  const storm = stormCheck(facts);
  if (storm.verdict !== 'no' && rain !== null && rain >= RAIN) return no('rain');
  if (storm.reason) return storm;
  if (rain === null) return MISSING;
  return rain > SHOWERS ? care('showers') : FINE;
}

/** What the forecast leaves open about low cloud: whether there is any, or how high it hangs. */
function openCloud({ hour, base, deck }: Facts): Judgement | null {
  const { cover, levels } = hour;
  const low = cover.low ?? cover.all;
  if (low === null) return MISSING;
  const hasHeight = base !== null || deck !== null || levels.some(({ dew }) => dew !== null);
  return low > RULES.coverBroken && !hasHeight ? care('low-cloud') : null;
}
function cloudCheck(facts: Facts, { alt }: Spot, { gap }: Limits): Judgement {
  const { base, deck, air } = facts;
  const { fog } = air;
  if (fog !== null && alt < fog) return no('in-cloud');
  const closed = deck !== null && deck.cover > RULES.coverBroken;
  if (closed && alt > deck.lo - 25 && alt < deck.hi) return no('in-cloud');
  if ((closed && alt >= deck.hi) || fog !== null) return care('over-cloud');
  const above = deck && deck.lo > alt ? deck.lo : base;
  if (above !== null && above < alt) return no('in-cloud');
  if (above !== null && above - alt < gap) return care('cloud-close');
  return openCloud(facts) ?? FINE;
}

/** Whether the wind comes from a side the launch does not work in. */
function direction({ wind, fit, climb }: Facts, behind: boolean): Known {
  if (!wind || fit === null) return 'ok';
  if (wind.speed >= CROSS_WIND) return (['no', 'care', 'ok'] as const)[fit];
  /* thermals draw air up the slope, so a light wind from behind only counts while nothing rises */
  const rises = climb !== null && climb >= RULES.climbMin;
  return behind && fit === 0 && wind.speed >= MIN_WIND && !rises ? 'care' : 'ok';
}
function launchWind(facts: Facts, { faces, guessed }: Spot, limits: Limits): Judgement {
  const { wind, gust } = facts;
  if (!wind) return MISSING;
  const strong = windVerdict(limits, wind.speed, gust);
  const behind = faces !== null && Math.cos(((wind.from - faces) * Math.PI) / 180) < -0.2;
  const wrong = direction(facts, behind);
  const side = behind ? 'behind' : 'across';
  /* a direction guessed from the ground may warn, but it does not forbid */
  if (wrong === 'no' && !guessed && strong !== 'no') return no(side);
  if (strong === 'ok') return wrong === 'ok' ? FINE : care(side);
  const named = gust !== null && against(gust, limits.gust, MOST.gust) === strong ? 'gust' : 'wind';
  return strong === 'no' ? no(`${named}-far`) : care(named);
}
/** The wind on launch, then the wind above it. */
function windCheck(facts: Facts, spot: Spot, limits: Limits): Judgement {
  const own = launchWind(facts, spot, limits);
  const aloft = facts.risks?.wind ?? 0;
  if (aloft === 2 && own.verdict !== 'no') return no('aloft');
  return aloft === 1 && own.verdict === 'ok' ? care('aloft') : own;
}

function leeCheck({ lee }: Facts, { guessed }: Spot): Judgement {
  if (lee === null) return MISSING;
  if (guessed) return lee ? care('lee-maybe') : { verdict: 'unknown', reason: 'lee-unchecked' };
  return lee ? no('lee') : FINE;
}
/** Airspace over a launch: closed, only with a permission, none, or nobody knows. */
function airCheck(shut: Around['shut']): Judgement | null {
  if (shut === undefined) return { verdict: 'unknown', reason: 'air-unchecked' };
  if (shut === null) return null;
  return isClosed(shut) ? no('airspace') : care('airspace');
}
function landingCheck(wind: number | null, limits: Limits): Judgement {
  if (wind === null) return MISSING;
  const verdict = landingVerdict(limits, wind);
  if (verdict === 'ok') return FINE;
  return verdict === 'no' ? no('landing-far') : care('landing');
}
/** A number that warns when it is over a limit. */
function warnOver(value: number | null, limit: number, reason: Reason): Judgement {
  if (value === null) return MISSING;
  return value > limit ? care(reason) : FINE;
}

/** Checks in the order they are named when several fail. */
const HARDEST: readonly CheckId[] = ['site', 'light', 'rain', 'air', 'cloud', 'lee', 'wind', 'land', 'shear', 'lift'];
const SOFTEST: readonly CheckId[] = ['rain', 'air', 'cloud', 'wind', 'shear', 'lee', 'land', 'lift'];
/** Without these there is no call at all. */
const NEEDED: ReadonlySet<CheckId> = new Set(['wind', 'rain', 'cloud']);

/** Every check that counts at this place. */
function checksOf(facts: Facts, spot: Spot, limits: Limits, { landing, shut }: Around): Check[] {
  const air = airCheck(shut);
  const found: Partial<Record<CheckId, Judgement>> = {
    ...(spot.closed && { site: no('closed') }),
    ...(facts.dark && { light: no('dark') }),
    rain: rainCheck(facts),
    cloud: cloudCheck(facts, spot, limits),
    wind: windCheck(facts, spot, limits),
    ...(!spot.flat && { lee: leeCheck(facts, spot) }),
    ...(!spot.flat && landing !== undefined && { land: landingCheck(landing, limits) }),
    ...(spot.flat && { shear: warnOver(facts.jump, RULES.towJump, 'jump') }),
    ...(air && { air }),
    lift: warnOver(facts.climb, limits.climb * 1.05, 'strong')
  };
  return (Object.keys(found) as CheckId[]).map(id => ({ id, ...found[id]! }));
}

export function call(facts: Facts, spot: Spot, limits: Limits, around: Around = {}): Call {
  const checks = checksOf(facts, spot, limits, around);
  const first = (order: readonly CheckId[], verdict: Verdict) =>
    order.map(id => checks.find(check => check.id === id && check.verdict === verdict)).find(Boolean);
  const { outlook } = facts.hour;
  const failed = first(HARDEST, 'no');
  if (failed) return { verdict: 'no', soft: outlook, reason: failed.reason, checks };
  if (checks.some(({ id, verdict }) => verdict === 'unknown' && NEEDED.has(id)))
    return { verdict: 'unknown', soft: true, reason: 'missing', checks };
  const warned = first(SOFTEST, 'care');
  const unsure = first(['air', 'lee'], 'unknown');
  return {
    verdict: warned ? 'care' : 'ok',
    soft: outlook || !!unsure || facts.gust === null || facts.risks === null,
    reason: (warned ?? unsure)?.reason ?? null,
    checks
  };
}

/** An hour without any forecast. */
export const NO_CALL: Call = { verdict: 'unknown', soft: true, reason: 'missing', checks: [] };
export const WAITING: Call = { verdict: 'unknown', soft: true, reason: null, checks: [], waiting: true };

/** A sign from the icon set and one to three words for each reason. */
export const REASONS = {
  closed: { icon: 'lock', name: 'Closed to paragliders' },
  dark: { icon: 'moon', name: 'Dark' },
  storm: { icon: 'storm', name: 'Thunderstorm' },
  'storm-near': { icon: 'storm', name: 'Storms close' },
  'storm-grow': { icon: 'storm', name: 'Storms may grow' },
  rain: { icon: 'rain', name: 'Rain' },
  showers: { icon: 'rain', name: 'Showers' },
  'in-cloud': { icon: 'cloud', name: 'In cloud' },
  'over-cloud': { icon: 'cloud', name: 'Cloud below launch' },
  'low-cloud': { icon: 'cloud', name: 'Low cloud' },
  'cloud-close': { icon: 'cloud', name: 'Cloud close' },
  wind: { icon: 'sock', name: 'Wind over limit' },
  'wind-far': { icon: 'sock', name: 'Too windy' },
  gust: { icon: 'sock', name: 'Gusts over limit' },
  'gust-far': { icon: 'sock', name: 'Too gusty' },
  behind: { icon: 'cross', name: 'Tailwind' },
  across: { icon: 'cross', name: 'Crosswind' },
  aloft: { icon: 'gust', name: 'Strong wind above' },
  lee: { icon: 'lee', name: 'Lee side' },
  'lee-maybe': { icon: 'lee', name: 'Lee side possible' },
  'lee-unchecked': { icon: 'lee', name: 'Lee unchecked' },
  landing: { icon: 'flag', name: 'Landing windy' },
  'landing-far': { icon: 'flag', name: 'Landing too windy' },
  jump: { icon: 'shear', name: 'Wind jumps with height' },
  airspace: { icon: 'air', name: 'Airspace' },
  'air-unchecked': { icon: 'air', name: 'Airspace unchecked' },
  strong: { icon: 'lift', name: 'Climbs over limit' },
  missing: { icon: 'off', name: 'No data' }
} as const satisfies Record<Reason, { icon: string; name: string }>;
export const VERDICTS: Readonly<Record<Verdict, string>> = {
  ok: 'In limits',
  care: 'Care',
  no: 'No',
  unknown: 'Unknown'
};
/** "Care, Gusty": a call in words, for screen readers and pictures that leave the phone. */
export const sayCall = ({ verdict, reason, waiting }: Pick<Call, 'verdict' | 'reason' | 'waiting'>): string =>
  waiting ? 'Loading' : `${VERDICTS[verdict]}${reason ? `, ${REASONS[reason].name}` : ''}`;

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
