/** Checks for the wind at launch, above it, along a tow line and at the landing. */
import { RULES, sideOf, type Strain, type Wind } from '@av/sky';
import type { Facts, Spot } from '../facts.ts';
import { kmh, type Limits } from '../limits.ts';
import {
  care,
  compare,
  FINE,
  isFrom,
  isOver,
  no,
  overAndFar,
  RANK,
  strain,
  unchecked,
  unknown,
  worse,
  type Judgement,
  type Known
} from './judge.ts';

/** Wind and gusts from which any speed over the limit of the pilot is a no. */
export const HARD_LIMITS = { wind: kmh(32), gust: kmh(42) };
/** A weaker wind has no direction at launch, and from the second speed on a wrong direction is a no. */
const LIGHT = kmh(5);
const CROSS_WIND = kmh(10);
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
/** A wind compared with the limit for landing. */
export const landingVerdict = (limits: Limits, speed: number): Known => compare(speed, limits.land, limits);

/** The limit for landing applies up to this far above the landing, and at least this far below launch, m. */
const LANDING = { above: 300, below: 80 };
/** A wind at any height relative to the limit that applies there. */
export const strainOver =
  (limits: Limits, launch: number, landing: number | null): Strain =>
  (z, speed) =>
    landing !== null && z < landing + LANDING.above && z < launch - LANDING.below
      ? strain(speed, limits.land, limits)
      : strain(speed, limits.wind, limits, HARD_LIMITS.wind);

/** Whether the wind direction suits the launch. */
function direction({ wind, fit }: Facts): Known {
  if (!wind || fit === null || fit === 2 || wind.speed < LIGHT) return 'ok';
  const isStrong = wind.speed >= CROSS_WIND;
  if (fit === 1) return isStrong ? 'care' : 'ok';
  return isStrong ? 'no' : 'care';
}
export function windCheck(facts: Facts, spot: Spot, limits: Limits): Judgement {
  const { wind } = facts;
  if (!wind) return unknown('missing');
  const { speed: value } = wind;
  const strong = compare(value, limits.wind, limits, HARD_LIMITS.wind);
  if (strong === 'no') return { ...no('wind-far'), value };
  const wrong = direction(facts);
  const side = sideOf(wind.from, spot) === 'behind' ? 'behind' : 'across';
  /* a direction derived from the terrain can be a care, but not a no */
  if (wrong === 'no' && !spot.guessed) return { ...no(side), value };
  if (strong === 'care') return { ...care('wind'), value };
  return { ...(wrong === 'ok' ? FINE : care(side)), value };
}
/** The wind at flying height. */
export function flyingWindCheck(wind: Wind | null, limits: Limits): Judgement {
  if (!wind) return unknown('missing');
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
  const own = isFrom(value, ALOFT.care, limits) ? care('aloft') : FINE;
  const strong = isFrom(value, ALOFT.no, limits) ? no('aloft') : own;
  const warned = WARNED[risks?.wind ?? 0]!;
  if (RANK[warned] > RANK[strong.verdict]) return { verdict: warned, reason: 'aloft' };
  const isUnknown = !aloft || risks?.wind === null;
  return strong.verdict === 'ok' && isUnknown ? unchecked('aloft-unchecked') : { ...strong, value };
}
/** The wind above comes from behind the launch and is strong enough for a rotor. */
export function leeCheck({ aloft, aloftFit }: Facts, { guessed }: Spot): Judgement {
  if (!aloft) return unchecked('aloft-unchecked');
  const { speed: value } = aloft;
  const isLee = aloftFit === 0 && value >= LEE;
  if (!isLee) return guessed ? unchecked('lee-unchecked') : { ...FINE, value };
  return { ...(guessed ? care('lee-maybe') : no('lee')), value };
}
export function shearCheck({ jump: value }: Facts, limits: Limits): Judgement {
  if (value === null) return unchecked('jump-unchecked');
  return { ...(isFrom(value, RULES.towJump, limits) ? care('jump') : FINE), value };
}
export function landingCheck(value: number | null, limits: Limits): Judgement {
  if (value === null) return unchecked('landing-unchecked');
  const verdict = landingVerdict(limits, value);
  if (verdict === 'ok') return { ...FINE, value };
  return { ...(verdict === 'no' ? no('landing-far') : care('landing')), value };
}
