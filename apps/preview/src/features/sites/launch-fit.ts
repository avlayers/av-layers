import { signal } from '@preact/signals';
import { STAR_GUST_ANCHORS } from '@av/soaring';
import type { Site } from './site-catalog';

/** How a launch suits the wind at the hour on screen; `plain` gives no verdict; `soar` is a ridge soarable (`ridge-lift.ts`). */
export const FIT_PLAIN = 0, FIT_ON = 1, FIT_CROSS = 2, FIT_OFF = 3, FIT_SOAR = 4;
export type LaunchFit = typeof FIT_PLAIN | typeof FIT_ON | typeof FIT_CROSS | typeof FIT_OFF | typeof FIT_SOAR;
/** A launch's good sectors and on-wind state, on the map and the point card. */
export const LAUNCH_GREEN = '#2f9e57';
/** The wing drawn on `LAUNCH_GREEN`. */
export const LAUNCH_INK = '#ffffff';

/** Moves whenever the map's launch marks change, so a list showing them can redraw. */
export const siteMarksVersion = signal(0);

/** Wind the map holds for the hour on screen; `sample` is null outside it or where it is unknown. */
export interface LaunchWind {
  /** Same `key`, same hour and build: fits stay valid. */
  readonly key: object;
  readonly buildId?: string;
  readonly frame: string;
  /** When `frame` is valid, ms since the epoch. */
  readonly validMs: number;
  sample(lat: number, lon: number, height: 'surface' | number): { mps: number; fromDeg: number } | null;
}

/** Below `CALM` no verdict; a tailwind below `TAIL` is valley flow, no verdict; ground wind from `STRONG` or wind aloft from `ROUGH` is off. */
const CALM_MPS = 6 / 3.6, TAIL_MPS = 10 / 3.6, ROUGH_MPS = 35 / 3.6;
export const STRONG_MPS = 28 / 3.6;
/** Wind over the crest from behind the launch at this speed puts it in the lee. */
export const ALOFT_M = 750;
const LEE_MPS = 20 / 3.6;
const ALL_GOOD = 0xaaaa;
/** A launch gust (km/h, less an interval maximum's excess) from the star rating's second `gust` anchor is at best cross, from its third off. */
const [, [GUST_CROSS_KMH], [GUST_OFF]] = STAR_GUST_ANCHORS;
/** The launch gust (km/h) that puts a launch off; the point card's dial turns hazard from it too. */
export const GUST_OFF_KMH = GUST_OFF;

/** Sector `index` (0 N, clockwise by 45°) of `sectors` (`Site.wind`): 2 good, 1 possible, 0 neither. */
export const sectorLevel = (sectors: number, index: number): number => sectors >> (2 * index) & 3;
const levelFrom = (sectors: number, fromDeg: number) => sectorLevel(sectors, Math.round((fromDeg % 360 + 360) % 360 / 45) % 8);

/**
 * Whether a launch is off for its ground wind, the wind `ALOFT_M` above the ground and its gust (as `launchFit` reads
 * them): too strong or gusty anywhere, and with sourced sectors also lee aloft or a tailwind. The map disc and the ridge
 * rule both read it.
 */
export function launchOff(site: Pick<Site, 'wind' | 'windEstimated'>, ground: { mps: number; fromDeg: number }, aloft: { mps: number; fromDeg: number } | null, gustKmh: number | null): boolean {
  const sectors = site.wind;
  if (ground.mps >= STRONG_MPS || gustKmh !== null && gustKmh >= GUST_OFF_KMH || aloft && aloft.mps >= ROUGH_MPS) return true;
  if (!sectors || site.windEstimated || sectors === ALL_GOOD) return false;
  return !!aloft && aloft.mps >= LEE_MPS && levelFrom(sectors, aloft.fromDeg) === 0 || ground.mps >= TAIL_MPS && levelFrom(sectors, ground.fromDeg) === 0;
}

/**
 * The launch's fit for its ground wind and the wind `ALOFT_M` above the ground, either null where unknown, and its gust
 * (`gustKmh`, km/h less an interval maximum's excess; null while it is unread, left out where there is none to read).
 * Without the wind aloft or with an unread gust a launch is at best cross. Terrain-estimated and all-round sectors give no
 * direction verdict against them.
 */
export function launchFit(site: Pick<Site, 'wind' | 'windEstimated'>, ground: { mps: number; fromDeg: number } | null, aloft: { mps: number; fromDeg: number } | null, gustKmh: number | null = 0): LaunchFit {
  const sectors = site.wind;
  if (!sectors || !ground) return FIT_PLAIN;
  if (launchOff(site, ground, aloft, gustKmh)) return FIT_OFF;
  const level = levelFrom(sectors, ground.fromDeg);
  if (ground.mps < CALM_MPS || sectors === ALL_GOOD || level === 0) return FIT_PLAIN;
  return level === 2 && !site.windEstimated && aloft && gustKmh !== null && gustKmh < GUST_CROSS_KMH ? FIT_ON : FIT_CROSS;
}
