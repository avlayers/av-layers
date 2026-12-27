import { signal } from '@preact/signals';

export { ALOFT_M, FIT_CROSS, FIT_OFF, FIT_ON, FIT_PLAIN, GUST_CROSS_KMH, GUST_OFF_KMH, launchFit, leeSide, ROUGH_MPS, sectorLevel, STRONG_MPS, tailWind, type LaunchFit } from '@av/client/launch-fit';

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
