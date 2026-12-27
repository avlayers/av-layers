/** Checks for the wind at launch, above it, along a tow line and at the end of a flight. */
import { isLight, LIGHT, RULES, sideOf, verdictOf, type Strain, type Wind } from '@av/sky';
import { isBare } from '../bare.ts';
import type { Facts, Spot } from '../facts.ts';
import { kmh, type Limits } from '../limits.ts';
import type { Reason } from './reasons.ts';
import {
  care,
  compare,
  FINE,
  isFrom,
  isOver,
  MISSING,
  no,
  overAndFar,
  RANK,
  shownFrom,
  strain,
  strainIn,
  unchecked,
  worse,
  type Judgement,
  type Known
} from './judge.ts';

/** Wind and gusts from which any speed over the limit of the pilot is a no. */
export const HARD_LIMITS = { wind: kmh(32), gust: kmh(42) };
/** Wind from outside the launch sectors. A weaker one has no direction at launch, and from the second speed on it is a no. */
export const OFF_SECTOR = { care: LIGHT, no: kmh(10) };
/** Wind above a launch that is a care, close to the speed of a paraglider, and that is a no. */
export const ALOFT = { care: kmh(35), no: kmh(50) };
/** Wind above launch from which the lee of a ridge can be turbulent. */
const LEE = kmh(20);
/** Added to the limits for wind and gusts at launch, because stronger wind is acceptable in the air, m/s. */
const IN_AIR = { wind: kmh(8), gust: kmh(4) };

/** A wind compared with the limits for launching. */
export const windVerdict = (limits: Limits, speed: number, gust: number | null = null): Known =>
  worse(
    compare(speed, limits.wind, limits, HARD_LIMITS.wind),
    gust === null ? 'ok' : compare(gust, limits.gust, limits, HARD_LIMITS.gust)
  );
/** The speeds from which wind or gusts at launch are a care, and a no, m/s. */
export const launchBounds = (limits: Limits, what: keyof typeof HARD_LIMITS): readonly [care: number, no: number] =>
  overAndFar(limits[what], limits, HARD_LIMITS[what]);
/** Up to this far above launch the wind counts as wind at launch, m. */
const AT_LAUNCH = 150;
/** A wind at any height relative to what applies there: the limit of the pilot up to launch, above it the strong winds of `ALOFT`. */
export const strainOver =
  (limits: Limits, launch: number): Strain =>
  (z, speed) =>
    z <= launch + AT_LAUNCH
      ? strain(speed, limits.wind, limits, HARD_LIMITS.wind)
      : strainIn(speed, aloftBounds(limits));
/** The speeds above launch from which the wind is a care, and a no, m/s. */
const aloftBounds = (limits: Limits): readonly [care: number, no: number] => [
  shownFrom(ALOFT.care, limits),
  shownFrom(ALOFT.no, limits)
];

/** Whether the wind direction suits the launch. */
function direction({ wind, fit }: Facts): Known {
  if (!wind || fit === null || fit === 2 || isLight(wind.speed)) return 'ok';
  const isStrong = wind.speed >= OFF_SECTOR.no;
  if (fit === 1) return isStrong ? 'care' : 'ok';
  return isStrong ? 'no' : 'care';
}
/** The reason for a wrong direction, as the picture of the launch draws the wind. */
const WRONG = { front: 'sector-edge', side: 'across', behind: 'behind' } as const;
export const isDirection = (reason: Reason | null): boolean => Object.values(WRONG).some(one => one === reason);
export function windCheck(facts: Facts, spot: Spot, limits: Limits): Judgement {
  const { wind } = facts;
  if (!wind) return MISSING;
  const { speed: value } = wind;
  const strong = compare(value, limits.wind, limits, HARD_LIMITS.wind);
  if (strong === 'no') return { ...no('wind-far'), value };
  const wrong = direction(facts);
  const reason = WRONG[sideOf(wind.from, spot)];
  /* a direction derived from the terrain can be a care, but not a no */
  if (wrong === 'no' && !spot.guessed) return { ...no(reason), value };
  if (strong === 'care') return { ...care('wind'), value };
  return { ...(wrong === 'ok' ? FINE : care(reason)), value };
}
/** The wind at flying height. */
export function flyingWindCheck(wind: Wind | null, limits: Limits): Judgement {
  if (!wind) return MISSING;
  const { speed: value } = wind;
  if (isOver(value, limits.gust + IN_AIR.gust, limits)) return { ...no('wind-far'), value };
  return { ...(isOver(value, limits.wind + IN_AIR.wind, limits) ? care('wind') : FINE), value };
}

/** Verdict of a warning of the forecast by its level. It has no value. */
const WARNED: readonly Known[] = ['ok', 'care', 'no'];
/** Gusts at launch, and the warnings of the forecast. Unknown gusts are at least as strong as the wind. */
export function gustCheck({ gust, wind, risks }: Pick<Facts, 'gust' | 'wind' | 'risks'>, limits: Limits): Judgement {
  const value = gust ?? wind?.speed ?? 0;
  const own = compare(value, limits.gust, limits, HARD_LIMITS.gust);
  const near = WARNED[risks?.gust ?? 0]!;
  if (RANK[near] > RANK[own]) return { verdict: near, reason: 'gust-near' };
  if (gust === null) {
    if (own === 'ok') return unchecked('gust-unchecked');
    return own === 'no' ? no('wind-far') : { ...care('wind'), soft: true };
  }
  if (own === 'ok') return { ...FINE, value };
  return { ...(own === 'no' ? no('gust-far') : care('gust')), value };
}
/** The strongest wind up to 750 m above launch, and the warnings of the forecast for the wind up to the top of the lift. */
export function aloftCheck(
  { above, aloft, risks }: Pick<Facts, 'above' | 'aloft' | 'risks'>,
  limits: Limits
): Judgement {
  const value = above ?? 0;
  const own = verdictOf(strainIn(value, aloftBounds(limits)));
  const strong = own === 'ok' ? FINE : { verdict: own, reason: 'aloft' as const };
  const warned = WARNED[risks?.wind ?? 0]!;
  if (RANK[warned] > RANK[strong.verdict]) return { verdict: warned, reason: 'aloft' };
  const isUnknown = !aloft || risks?.wind === null;
  return strong.verdict === 'ok' && isUnknown ? unchecked('aloft-unchecked') : { ...strong, value };
}
/** The wind above comes from behind the launch and is strong enough for a rotor. */
export function leeCheck({ aloft, aloftFit }: Facts, spot: Spot): Judgement {
  const { guessed } = spot;
  if (!aloft) return unchecked('aloft-unchecked');
  if (isBare(spot)) return unchecked('sector-unlisted');
  const { speed: value } = aloft;
  const isLee = aloftFit === 0 && value >= LEE;
  if (!isLee) return guessed ? unchecked('lee-unchecked') : { ...FINE, value };
  return { ...(guessed ? care('lee-maybe') : no('lee')), value };
}
export function shearCheck({ jump: value }: Facts, limits: Limits): Judgement {
  if (value === null) return unchecked('jump-unchecked');
  return { ...(isFrom(value, RULES.towJump, limits) ? care('jump') : FINE), value };
}
export function groundWindCheck(wind: Wind | null, limits: Limits): Judgement {
  if (!wind) return MISSING;
  const { speed: value } = wind;
  const verdict = compare(value, limits.wind, limits, HARD_LIMITS.wind);
  if (verdict === 'ok') return { ...FINE, value };
  return { ...(verdict === 'no' ? no('wind-far') : care('wind')), value };
}
