import { KPH_PER_MPS } from '@av/soaring/velocity';

/** Route Planner and shared links use task averages including climbs. */
export const MIN_SPEED_KMH = 5, DEFAULT_SPEED_KMH = 20, MAX_SPEED_KMH = 80;
export const MAX_TURNPOINTS = 30, MAX_ROUTE_M = 500_000;
export const MIN_LAUNCH_ALT_M = -500, MAX_LAUNCH_ALT_M = 9000;

/** Shared schedules store hundredths of km/h. Solvers round down and links round to nearest. */
export const SPEED_PRECISION = 100;

/** A suggested task carries achieved ground speeds and a stationary climb-out. */
export const MIN_LEG_SPEED_MPS = 0.5, MIN_LEG_SPEED_KMH = MIN_LEG_SPEED_MPS * KPH_PER_MPS;
export const MAX_LEG_SPEED_KMH = 150, MAX_LEGS = 12, MAX_DWELL_SECONDS = 12 * 3600;

/** Wire bounds for the diagnostic attached to an unflyable XC task. */
export const MIN_CEILING_M = -1000, MAX_CEILING_M = 30_000;
export const MIN_FLIGHT_LEVEL = 1, MAX_FLIGHT_LEVEL = 999, MAX_DIAGNOSTIC_WIND_KMH = 500;

/** Subdivide legs so the projected route follows grid curvature in both hazard readers. */
export const PROJECTED_STEP_M = 10_000;
