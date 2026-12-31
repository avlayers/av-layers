/** Aircraft polars, MacCready speed-to-fly, and crosswind-crabbed ground speed. */
import { KPH_PER_MPS } from '@av/contracts/units';
import { solverTrimKmh } from '@av/contracts/xc-file';
import { DEFAULT_XC_POLAR, MAX_SOLVER_SPEED_KMH, MIN_SOLVER_SPEED_KMH, XC_POLARS, XC_POLAR_SPECS, XC_POLAR_SPEEDS_KMH, type XcPolarId } from '@av/contracts/xc-polars';
import { MIN_COURSE_SPEED_MPS, MIN_CRUISE_CLIMB_MPS } from './flight.ts';

export interface XcWingPolar {
  readonly id: XcPolarId | 'custom';
  readonly trimSpeedKmh: number;
  readonly trimSinkMps: number;
  readonly maxSpeedKmh: number;
  readonly maxSpeedSinkMps: number;
  readonly cruiseCapMps: number;
  readonly glideRatio: number;
  readonly minClearanceM: number;
}

// XC model assumptions introduced with the four presets (#1580).
const THERMAL_CLEARANCE_M = 350;
const CUSTOM_WING = {
  presetToleranceKmh: 0.05, minBracketKmh: 0.1, maxGlideRatio: 14.5, slowMinGlideRatio: 7.2,
  minGlideRatio: 7.5, minSpeedFactor: 1.25, minTrimSinkMps: 0.85, minSinkFactor: 1.35
} as const;
const BAR_START_MPS = 1.1, BAR_SPAN_MPS = 3.2, MAX_BAR_SHARE = 0.65;

const preset = (id: XcPolarId, trimSinkMps: number, glideRatio: number): XcWingPolar => {
  const { trimSpeedKmh, maxSpeedKmh, maxSpeedSinkMps } = XC_POLAR_SPECS[id];
  return {
    id,
    trimSpeedKmh,
    trimSinkMps,
    maxSpeedKmh,
    maxSpeedSinkMps,
    cruiseCapMps: maxSpeedKmh / KPH_PER_MPS,
    glideRatio,
    minClearanceM: THERMAL_CLEARANCE_M
  };
};

export const XC_POLAR_PRESETS: Readonly<Record<XcPolarId, XcWingPolar>> = {
  'pg-club': preset('pg-club', 1.16, 8.6),
  'pg-sport': preset('pg-sport', 1.12, 9.7),
  'pg-comp': preset('pg-comp', 1.06, 11.0),
  'hang-glider': preset('hang-glider', 1.15, 12.1)
};

const ORDERED_PRESETS: readonly XcWingPolar[] = XC_POLARS.map(id => XC_POLAR_PRESETS[id]);

/** Maximum aloft wind speed as a multiple of polar trim airspeed (`1.5×` trim) permitted when relaxing wind-only hazards. */
const ALOFT_WIND_TRIM_MULT = 1.5;

/** Polar-relative aloft wind hard-veto ceiling (m/s). */
export function aloftWindCeilingMps(polar: XcWingPolar): number {
  return (polar.trimSpeedKmh / KPH_PER_MPS) * ALOFT_WIND_TRIM_MULT;
}

/** Fastest preset wing's aloft wind hard-veto ceiling (m/s, `75 km/h` for `hang-glider`). */
export const MAX_ALOFT_WIND_CEILING_MPS = Math.max(...ORDERED_PRESETS.map(aloftWindCeilingMps));

/** Monotonically maps trim or Route Planner speed (`5..85 km/h`) onto an `XcWingPolar`, matching `XC_POLAR_PRESETS` at preset speeds. */
export function wingFromSpeedKmh(speedKmh = XC_POLAR_SPEEDS_KMH[DEFAULT_XC_POLAR]): XcWingPolar {
  const raw = Number.isFinite(speedKmh) ? Math.max(MIN_SOLVER_SPEED_KMH, Math.min(MAX_SOLVER_SPEED_KMH, speedKmh)) : XC_POLAR_SPEEDS_KMH[DEFAULT_XC_POLAR];
  const s = solverTrimKmh(raw);
  for (const p of ORDERED_PRESETS) {
    if (Math.abs(s - p.trimSpeedKmh) < CUSTOM_WING.presetToleranceKmh) return p;
  }
  let lo = ORDERED_PRESETS[0]!, hi = ORDERED_PRESETS.at(-1)!;
  const trimSpeedKmh = Math.round(s * 10) / 10;
  let maxSpeedKmh: number, glideRatio: number, trimSinkMps: number, maxSpeedSinkMps: number;
  if (s < lo.trimSpeedKmh) {
    const scale = s / lo.trimSpeedKmh;
    maxSpeedKmh = Math.round(lo.maxSpeedKmh * scale * 10) / 10;
    glideRatio = Math.max(CUSTOM_WING.slowMinGlideRatio, lo.glideRatio * scale);
    trimSinkMps = lo.trimSinkMps;
    maxSpeedSinkMps = lo.maxSpeedSinkMps;
  } else if (s > hi.trimSpeedKmh) {
    glideRatio = Math.min(CUSTOM_WING.maxGlideRatio, hi.glideRatio + ((s - hi.trimSpeedKmh) / (MAX_SOLVER_SPEED_KMH - hi.trimSpeedKmh)) * (CUSTOM_WING.maxGlideRatio - hi.glideRatio));
    trimSinkMps = trimSpeedKmh / KPH_PER_MPS / glideRatio;
    maxSpeedKmh = Math.round(hi.maxSpeedKmh * (s / hi.trimSpeedKmh) * 10) / 10;
    maxSpeedSinkMps = trimSinkMps * (hi.maxSpeedSinkMps / hi.trimSinkMps);
  } else {
    for (let i = 0; i < ORDERED_PRESETS.length - 1; i++) {
      if (s <= ORDERED_PRESETS[i + 1]!.trimSpeedKmh) {
        lo = ORDERED_PRESETS[i]!;
        hi = ORDERED_PRESETS[i + 1]!;
        break;
      }
    }
    const t = Math.max(0, Math.min(1, (s - lo.trimSpeedKmh) / Math.max(CUSTOM_WING.minBracketKmh, hi.trimSpeedKmh - lo.trimSpeedKmh)));
    const lerp = (a: number, b: number) => a + (b - a) * t;
    maxSpeedKmh = Math.round(Math.max(s * CUSTOM_WING.minSpeedFactor, lerp(lo.maxSpeedKmh, hi.maxSpeedKmh)) * 10) / 10;
    glideRatio = Math.max(CUSTOM_WING.minGlideRatio, Math.min(CUSTOM_WING.maxGlideRatio, lerp(lo.glideRatio, hi.glideRatio)));
    trimSinkMps = Math.max(CUSTOM_WING.minTrimSinkMps, lerp(lo.trimSinkMps, hi.trimSinkMps));
    maxSpeedSinkMps = Math.max(trimSinkMps * CUSTOM_WING.minSinkFactor, lerp(lo.maxSpeedSinkMps, hi.maxSpeedSinkMps));
  }
  return {
    id: 'custom',
    trimSpeedKmh,
    trimSinkMps,
    maxSpeedKmh,
    maxSpeedSinkMps,
    cruiseCapMps: maxSpeedKmh / KPH_PER_MPS,
    glideRatio,
    minClearanceM: THERMAL_CLEARANCE_M
  };
}

export function resolveXcPolar(polar?: XcPolarId, speedKmh?: number): XcWingPolar {
  if (polar && Object.hasOwn(XC_POLAR_PRESETS, polar)) return XC_POLAR_PRESETS[polar];
  return wingFromSpeedKmh(speedKmh);
}

/**
 * MacCready inter-thermal effective airspeed (m/s) combining thermal climb time and speed-bar glide transition,
 * bounded by `polar.cruiseCapMps`.
 */
export function effectiveXcAirspeedMps(polar: XcWingPolar, netClimbMps: number): number {
  if (netClimbMps <= MIN_CRUISE_CLIMB_MPS) return 0;
  const barFrac = Math.min(1, Math.max(0, (netClimbMps - BAR_START_MPS) / BAR_SPAN_MPS));
  const glideAirMps = (polar.trimSpeedKmh + (polar.maxSpeedKmh - polar.trimSpeedKmh) * barFrac * MAX_BAR_SHARE) / KPH_PER_MPS;
  const glideSinkMps = polar.trimSinkMps + (polar.maxSpeedSinkMps - polar.trimSinkMps) * barFrac * barFrac * MAX_BAR_SHARE;
  const raw = (glideAirMps * netClimbMps) / (netClimbMps + glideSinkMps);
  return Math.min(polar.cruiseCapMps, raw);
}

/**
 * Crosswind-compensated ground speed (m/s) along unit course `(courseUx, courseUy)`.
 * Returns 0 when crosswind exceeds airspeed or resulting ground speed falls below `minGroundSpeedMps`.
 */
export function courseGroundSpeedMps(
  airSpeedMps: number,
  windU: number,
  windV: number,
  courseUx: number,
  courseUy: number,
  minGroundSpeedMps = MIN_COURSE_SPEED_MPS
): number {
  const cross = windU * courseUy - windV * courseUx;
  if (Math.abs(cross) >= airSpeedMps) return 0;
  const gs = Math.sqrt(airSpeedMps * airSpeedMps - cross * cross) + windU * courseUx + windV * courseUy;
  return gs >= minGroundSpeedMps ? gs : 0;
}

/** Maximum 10 m surface gust speed (m/s) allowed inside a `windOnlyHazard` cell at launch or final goal landing (`1.5×` trim; `>= 60 km/h` is hard-blocked everywhere). */
export function maxTerminalGustMps(polar: XcWingPolar): number {
  return aloftWindCeilingMps(polar);
}
