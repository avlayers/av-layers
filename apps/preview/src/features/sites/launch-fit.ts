import { signal } from '@preact/signals';
import { STAR_GUST_ANCHORS } from '@av/soaring';
import { paraglidingExcludedName, type Site } from './site-catalog';

/** How a launch suits the wind at the hour on screen; `plain` gives no verdict. */
export const FIT_PLAIN = 0, FIT_ON = 1, FIT_CROSS = 2, FIT_OFF = 3;
export type LaunchFit = typeof FIT_PLAIN | typeof FIT_ON | typeof FIT_CROSS | typeof FIT_OFF;
/** A launch's good sectors and on-wind state, on the map and the point card. */
export const LAUNCH_GREEN = '#2f9e57';
/** The wing drawn on `LAUNCH_GREEN`. */
export const LAUNCH_INK = '#ffffff';
/** Launch hazard marker fill, its dark z6–9 border (for colour-vision separation), and the unchecked ring. */
export const HAZARD_RED = '#b3261e', HAZARD_RIM = '#1c1917', UNKNOWN_RING = '#89929c';

/** Moves whenever the map's launch marks change, so a list showing them can redraw. */
export const siteMarksVersion = signal(0);

/** Wind the map holds for the hour on screen; `sample` is null outside it or where it is unknown. */
export interface LaunchWind {
  /** Same `key`, same hour and build: fits stay valid. */
  readonly key: object;
  readonly buildId?: string;
  readonly frame: string;
  /** Area averages used for map marks while zoomed out. */
  readonly overview?: boolean;
  /** When `frame` is valid, ms since the epoch. */
  readonly validMs: number;
  sample(lat: number, lon: number, height: 'surface' | number): { mps: number; fromDeg: number } | null;
}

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

/**
 * The launch's fit for its ground wind and the wind `ALOFT_M` above the ground, either null where unknown, and its raw
 * published gust (`gustKmh` in km/h; null while it is unread, left out where there is none to read).
 * Without the wind aloft a launch gets no green verdict (ground-wind, gust and tailwind off checks still apply); an
 * unread gust also withholds both green marks. Terrain-estimated and all-round sectors give no direction verdict against them.
 */
export function launchFit(site: Pick<Site, 'wind' | 'windEstimated'> & { readonly name?: string }, ground: { mps: number; fromDeg: number } | null, aloft: { mps: number; fromDeg: number } | null, gustKmh?: number | null): LaunchFit {
  const sectors = site.wind;
  if (!sectors || !ground || paraglidingExcludedName(site.name)) return FIT_PLAIN;
  if (ground.mps >= STRONG_MPS || gustKmh != null && gustKmh >= GUST_OFF_KMH || aloft && aloft.mps >= ROUGH_MPS || leeSide(site, aloft)) return FIT_OFF;
  if (ground.mps < CALM_MPS || sectors === ALL_GOOD) return FIT_PLAIN;
  const level = levelFrom(sectors, ground.fromDeg);
  if (level === 0) return ground.mps < TAIL_MPS || site.windEstimated ? FIT_PLAIN : FIT_OFF;
  if (!aloft || gustKmh == null || !Number.isFinite(gustKmh)) return FIT_PLAIN;
  return level === 2 && !site.windEstimated && gustKmh < GUST_CROSS_KMH ? FIT_ON : FIT_CROSS;
}
