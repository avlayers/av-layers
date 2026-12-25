/** Wind on launch, above it, over the ridge, along a tow line and on the landing field. */
import { rises, RULES } from '@av/sky';
import type { Facts, Spot } from '../facts.ts';
import { kmh, type Limits } from '../limits.ts';
import { against, care, FINE, no, unchecked, unknown, worse, type Judgement, type Known } from './judge.ts';

/** Wind and gusts that end every "care": over their own limit, nobody launches in more. */
export const MOST = { wind: kmh(32), gust: kmh(42) };
const MIN_WIND = kmh(5);
const CROSS_WIND = kmh(10);
/** Wind above a launch in which a paraglider hardly gets forward, and in which nobody flies. */
const ROUGH = kmh(35);
const GALE = kmh(50);

/** What a wind means beside the limits for launching, anywhere: on launch, high above it, at a station. */
export const windVerdict = (limits: Limits, speed: number, gust: number | null = null): Known =>
  worse(
    against(speed, limits.wind, limits, MOST.wind),
    gust === null ? 'ok' : against(gust, limits.gust, limits, MOST.gust)
  );
/** And beside the one for landing. */
export const landingVerdict = (limits: Limits, speed: number): Known => against(speed, limits.land, limits);

/** Whether the wind comes from a side the launch does not work in. */
function direction({ wind, fit, climb }: Facts, behind: boolean): Known {
  if (!wind || fit === null) return 'ok';
  if (wind.speed >= CROSS_WIND) return (['no', 'care', 'ok'] as const)[fit];
  /* thermals draw air up the slope, so a light wind from behind only counts while nothing rises */
  return behind && fit === 0 && wind.speed >= MIN_WIND && !rises(climb) ? 'care' : 'ok';
}
/** Speed and direction of the wind on launch. */
export function windCheck(facts: Facts, { faces, guessed }: Spot, limits: Limits): Judgement {
  const { wind } = facts;
  if (!wind) return unknown('missing');
  const strong = against(wind.speed, limits.wind, limits, MOST.wind);
  if (strong === 'no') return no('wind-far');
  const behind = faces !== null && Math.cos(((wind.from - faces) * Math.PI) / 180) < -0.2;
  const wrong = direction(facts, behind);
  const side = behind ? 'behind' : 'across';
  /* a direction guessed from the ground may warn, but it does not forbid */
  if (wrong === 'no' && !guessed) return no(side);
  if (strong === 'care') return care('wind');
  return wrong === 'ok' ? FINE : care(side);
}
/** Gusts nobody knows are at least as strong as the wind. */
export function gustCheck({ gust, wind }: Pick<Facts, 'gust' | 'wind'>, limits: Limits): Judgement {
  const strong = against(gust ?? wind?.speed ?? 0, limits.gust, limits, MOST.gust);
  if (strong !== 'ok') return strong === 'no' ? no('gust-far') : care('gust');
  return gust === null ? unchecked('gust-unchecked') : FINE;
}
/** From launch to the top of the climbs: what the column of air shows, and what the forecast itself warns of. */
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
