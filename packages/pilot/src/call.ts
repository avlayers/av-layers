/**
 * The call: may this pilot launch here in this hour? One function answers for the map, the launch, the lists, the week and every share.
 * A failed check beats everything good, and something unknown never reads as fine.
 */
import { RULES, type Hour } from '@av/sky';
import type { Facts, Spot } from './facts.ts';
import { kmh, type Limits } from './limits.ts';

export type Verdict = 'ok' | 'care' | 'no' | 'unknown';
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

/** Airspace that starts at the ground over a launch: closed, or only with a permission. */
export interface Shut {
  readonly name: string;
  readonly closed: boolean;
}
export interface Around {
  /** Wind on the landing field, m/s; undefined where no landing is known. */
  readonly landing?: number | null;
  readonly shut?: Shut | null;
}

/** Wind and gusts nobody should launch in, whatever their limits say. */
const HARD = { wind: kmh(32), gust: kmh(42) };
/** Half a km/h over the limit is still the limit: numbers are shown rounded. */
const SLACK = kmh(0.5);
const MIN_WIND = kmh(5);
const CROSS_WIND = kmh(10);
const SHOWERS = 0.15;
const RAIN = 1;

const against = (value: number, limit: number): Verdict =>
  value <= limit + SLACK ? 'ok' : value <= limit * RULES.farOver ? 'care' : 'no';
const worse = (a: Verdict, b: Verdict): Verdict =>
  a === 'no' || b === 'no' ? 'no' : a === 'care' || b === 'care' ? 'care' : a;

/** Storms, here or around: the same for a launch and for a stretch of a route. */
export function stormCheck({ storm, risks }: Pick<Hour, 'storm' | 'risks'>): Pick<Check, 'verdict' | 'reason'> {
  if (storm) return { verdict: 'no', reason: 'storm' };
  if (risks?.storm === 2) return { verdict: 'no', reason: 'storm-near' };
  if (risks?.showers) return { verdict: 'no', reason: 'showers' };
  if (risks?.storm) return { verdict: 'care', reason: 'storm-near' };
  return risks?.grows ? { verdict: 'care', reason: 'storm-grow' } : { verdict: 'ok', reason: null };
}
function rainCheck(facts: Facts): Check {
  const of = (verdict: Verdict, reason: Reason | null): Check => ({ id: 'rain', verdict, reason });
  const { rain } = facts;
  const storm = stormCheck(facts);
  if (storm.verdict !== 'no' && rain !== null && rain >= RAIN) return of('no', 'rain');
  if (storm.reason) return of(storm.verdict, storm.reason);
  if (rain !== null && rain > SHOWERS) return of('care', 'showers');
  return rain === null ? of('unknown', 'missing') : of('ok', null);
}

function cloudCheck({ base, deck, air }: Facts, spot: Spot, limits: Limits): Check {
  const of = (verdict: Verdict, reason: Reason | null): Check => ({ id: 'cloud', verdict, reason });
  if (air.fog !== null && spot.alt < air.fog) return of('no', 'in-cloud');
  const low = deck ?? null;
  const closed = !!low && low.cover > RULES.coverBroken;
  if (closed && spot.alt > low.lo - 25 && spot.alt < low.hi) return of('no', 'in-cloud');
  if ((closed && spot.alt >= low.hi) || (air.fog !== null && spot.alt >= air.fog)) return of('care', 'over-cloud');
  const over = low && low.lo > spot.alt ? low.lo : base;
  if (over !== null)
    return over < spot.alt
      ? of('no', 'in-cloud')
      : over - spot.alt < limits.gap
        ? of('care', 'cloud-close')
        : of('ok', null);
  return air.missing.has('cloud') && air.missing.has('levels') ? of('unknown', 'missing') : of('ok', null);
}

/** The wind on launch, then the wind above it. */
function windCheck(facts: Facts, spot: Spot, limits: Limits): Check {
  const own = launchWind(facts, spot, limits);
  const above = facts.risks?.wind ?? 0;
  return (above === 2 && own.verdict !== 'no') || (above === 1 && own.verdict === 'ok')
    ? { id: 'wind', verdict: above === 2 ? 'no' : 'care', reason: 'aloft' }
    : own;
}
function launchWind({ wind, gust, fit, climb }: Facts, spot: Spot, limits: Limits): Check {
  const of = (verdict: Verdict, reason: Reason | null): Check => ({ id: 'wind', verdict, reason });
  if (!wind) return of('unknown', 'missing');
  const mean = wind.speed >= HARD.wind ? 'no' : against(wind.speed, limits.wind);
  const peak = gust === null ? 'ok' : gust >= HARD.gust && limits.gust < HARD.gust ? 'no' : against(gust, limits.gust);
  const strong = worse(mean, peak);
  const behind = spot.faces !== null && Math.cos(((wind.from - spot.faces) * Math.PI) / 180) < -0.2;
  /* thermals draw air up the slope, so a light wind from behind only counts while nothing rises */
  const drawn = climb !== null && climb >= RULES.climbMin;
  const wrong =
    wind.speed >= CROSS_WIND
      ? fit === 0
        ? 'no'
        : fit === 1
          ? 'care'
          : 'ok'
      : behind && fit === 0 && wind.speed >= MIN_WIND && !drawn
        ? 'care'
        : 'ok';
  /* a direction guessed from the ground may warn, but it does not forbid */
  if (wrong === 'no' && !spot.guessed && strong !== 'no') return of('no', behind ? 'behind' : 'across');
  if (strong === 'ok') return wrong === 'ok' ? of('ok', null) : of('care', behind ? 'behind' : 'across');
  if (peak !== 'ok' && (peak === strong || mean === 'ok')) return of(strong, peak === 'no' ? 'gust-far' : 'gust');
  return of(strong, mean === 'no' ? 'wind-far' : 'wind');
}

function leeCheck({ lee }: Facts, spot: Spot): Check {
  const of = (verdict: Verdict, reason: Reason | null): Check => ({ id: 'lee', verdict, reason });
  if (lee === null) return of('unknown', 'missing');
  if (spot.guessed) return lee ? of('care', 'lee-maybe') : of('unknown', 'lee-unchecked');
  return lee ? of('no', 'lee') : of('ok', null);
}

/** Checks in the order they are named when several fail. */
const HARDEST: readonly CheckId[] = ['site', 'light', 'rain', 'air', 'cloud', 'lee', 'wind', 'land', 'shear', 'lift'];
const SOFTEST: readonly CheckId[] = ['rain', 'air', 'cloud', 'wind', 'shear', 'lee', 'land', 'lift'];
/** Without these there is no call at all. */
const NEEDED: ReadonlySet<CheckId> = new Set(['wind', 'rain', 'cloud']);

export function call(facts: Facts, spot: Spot, limits: Limits, around: Around = {}): Call {
  const checks: Check[] = [];
  const add = (id: CheckId, verdict: Verdict, reason: Reason | null) => checks.push({ id, verdict, reason });
  if (spot.closed) add('site', 'no', 'closed');
  if (facts.dark) add('light', 'no', 'dark');
  checks.push(rainCheck(facts), cloudCheck(facts, spot, limits), windCheck(facts, spot, limits));
  if (!spot.flat) checks.push(leeCheck(facts, spot));
  if (around.landing !== undefined && !spot.flat) {
    const verdict = around.landing === null ? 'unknown' : against(around.landing, limits.land);
    add(
      'land',
      verdict,
      verdict === 'ok' ? null : verdict === 'unknown' ? 'missing' : verdict === 'no' ? 'landing-far' : 'landing'
    );
  }
  if (spot.flat)
    add(
      'shear',
      facts.jump === null ? 'unknown' : facts.jump > RULES.towJump ? 'care' : 'ok',
      facts.jump === null ? 'missing' : facts.jump > RULES.towJump ? 'jump' : null
    );
  if (around.shut) add('air', around.shut.closed ? 'no' : 'care', 'airspace');
  add(
    'lift',
    facts.climb === null ? 'unknown' : facts.climb > limits.climb * 1.05 ? 'care' : 'ok',
    facts.climb === null ? 'missing' : facts.climb > limits.climb * 1.05 ? 'strong' : null
  );

  const find = (order: readonly CheckId[], verdict: Verdict) =>
    order.map(id => checks.find(check => check.id === id && check.verdict === verdict)).find(Boolean) ?? null;
  const no = find(HARDEST, 'no');
  if (no) return { verdict: 'no', soft: facts.hour.outlook, reason: no.reason, checks };
  const blind = checks.find(check => check.verdict === 'unknown' && NEEDED.has(check.id));
  if (blind) return { verdict: 'unknown', soft: true, reason: 'missing', checks };
  const care = find(SOFTEST, 'care');
  const unsure = checks.find(check => check.id === 'lee' && check.verdict === 'unknown');
  return {
    verdict: care ? 'care' : 'ok',
    soft: facts.hour.outlook || !!unsure || facts.gust === null || facts.risks === null,
    reason: care ? care.reason : unsure ? unsure.reason : null,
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

/** The longest run of hours with one verdict, first and last hour. */
export function longest(
  hours: readonly (readonly [hour: number, call: Pick<Call, 'verdict'>])[],
  verdict: Verdict
): readonly [number, number] | null {
  let best: [number, number] | null = null;
  let start: number | null = null;
  let before = 0;
  for (const [hour, { verdict: is }] of hours) {
    if (is === verdict) start ??= hour;
    else if (start !== null) {
      if (!best || before - start > best[1] - best[0]) best = [start, before];
      start = null;
    }
    before = hour;
  }
  if (start !== null && (!best || before - start > best[1] - best[0])) best = [start, before];
  return best;
}
