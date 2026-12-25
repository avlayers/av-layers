/** Checks for the wind at launch, above it, along a tow line and at the landing. */
import { rises, RULES, type Strain } from '@av/sky';
import { angleBetween } from '@av/sky/math';
import type { Facts, Spot, Wind } from '../facts.ts';
import { kmh, type Limits } from '../limits.ts';
import {
  care,
  compare,
  FINE,
  no,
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
const MIN_WIND = kmh(5);
const CROSS_WIND = kmh(10);
/** Angle to the direction of the slope from which a wind is a tailwind, degrees. */
const TAILWIND = 101.5;
/** Wind above a launch that is a care, close to the speed of a paraglider, and that is a no. */
const ROUGH = kmh(35);
const GALE = kmh(50);
/** Added to the limits for wind and gusts at launch, because stronger wind is acceptable in the air, m/s. */
const IN_AIR = { wind: kmh(8), gust: kmh(4) };

/** A wind compared with the limits for launching. */
export const windVerdict = (limits: Limits, speed: number, gust: number | null = null): Known =>
  worse(
    compare(speed, limits.wind, limits, HARD_LIMITS.wind),
    gust === null ? 'ok' : compare(gust, limits.gust, limits, HARD_LIMITS.gust)
  );
/** A wind compared with the limit for landing. */
export const landingVerdict = (limits: Limits, speed: number): Known => compare(speed, limits.land, limits);

/** The limit for landing applies up to this far above the landing, and at least this far below launch, m. */
export const LANDING = { above: 300, below: 80 };
/** A wind at any height relative to the limit that applies there. */
export const strainOver =
  (limits: Limits, launch: number, landing: number | null): Strain =>
  (z, speed) =>
    landing !== null && z < landing + LANDING.above && z < launch - LANDING.below
      ? strain(speed, limits.land, limits)
      : strain(speed, limits.wind, limits, HARD_LIMITS.wind);

/** Whether the wind direction suits the launch. */
function direction({ wind, fit, climb }: Facts, behind: boolean): Known {
  if (!wind || fit === null) return 'ok';
  if (wind.speed >= CROSS_WIND) return (['no', 'care', 'ok'] as const)[fit];
  /* thermals draw air up the slope, so a light tailwind counts only without lift */
  return behind && fit === 0 && wind.speed >= MIN_WIND && !rises(climb) ? 'care' : 'ok';
}
export function windCheck(facts: Facts, { faces, guessed }: Spot, limits: Limits): Judgement {
  const { wind } = facts;
  if (!wind) return unknown('missing');
  const { speed: value } = wind;
  const strong = compare(value, limits.wind, limits, HARD_LIMITS.wind);
  if (strong === 'no') return { ...no('wind-far'), value };
  const behind = faces !== null && angleBetween(wind.from, faces) > TAILWIND;
  const wrong = direction(facts, behind);
  const side = behind ? 'behind' : 'across';
  /* a direction derived from the terrain can be a care, but not a no */
  if (wrong === 'no' && !guessed) return { ...no(side), value };
  if (strong === 'care') return { ...care('wind'), value };
  return { ...(wrong === 'ok' ? FINE : care(side)), value };
}
/** The wind at flying height. */
export function flyingWindCheck(wind: Wind | null, limits: Limits): Judgement {
  if (!wind) return unknown('missing');
  const { speed: value } = wind;
  if (value > limits.gust + IN_AIR.gust) return { ...no('wind-far'), value };
  return { ...(value > limits.wind + IN_AIR.wind ? care('wind') : FINE), value };
}

/** Verdict of a warning of the forecast by its level. It has no value. */
const WARNED: readonly Known[] = ['ok', 'care', 'no'];
/** Gusts at launch, and the warnings of the forecast. Unknown gusts are at least as strong as the wind. */
export function gustCheck({ gust, wind, risks }: Pick<Facts, 'gust' | 'wind' | 'risks'>, limits: Limits): Judgement {
  const value = gust ?? wind?.speed ?? 0;
  const own = compare(value, limits.gust, limits, HARD_LIMITS.gust);
  const near = WARNED[risks?.gust ?? 0]!;
  if (RANK[near] > RANK[own]) return { verdict: near, reason: 'gust-near' };
  if (own !== 'ok') return { ...(own === 'no' ? no('gust-far') : care('gust')), value };
  return gust === null ? unchecked('gust-unchecked') : { ...FINE, value };
}
/** The strongest wind up to 750 m above launch, and the warnings of the forecast for the wind up to the top of the lift. */
export function aloftCheck({ above, aloft, risks }: Pick<Facts, 'above' | 'aloft' | 'risks'>): Judgement {
  const value = above ?? 0;
  const own = value >= ROUGH ? care('aloft') : FINE;
  const strong = value >= GALE ? no('aloft') : own;
  const warned = WARNED[risks?.wind ?? 0]!;
  if (RANK[warned] > RANK[strong.verdict]) return { verdict: warned, reason: 'aloft' };
  return strong.verdict === 'ok' && !aloft ? unchecked('aloft-unchecked') : { ...strong, value };
}
export function leeCheck({ lee, aloft }: Facts, { guessed }: Spot): Judgement {
  if (lee === null || !aloft) return unchecked('lee-unchecked');
  const { speed: value } = aloft;
  if (!lee) return guessed ? unchecked('lee-unchecked') : { ...FINE, value };
  return { ...(guessed ? care('lee-maybe') : no('lee')), value };
}
export function shearCheck({ jump: value }: Facts): Judgement {
  if (value === null) return unchecked('jump-unchecked');
  return { ...(value > RULES.towJump ? care('jump') : FINE), value };
}
export function landingCheck(value: number | null, limits: Limits): Judgement {
  if (value === null) return unchecked('landing-unchecked');
  const verdict = landingVerdict(limits, value);
  if (verdict === 'ok') return { ...FINE, value };
  return { ...(verdict === 'no' ? no('landing-far') : care('landing')), value };
}
