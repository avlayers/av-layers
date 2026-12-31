/** Refraction plus solar radius put the sun's centre below the horizon at apparent sunrise and sunset. */
export const DEFAULT_HORIZON_DEG = -0.833;
export const MINUTE_MS = 60_000;
export const MINUTES_PER_DAY = 24 * 60;
export const MINUTES_PER_DEGREE = MINUTES_PER_DAY / 360;

/** Avoid the singular azimuth at a pole or directly overhead. Both grid and point use this latitude bound. */
export const LATITUDE_LIMIT_DEG = 89.999;
export const MIN_AZIMUTH_SIN_ZENITH = 1e-7;

/** NOAA solar calculator (Meeus), via Windgrams sun.ts pinned in packages/forecast/provenance.json.
 * https://gml.noaa.gov/grad/solcalc/calcdetails.html
 * T counts Julian centuries from J2000. Polynomial terms run from constant to quadratic. */
export const SOLAR_ORBIT = {
  unixEpochJulianDay: 2_440_587.5,
  j2000JulianDay: 2_451_545,
  daysPerCentury: 36_525,
  meanLongitudeDeg: [280.46646, 36_000.76983, 0.0003032],
  meanAnomalyDeg: [357.52911, 35_999.05029, -0.0001537],
  eccentricity: [0.016708634, -0.000042037, -0.0000001267],
  centreFirstHarmonicDeg: [1.914602, -0.004817, -0.000014],
  centreSecondHarmonicDeg: 0.019993,
  centreSecondDriftDeg: 0.000101,
  centreThirdHarmonicDeg: 0.000289,
  nodeLongitudeDeg: 125.04,
  nodeDriftDeg: 1934.136,
  aberrationDeg: 0.00569,
  longitudeCorrectionDeg: 0.00478,
  obliquityDeg: 23,
  obliquityMinutes: 26,
  obliquitySeconds: 21.448,
  obliquityDriftSeconds: [46.815, 0.00059, -0.001813],
  obliquityCorrectionDeg: 0.00256,
  radiusScaleAu: 1.000001018
} as const;

/** Windgrams brackets crossings every ten minutes, then checks for polar grazes between samples. */
export const HORIZON_SEARCH = {
  maxRangeMs: 26 * 60 * MINUTE_MS,
  stepMs: 10 * MINUTE_MS,
  crossingToleranceMs: 1000,
  extremumToleranceMs: 100
} as const;
