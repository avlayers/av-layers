import type { Site } from './site-catalog';

/** How a launch suits the wind at the hour on screen; `plain` gives no verdict. */
export const FIT_PLAIN = 0, FIT_ON = 1, FIT_CROSS = 2, FIT_OFF = 3;
export type LaunchFit = typeof FIT_PLAIN | typeof FIT_ON | typeof FIT_CROSS | typeof FIT_OFF;

/** Wind the map holds for the hour on screen; `sample` is null outside it or where it is unknown. */
export interface LaunchWind {
  /** Same `key`, same hour and build: fits stay valid. */
  readonly key: object;
  readonly frame: string;
  sample(lat: number, lon: number, height: 'surface' | number): { mps: number; fromDeg: number } | null;
}

const KMH = 1 / 3.6;
/** Below `CALM` no verdict; a tailwind below `TAIL` is valley flow, no verdict; at or above `STRONG` the launch is off. */
const CALM_MPS = 4 * KMH, TAIL_MPS = 10 * KMH, STRONG_MPS = 25 * KMH;
/** Wind over the crest from behind the launch at this speed puts it in the lee. */
export const ALOFT_M = 750;
const LEE_MPS = 20 * KMH;

/** Sector `index` (0 N, clockwise by 45°) of `sectors` (`Site.wind`): 2 good, 1 possible, 0 neither. */
export const sectorLevel = (sectors: number, index: number): number => sectors >> (2 * index) & 3;
const levelFrom = (sectors: number, fromDeg: number) => sectorLevel(sectors, Math.round((fromDeg % 360 + 360) % 360 / 45) % 8);

/** The launch's fit for its ground wind and the wind `ALOFT_M` above the ground, either null where unknown. */
export function launchFit(site: Pick<Site, 'wind' | 'windEstimated'>, ground: { mps: number; fromDeg: number } | null, aloft: { mps: number; fromDeg: number } | null): LaunchFit {
  const sectors = site.wind;
  if (!sectors || !ground) return FIT_PLAIN;
  if (ground.mps >= STRONG_MPS) return FIT_OFF;
  if (aloft && aloft.mps >= LEE_MPS && levelFrom(sectors, aloft.fromDeg) === 0) return FIT_OFF;
  if (ground.mps < CALM_MPS) return FIT_PLAIN;
  const level = levelFrom(sectors, ground.fromDeg);
  if (level === 0) return ground.mps < TAIL_MPS ? FIT_PLAIN : FIT_OFF;
  return level === 2 && !site.windEstimated ? FIT_ON : FIT_CROSS;
}
