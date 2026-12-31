/** Checks for the launch itself, daylight, storms, rain and visibility. */
import { isWet, RULES, type Hour } from '@av/air';
import { SURFACE_VISIBILITY_BANDS_M } from '@av/soaring';
import type { Light, Spot } from '../facts.ts';
import { shownRain } from '../units.ts';
import { care, FINE, MISSING, no, settle, unchecked, type Judgement, type Settled } from './judge.ts';

/** Null for an open launch. */
export function siteCheck({ closed }: Pick<Spot, 'closed'>): Judgement | null {
  if (closed === null) return unchecked('unlisted');
  return closed ? no('closed') : null;
}
export function lightCheck(light: Light): Judgement {
  if (light === 'dark') return no('dark');
  return light === 'dusk' ? care('dusk') : FINE;
}

/** Storms here and nearby. */
export function stormCheck({ storm, risks }: Pick<Hour, 'storm' | 'risks'>): Judgement {
  if (storm) return no('storm');
  if (risks?.storm === 2) return no('storm-near');
  if (risks?.storm) return care('storm-near');
  if (risks?.grows) return care('storm-grow');
  return storm === null || (risks?.storm ?? null) === null ? unchecked('storm-unchecked') : FINE;
}
/**
 * Rain here or close by, and showers from unstable air nearby. Some outlook hours have no rain, because the model gives it for the
 * last hour of each step alone; the other checks still decide there.
 */
export function rainCheck({ rain, risks, rough }: Pick<Hour, 'rain' | 'risks' | 'rough'>): Judgement {
  if (risks?.showers === 2) return no('showers');
  if (rain === null) return rough === 'outlook' ? unchecked('rain-unchecked') : MISSING;
  if (shownRain(rain) >= RULES.rainHazard) return no('rain');
  return isWet(rain) || risks?.showers ? care('light-rain') : FINE;
}
/**
 * Least visibility for flying by sight: in most airspace, and in all of it, m. The visibility of the forecast is the one at its ground, so up to
 * `near` above it a pilot has it too.
 */
export const SIGHT = {
  care: SURFACE_VISIBILITY_BANDS_M.reduced,
  no: SURFACE_VISIBILITY_BANDS_M.veryLow,
  near: 300
} as const;
/** Check visibility even just above the modelled fog. Most models have no visibility, which is no reason for a mark. */
export function sightCheck({ sight, ground }: Pick<Hour, 'sight' | 'ground'>, z: number): Judgement {
  if (sight === null) return FINE;
  if (sight >= SIGHT.care) return { ...FINE, value: sight };
  return { ...(sight < SIGHT.no && z <= ground + SIGHT.near ? no('sight') : care('sight')), value: sight };
}
/** Storms and rain alone, for a driver on the ground. */
export const rainCall = (hour: Pick<Hour, 'rain' | 'storm' | 'risks' | 'rough'>): Settled =>
  settle([stormCheck(hour), rainCheck(hour)], hour.rough);
