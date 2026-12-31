/** Refraction plus solar radius put the sun's centre below the horizon at apparent sunrise and sunset. */
export const DEFAULT_HORIZON_DEG = -0.833;
export const MINUTE_MS = 60_000;
export const MINUTES_PER_DAY = 24 * 60;
export const MINUTES_PER_DEGREE = MINUTES_PER_DAY / 360;

/** Avoid the singular azimuth at a pole or directly overhead. Both grid and point use this latitude bound. */
export const LATITUDE_LIMIT_DEG = 89.999;
export const MIN_AZIMUTH_SIN_ZENITH = 1e-7;

/** Windgrams brackets crossings every ten minutes, then checks for polar grazes between samples. */
export const HORIZON_MAX_RANGE_MS = 26 * 60 * MINUTE_MS;
export const HORIZON_STEP_MS = 10 * MINUTE_MS;
export const CROSSING_TOLERANCE_MS = 1000;
export const EXTREMUM_TOLERANCE_MS = 100;
