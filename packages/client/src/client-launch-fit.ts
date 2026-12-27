import { STAR_GUST_ANCHORS } from '@av/soaring';
import type { Site } from './client-sites.ts';

/** How a launch suits the wind at the hour on screen; `plain` gives no verdict. */
export const FIT_PLAIN = 0, FIT_ON = 1, FIT_CROSS = 2, FIT_OFF = 3;
export type LaunchFit = typeof FIT_PLAIN | typeof FIT_ON | typeof FIT_CROSS | typeof FIT_OFF;
/** Why: `calm`, `light-tailwind` and `any-direction` give no verdict against the sectors, `unread` lacks the wind aloft or the gust. */
type FitReason = 'on' | 'cross' | 'estimated' | 'gusty' | 'strong-wind' | 'gusts' | 'wind-aloft' | 'lee' | 'tailwind' | 'calm' | 'light-tailwind' | 'any-direction' | 'unread' | 'direction-unknown';

const PARAGLIDING_EXCLUDED_NAME = /\b(?:no[\s-]*(?:pg|paragliding|paragliders?)|(?:hg|hang[\s-]*gliding|hang[\s-]*gliders?)[\s-]*only|(?:pg|paragliding|paragliders?)[\s-]*(?:prohibited|banned|forbidden|not[\s-]+allowed))\b/i;
/** Whether a launch title explicitly excludes paragliding (e.g. "(no PG)"). */
export const paraglidingExcludedName = (name: string | null | undefined): boolean => PARAGLIDING_EXCLUDED_NAME.test(name ?? '');

/** Below `CALM` no verdict; a tailwind below `TAIL` is valley flow, no verdict; ground wind from `STRONG` or wind aloft from `ROUGH` is off. */
const CALM_MPS = 6 / 3.6, TAIL_MPS = 10 / 3.6;
export const ROUGH_MPS = 35 / 3.6;
export const STRONG_MPS = 28 / 3.6;
/** Wind over the crest from behind the launch at this speed puts it in the lee. */
export const ALOFT_M = 750;
const LEE_MPS = 20 / 3.6;
const ALL_GOOD = 0xaaaa;
/** A raw published launch gust (km/h) from the star rating's second `gust` anchor is at best cross, from its third off. */
const [, [GUST_CROSS], [GUST_OFF]] = STAR_GUST_ANCHORS;
export const GUST_CROSS_KMH = GUST_CROSS;
/** The launch gust (km/h) that puts a launch off; the point card's dial turns hazard from it too. */
export const GUST_OFF_KMH = GUST_OFF;

/** Sector `index` (0 N, clockwise by 45°) of `sectors` (`Site.wind`): 2 good, 1 possible, 0 neither. */
export const sectorLevel = (sectors: number, index: number): number => sectors >> (2 * index) & 3;
const levelFrom = (sectors: number, fromDeg: number) => sectorLevel(sectors, Math.round((fromDeg % 360 + 360) % 360 / 45) % 8);

/** Whether the wind `ALOFT_M` above the ground blows over the crest from behind the launch (lee rotor). */
export function leeSide(site: { readonly wind?: number; readonly windEstimated?: boolean }, aloft: { mps: number; fromDeg: number } | null | undefined): boolean {
  const sectors = site.wind;
  return Boolean(sectors && aloft && !site.windEstimated && sectors !== ALL_GOOD && aloft.mps >= LEE_MPS && levelFrom(sectors, aloft.fromDeg) === 0);
}

/** Whether ground wind blows from behind a sourced-sector launch at or above `TAIL_MPS`. */
export function tailWind(site: { readonly wind?: number; readonly windEstimated?: boolean }, ground: { mps: number; fromDeg: number } | null | undefined): boolean {
  const sectors = site.wind;
  return Boolean(sectors && ground && !site.windEstimated && sectors !== ALL_GOOD && ground.mps >= TAIL_MPS && levelFrom(sectors, ground.fromDeg) === 0);
}

type Wind = { readonly mps: number; readonly fromDeg: number } | null;

/**
 * The launch's fit for its ground wind and the wind `ALOFT_M` above the ground, either null where unknown, and its raw
 * published gust (`gustKmh` in km/h; null while it is unread, left out where there is none to read).
 * Without the wind aloft a launch gets no green verdict (ground-wind, gust and tailwind off checks still apply); an
 * unread gust also withholds both green marks. Terrain-estimated and all-round sectors give no direction verdict against them.
 */
export function assessLaunchFit(site: Pick<Site, 'wind' | 'windEstimated'> & { readonly name?: string }, ground: Wind, aloft: Wind, gustKmh?: number | null): { readonly fit: LaunchFit; readonly reason: FitReason } {
  const sectors = site.wind;
  if (!sectors || paraglidingExcludedName(site.name)) return { fit: FIT_PLAIN, reason: 'direction-unknown' };
  if (!ground) return { fit: FIT_PLAIN, reason: 'unread' };
  if (ground.mps >= STRONG_MPS) return { fit: FIT_OFF, reason: 'strong-wind' };
  if (gustKmh != null && gustKmh >= GUST_OFF_KMH) return { fit: FIT_OFF, reason: 'gusts' };
  if (aloft && aloft.mps >= ROUGH_MPS) return { fit: FIT_OFF, reason: 'wind-aloft' };
  if (leeSide(site, aloft)) return { fit: FIT_OFF, reason: 'lee' };
  if (ground.mps < CALM_MPS) return { fit: FIT_PLAIN, reason: 'calm' };
  if (sectors === ALL_GOOD) return { fit: FIT_PLAIN, reason: 'any-direction' };
  const level = levelFrom(sectors, ground.fromDeg);
  if (level === 0) return ground.mps < TAIL_MPS || site.windEstimated ? { fit: FIT_PLAIN, reason: site.windEstimated && ground.mps >= TAIL_MPS ? 'estimated' : 'light-tailwind' } : { fit: FIT_OFF, reason: 'tailwind' };
  if (!aloft || gustKmh == null || !Number.isFinite(gustKmh)) return { fit: FIT_PLAIN, reason: 'unread' };
  if (site.windEstimated) return { fit: FIT_CROSS, reason: 'estimated' };
  if (level !== 2) return { fit: FIT_CROSS, reason: 'cross' };
  return gustKmh < GUST_CROSS_KMH ? { fit: FIT_ON, reason: 'on' } : { fit: FIT_CROSS, reason: 'gusty' };
}

/** `assessLaunchFit` without its reason. */
export const launchFit = (...args: Parameters<typeof assessLaunchFit>): LaunchFit => assessLaunchFit(...args).fit;
