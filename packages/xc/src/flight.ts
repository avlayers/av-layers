import { MINUTE_MS } from '@av/contracts/time';
import { EXTREME_ALOFT_KMH } from '@av/soaring/parameters';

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

// #1774 allows for an unresolved shoreline in a pooled cell. Reserve height over water
// and discount still-air glide range before applying the absolute crossing limit.
export const SHORE_DIAGONALS = 0.55;
const WATER_RESERVE_M = 150, WATER_GLIDE_SHARE = 0.7, MAX_CROSSING_M = 15_000;
export const waterRangeM = (altM: number, glideRatio: number) =>
  Math.min(MAX_CROSSING_M, Math.max(0, altM - WATER_RESERVE_M) * glideRatio * WATER_GLIDE_SHARE);
