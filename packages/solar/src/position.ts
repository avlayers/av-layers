/**
 * NOAA-style solar position, horizon crossings, and separable grid daylight approximations.
 *
 * Ported from windgrams/packages/meteorology/src/sun.ts and extended with
 * separable grid ephemeris tables for fast daylight-only forecast derivation.
 */

import {
  DEFAULT_HORIZON_DEG, HORIZON_MAX_RANGE_MS, HORIZON_STEP_MS, CROSSING_TOLERANCE_MS, EXTREMUM_TOLERANCE_MS,
  MIN_AZIMUTH_SIN_ZENITH, MINUTE_MS,
  MINUTES_PER_DAY, MINUTES_PER_DEGREE
} from './parameters.js';
import * as ORBIT from './orbit.js';
import { DEG_TO_RAD, RAD_TO_DEG, clamp, mod, solarHourAngleDeg, solarLatitudeRad } from './geometry.js';

const DAY_MS = MINUTES_PER_DAY * MINUTE_MS;

interface SolarEphemeris {
  readonly declinationDeg: number;
  readonly sinDeclination: number;
  readonly cosDeclination: number;
  readonly equationOfTimeMin: number;
  readonly distanceFactor: number;
  readonly utcMinutes: number;
}

interface SolarPosition {
  readonly elevationDeg: number;
  readonly azimuthDeg: number;
  readonly zenithDeg: number;
  readonly declinationDeg: number;
  readonly equationOfTimeMin: number;
  readonly distanceFactor: number;
  readonly isDaylight: boolean;
}

const toJulianDay = (ms: number): number => ms / DAY_MS + ORBIT.unixEpochJulianDay;

const toJulianCentury = (ms: number): number => (toJulianDay(ms) - ORBIT.j2000JulianDay) / ORBIT.daysPerCentury;

const quadratic = (t: number, terms: readonly [number, number, number]) =>
  terms[0] + t * (terms[1] + terms[2] * t);

/**
 * Computes time-dependent solar ephemeris terms for a UTC timestamp in milliseconds.
 */
export const solarEphemeris = (ms: number): SolarEphemeris => {
  if (!Number.isFinite(ms)) {
    return {
      declinationDeg: NaN,
      sinDeclination: NaN,
      cosDeclination: NaN,
      equationOfTimeMin: NaN,
      distanceFactor: NaN,
      utcMinutes: NaN
    };
  }
  const T = toJulianCentury(ms);

  const geomMeanLongDeg = mod(quadratic(T, ORBIT.meanLongitudeDeg), 360);
  const geomMeanAnomDeg = quadratic(T, ORBIT.meanAnomalyDeg);
  const eccentEarthOrbit = quadratic(T, ORBIT.eccentricity);

  const mRad = geomMeanAnomDeg * DEG_TO_RAD;
  const sunEqOfCtr =
    Math.sin(mRad) * quadratic(T, ORBIT.centreFirstHarmonicDeg) +
    Math.sin(2 * mRad) * (ORBIT.centreSecondHarmonicDeg - ORBIT.centreSecondDriftDeg * T) +
    Math.sin(3 * mRad) * ORBIT.centreThirdHarmonicDeg;

  const sunTrueLongDeg = geomMeanLongDeg + sunEqOfCtr;
  const omegaRad = (ORBIT.nodeLongitudeDeg - ORBIT.nodeDriftDeg * T) * DEG_TO_RAD;
  const sunAppLongDeg = sunTrueLongDeg - ORBIT.aberrationDeg - ORBIT.longitudeCorrectionDeg * Math.sin(omegaRad);

  const obliqSeconds = ORBIT.obliquitySeconds - T * quadratic(T, ORBIT.obliquityDriftSeconds);
  const meanObliqDeg = ORBIT.obliquityDeg + (ORBIT.obliquityMinutes + obliqSeconds / 60) / 60;
  const obliqCorrDeg = meanObliqDeg + ORBIT.obliquityCorrectionDeg * Math.cos(omegaRad);

  const obliqRad = obliqCorrDeg * DEG_TO_RAD;
  const appLongRad = sunAppLongDeg * DEG_TO_RAD;
  const sinDeclination = clamp(Math.sin(obliqRad) * Math.sin(appLongRad), -1, 1);
  const declinationRad = Math.asin(sinDeclination);
  const cosDeclination = Math.cos(declinationRad);

  const y = Math.tan(obliqRad / 2) ** 2;
  const l0Rad = geomMeanLongDeg * DEG_TO_RAD;
  const equationOfTimeMin =
    MINUTES_PER_DEGREE *
    RAD_TO_DEG *
    (y * Math.sin(2 * l0Rad) -
      2 * eccentEarthOrbit * Math.sin(mRad) +
      4 * eccentEarthOrbit * y * Math.sin(mRad) * Math.cos(2 * l0Rad) -
      0.5 * y * y * Math.sin(4 * l0Rad) -
      1.25 * eccentEarthOrbit * eccentEarthOrbit * Math.sin(2 * mRad));

  const trueAnomRad = (geomMeanAnomDeg + sunEqOfCtr) * DEG_TO_RAD;
  const radiusVectorAu =
    (ORBIT.radiusScaleAu * (1 - eccentEarthOrbit * eccentEarthOrbit)) /
    (1 + eccentEarthOrbit * Math.cos(trueAnomRad));

  return {
    declinationDeg: declinationRad * RAD_TO_DEG,
    sinDeclination,
    cosDeclination,
    equationOfTimeMin,
    distanceFactor: 1 / (radiusVectorAu * radiusVectorAu),
    utcMinutes: mod(ms / MINUTE_MS, MINUTES_PER_DAY)
  };
};

export const solarPosition = (
  latDeg: number,
  lonDeg: number,
  ms: number,
  horizonDeg = DEFAULT_HORIZON_DEG
): SolarPosition => {
  if (
    !Number.isFinite(latDeg) ||
    !Number.isFinite(lonDeg) ||
    !Number.isFinite(ms) ||
    !Number.isFinite(horizonDeg)
  ) {
    return {
      elevationDeg: NaN,
      azimuthDeg: NaN,
      zenithDeg: NaN,
      declinationDeg: NaN,
      equationOfTimeMin: NaN,
      distanceFactor: NaN,
      isDaylight: false
    };
  }
  const latRad = solarLatitudeRad(latDeg);
  const ephemeris = solarEphemeris(ms);

  const hourAngleDeg = solarHourAngleDeg(ephemeris.utcMinutes + ephemeris.equationOfTimeMin, lonDeg);
  const hourAngleRad = hourAngleDeg * DEG_TO_RAD;

  const sinLat = Math.sin(latRad);
  const cosLat = Math.cos(latRad);
  const cosZenith = clamp(
    sinLat * ephemeris.sinDeclination +
      cosLat * ephemeris.cosDeclination * Math.cos(hourAngleRad),
    -1,
    1
  );
  const zenithRad = Math.acos(cosZenith);
  const zenithDeg = zenithRad * RAD_TO_DEG;
  const elevationDeg = 90 - zenithDeg;

  const sinZenith = Math.sin(zenithRad);
  let azimuthDeg = 180;
  if (sinZenith > MIN_AZIMUTH_SIN_ZENITH) {
    const cosAzimuth = clamp(
      (sinLat * cosZenith - ephemeris.sinDeclination) / (cosLat * sinZenith),
      -1,
      1
    );
    const baseAzimuth = Math.acos(cosAzimuth) * RAD_TO_DEG;
    azimuthDeg = hourAngleDeg > 0 ? mod(baseAzimuth + 180, 360) : mod(540 - baseAzimuth, 360);
  }

  return {
    elevationDeg,
    azimuthDeg,
    zenithDeg,
    declinationDeg: ephemeris.declinationDeg,
    equationOfTimeMin: ephemeris.equationOfTimeMin,
    distanceFactor: ephemeris.distanceFactor,
    isDaylight: elevationDeg > horizonDeg
  };
};

/**
 * Return both horizon crossings within one local day, with one-second precision.
 */
export function sunriseSunsetInRange(
  latDeg: number,
  lonDeg: number,
  startMs: number,
  endMs: number
): { sunrise: number; sunset: number } | null {
  if (
    ![startMs, endMs, latDeg, lonDeg].every(Number.isFinite) ||
    endMs <= startMs || endMs - startMs > HORIZON_MAX_RANGE_MS ||
    Math.abs(latDeg) > 90 ||
    !Number.isFinite(new Date(startMs).getTime()) ||
    !Number.isFinite(new Date(endMs).getTime())
  ) {
    return null;
  }
  const above = (ms: number) => solarPosition(latDeg, lonDeg, ms).isDaylight;
  const elevation = (ms: number) => solarPosition(latDeg, lonDeg, ms).elevationDeg;
  const refine = (a: number, b: number, rising: boolean) => {
    while (b - a > CROSSING_TOLERANCE_MS) {
      const mid = (a + b) / 2;
      if (above(mid) === rising) b = mid;
      else a = mid;
    }
    return Math.round((a + b) / 2);
  };
  const step = HORIZON_STEP_MS;
  const sample = (time: number) => {
    const { elevationDeg, isDaylight } = solarPosition(latDeg, lonDeg, time);
    return { time, elevation: elevationDeg, isDaylight };
  };
  const samples = [sample(startMs - step), sample(startMs)];
  for (let t = startMs + step; t < endMs; t += step) samples.push(sample(t));
  samples.push(sample(endMs), sample(endMs + step));
  const sampledCount = samples.length;
  for (let i = 1; i < sampledCount - 1; i++) {
    const previous = samples[i - 1]!, current = samples[i]!, next = samples[i + 1]!;
    const maximum = current.elevation >= previous.elevation && current.elevation > next.elevation;
    const minimum = current.elevation <= previous.elevation && current.elevation < next.elevation;
    if (!maximum && !minimum) continue;
    let a = previous.time, b = next.time;
    while (b - a > EXTREMUM_TOLERANCE_MS) {
      const left = a + (b - a) / 3, right = b - (b - a) / 3;
      if ((elevation(left) < elevation(right)) === maximum) a = left;
      else b = right;
    }
    const extremum = (a + b) / 2;
    if (extremum > startMs && extremum < endMs) samples.push(sample(extremum));
  }
  samples.sort((a, b) => a.time - b.time);
  let sunrise: number | null = null;
  let sunset: number | null = null;
  let prev = samples[1]!.isDaylight;
  for (let i = 2; i < samples.length - 1; i++) {
    const now = samples[i]!.isDaylight;
    if (now && !prev && sunrise === null) sunrise = refine(samples[i - 1]!.time, samples[i]!.time, true);
    if (!now && prev) sunset = refine(samples[i - 1]!.time, samples[i]!.time, false);
    prev = now;
  }
  return sunrise !== null && sunset !== null && sunset > sunrise ? { sunrise, sunset } : null;
}

/**
 * Relative clear-sky top-of-atmosphere horizontal solar flux factor (0..~1.03).
 * @internal
 */
export const solarFluxFactor = (latDeg: number, lonDeg: number, ms: number): number => {
  const pos = solarPosition(latDeg, lonDeg, ms);
  if (!Number.isFinite(pos.elevationDeg) || pos.elevationDeg <= 0) {
    return 0;
  }
  return Math.max(0, Math.sin(pos.elevationDeg * DEG_TO_RAD) * pos.distanceFactor);
};
