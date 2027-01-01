import { HOUR_MS, MINUTE_MS } from '@av/contracts/time';
import { lonNear } from '@av/contracts/geometry';
import { EXTREME_ALOFT_KMH } from '@av/soaring/parameters';
import { solarPosition } from '@av/solar';
import type { XcLattice } from './lattice.ts';

// Shared limits for the reach grid and suggested tasks. See docs/science.md#xc-reach.
/** A segment no longer than this only touches a grid corner. */
export const SPAN_EPSILON_M = 1e-3;
/** Tolerance for a tie between a closed subtriangle and the scored task. */
export const SCORE_EPSILON_M = 1e-3;
export const MIN_CRUISE_CLIMB_MPS = 0.12, MIN_THERMAL_MPS = 0.15, MIN_COURSE_SPEED_MPS = 2;
export const SEVERE_WIND_KMH = EXTREME_ALOFT_KMH;
export const WIND_CODES_PER_MPS = 4, WIND_STEP_MPS = 1 / WIND_CODES_PER_MPS;
export const BELOW_SEA_LAND_M = -0.6;
// Both candidate selection and final scoring penalize crossing a danger area (ADR 0015).
export const DANGER_FACTOR = 0.85;
export const PROBE_BEARINGS_DEG = [0, 45, 90, 135, 180, 225, 270, 315] as const;
export const ROUTE_CLEARANCE_M = 180;
export const MIN_LEG_M = 2500, MIN_TASK_M = 5000;
export const MAX_BASE_DETOUR = 1.05;
export const LATE_START_MS = 30 * MINUTE_MS;
/**
 * Most drift credited for climbs timed as standing still (launch climb-out, climb time past the cruise average), m.
 * Lift, hazards and airspace are read on the turnpoint line, so a pilot is never credited far from it.
 */
export const DRIFT_CAP_M = 3000;
/** `[e, n]` scaled down to at most `limitM` long. */
export function capDrift(e: number, n: number, limitM: number): [number, number] {
  const m = Math.hypot(e, n);
  return m > limitM ? (m > 0 ? [(e * limitM) / m, (n * limitM) / m] : [0, 0]) : [e, n];
}

// #1774 allows for an unresolved shoreline in a pooled cell. Reserve height over water
// and discount still-air glide range before applying the absolute crossing limit.
export const SHORE_DIAGONALS = 0.55;
const WATER_RESERVE_M = 150, WATER_GLIDE_SHARE = 0.7, MAX_CROSSING_M = 15_000;
export const waterRangeM = (altM: number, glideRatio: number) =>
  Math.min(MAX_CROSSING_M, Math.max(0, altM - WATER_RESERVE_M) * glideRatio * WATER_GLIDE_SHARE);

/** Within a minute of sunset: small beside the shortest step of either solver. */
const SUNSET_TOLERANCE_MS = MINUTE_MS;
/** Where flight ends after the last frame: an hour later as the map has always flown it, cut at the run's end (#2323). */
export const afterLastFrameMs = ({ frames, horizonMs }: Pick<XcLattice, 'frames' | 'horizonMs'>): number => {
  const last = frames.at(-1)!.validMs;
  return Math.min(last + HOUR_MS, horizonMs ?? last);
};

/** The run's last frame where the forecast ends there with half an hour of daylight still to come at the point (#2370). */
export const forecastCutMs = (lattice: Pick<XcLattice, 'frames' | 'horizonMs'>, lat: number, lon: number): number | undefined => {
  const last = lattice.frames.at(-1)?.validMs;
  return last !== undefined && afterLastFrameMs(lattice) === last && solarPosition(lat, lon, last + LATE_START_MS).isDaylight ? last : undefined;
};

/**
 * When flight ends at `cell` after its daylight frame `f` (#2075): sunset (`solarPosition().isDaylight`, the lattice's
 * daylight edge) before the next frame, else the next frame, or `afterLastFrameMs` after the last frame. The map and
 * the finder both stop here.
 */
export function cellSunsetMs(lattice: Pick<XcLattice, 'frames' | 'horizonMs' | 'lats' | 'lons'>, f: number, cell: number): number {
  const { frames, lats, lons } = lattice;
  let lo = frames[f]!.validMs,
    hi = f + 1 < frames.length ? frames[f + 1]!.validMs : afterLastFrameMs(lattice);
  if (hi === lo) return lo;
  const lat = lats[cell]!, lon = lonNear(lons[cell]!, 0);
  if (solarPosition(lat, lon, hi).isDaylight) return hi;
  while (hi - lo > SUNSET_TOLERANCE_MS) {
    const mid = 0.5 * (lo + hi);
    if (solarPosition(lat, lon, mid).isDaylight) lo = mid;
    else hi = mid;
  }
  return lo;
}
