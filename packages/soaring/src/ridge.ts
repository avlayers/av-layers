/** Shared terrain and wind rules for both ridge maps. Method and validation in docs/research/ridge-lift.md. */
import { KPH_PER_MPS } from './velocity.js';

/** Straight-flight sink. */
export const SINK_MPS = 1;
/** Reference height AGL for Ridge upslope wind and speed limits. */
export const RIDGE_WIND_AGL_M = 50;
export const UPPER_WIND_AGL_M = 100;
/** Logarithmic interpolation from the surface wind to the upper wind. */
const SURFACE_WIND_AGL_M = 10;
export const RIDGE_WIND_SHARE = Math.log(RIDGE_WIND_AGL_M / SURFACE_WIND_AGL_M) / Math.log(UPPER_WIND_AGL_M / SURFACE_WIND_AGL_M);
/** V1 hatches wind at 50 m and gusts at 10 m from 36 and 44 km/h respectively (ridge-lift.md). */
export const TOO_STRONG_MPS = 10, TOO_STRONG_GUST_MPS = 44 / KPH_PER_MPS;
/** V2 suppresses lift at the lower cutoffs shipped in #1542. Keep this map policy independent of launch settings. */
export const RIDGE_V2_LIMITS_MPS = { wind: 32 / KPH_PER_MPS, gust: 42 / KPH_PER_MPS } as const;
/** Ground with less local relief reads clear (owner decision 5; `RELIEF_MIN_M` in apps/batch/src/ridge/ridge.py). */
export const RELIEF_MIN_M = 30;
/** Area ruggedness attenuates lift. Only the local 50 m gradient can flag a cliff. */
export const RIX_K = 1, CLIFF_SLOPE = 0.85;
/** Average the last 50 m of a sustained windward face, up to one terrain cell. */
export const FACE_AVERAGE_M = 50;
/** A face must rise or drop enough to clear canopy noise. Only a deeper descent casts a wake. */
export const FACE_SLOPE = 0.18, LEE_MIN_MPS = 15 / KPH_PER_MPS, FACE_HEIGHT_M = 25, WAKE_DROP_M = 45;
export const LEE_CARRY = 5, WAKE_MAX_M = 6_000, DESCENT_M = 2_000, LEE_MAX_M = WAKE_MAX_M + DESCENT_M;

/**
 * Stable air blocks lift up to these 50 m winds, indexed by `STABLE_*` class (@av/contracts/wind-data).
 * Based on bulk Ri 0.05 at the lower edge of slight (0.5 K) and strong (1 K).
 */
export const STABLE_MAX_MPS: readonly number[] = [-1, -1, 5.7, 8.1];
