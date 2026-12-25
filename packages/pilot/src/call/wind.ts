/** Checks for the wind at launch, above it, along a tow line and at the landing. */
import { rises, RULES, type Strain } from '@av/sky';
import { angleBetween } from '@av/sky/math';
import type { Facts, Spot } from '../facts.ts';
import { kmh, type Limits } from '../limits.ts';
import { care, compare, FINE, no, strain, unchecked, unknown, worse, type Judgement, type Known } from './judge.ts';

/** Wind and gusts that are a no for every pilot. */
export const HARD_LIMITS = { wind: kmh(32), gust: kmh(42) };
const MIN_WIND = kmh(5);
const CROSS_WIND = kmh(10);
/** Angle to the direction of the slope from which a wind is a tailwind, degrees. */
const TAILWIND = 101.5;
/** Wind above a launch that is a care, close to the speed of a paraglider, and that is a no. */
const ROUGH = kmh(35);
const GALE = kmh(50);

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
  const strong = compare(wind.speed, limits.wind, limits, HARD_LIMITS.wind);
  if (strong === 'no') return no('wind-far');
  const behind = faces !== null && angleBetween(wind.from, faces) > TAILWIND;
  const wrong = direction(facts, behind);
  const side = behind ? 'behind' : 'across';
  /* a direction derived from the terrain can be a care, but not a no */
  if (wrong === 'no' && !guessed) return no(side);
  if (strong === 'care') return care('wind');
  return wrong === 'ok' ? FINE : care(side);
}
/** Gusts at launch, and the warnings of the forecast. Unknown gusts are at least as strong as the wind. */
export function gustCheck({ gust, wind, risks }: Pick<Facts, 'gust' | 'wind' | 'risks'>, limits: Limits): Judgement {
  const strong = compare(gust ?? wind?.speed ?? 0, limits.gust, limits, HARD_LIMITS.gust);
  if (strong === 'no' || risks?.gust === 2) return no('gust-far');
  if (strong === 'care') return care('gust');
  if (risks?.gust === 1) return care('gust-near');
  return gust === null ? unchecked('gust-unchecked') : FINE;
}
/** The strongest wind between launch and the top of the lift, and the warnings of the forecast. */
export function aloftCheck({ above, aloft, risks }: Pick<Facts, 'above' | 'aloft' | 'risks'>): Judgement {
  const strength = above ?? 0;
  if (strength >= GALE || risks?.wind === 2) return no('aloft');
  if (strength >= ROUGH || risks?.wind === 1) return care('aloft');
  return aloft ? FINE : unchecked('aloft-unchecked');
}
export function leeCheck({ lee }: Facts, { guessed }: Spot): Judgement {
  if (lee === null) return unchecked('lee-unchecked');
  if (guessed) return lee ? care('lee-maybe') : unchecked('lee-unchecked');
  return lee ? no('lee') : FINE;
}
export function shearCheck({ jump }: Facts): Judgement {
  if (jump === null) return unchecked('jump-unchecked');
  return jump > RULES.towJump ? care('jump') : FINE;
}
export function landingCheck(wind: number | null, limits: Limits): Judgement {
  if (wind === null) return unchecked('landing-unchecked');
  const verdict = landingVerdict(limits, wind);
  if (verdict === 'ok') return FINE;
  return verdict === 'no' ? no('landing-far') : care('landing');
}
