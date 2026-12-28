/** Aircraft polars, MacCready speed-to-fly, and crosswind-crabbed ground speed. */
import { DEFAULT_XC_POLAR } from '@av/contracts/layers';
import { XC_POLAR_SPEEDS_KMH, type XcPolarId } from '@av/contracts/xc-file';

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

export const XC_POLAR_PRESETS: Readonly<Record<XcPolarId, XcWingPolar>> = {
  'pg-club': {
    id: 'pg-club', trimSpeedKmh: XC_POLAR_SPEEDS_KMH['pg-club'], trimSinkMps: 1.16,
    maxSpeedKmh: 47, maxSpeedSinkMps: 2.05, cruiseCapMps: 47 / 3.6, glideRatio: 8.6, minClearanceM: 350
  },
  'pg-sport': {
    id: 'pg-sport', trimSpeedKmh: XC_POLAR_SPEEDS_KMH['pg-sport'], trimSinkMps: 1.12,
    maxSpeedKmh: 53, maxSpeedSinkMps: 2.1, cruiseCapMps: 53 / 3.6, glideRatio: 9.7, minClearanceM: 350
  },
  'pg-comp': {
    id: 'pg-comp', trimSpeedKmh: XC_POLAR_SPEEDS_KMH['pg-comp'], trimSinkMps: 1.06,
    maxSpeedKmh: 60, maxSpeedSinkMps: 2.2, cruiseCapMps: 60 / 3.6, glideRatio: 11.0, minClearanceM: 350
  },
  'hang-glider': {
    id: 'hang-glider', trimSpeedKmh: XC_POLAR_SPEEDS_KMH['hang-glider'], trimSinkMps: 1.15,
    maxSpeedKmh: 82, maxSpeedSinkMps: 2.85, cruiseCapMps: 82 / 3.6, glideRatio: 12.1, minClearanceM: 350
  }
};

const ORDERED_PRESETS: readonly XcWingPolar[] = [
  XC_POLAR_PRESETS['pg-club'],
  XC_POLAR_PRESETS['pg-sport'],
  XC_POLAR_PRESETS['pg-comp'],
  XC_POLAR_PRESETS['hang-glider']
];

/**
 * Monotonically maps a trim airspeed (`30..85 km/h`) or Route Planner task speed (`5..29 km/h` mapped smoothly into
 * `32..39 km/h` wing trim without capping upwind penetration below wing airspeed) onto an `XcWingPolar`.
 * Matches `XC_POLAR_PRESETS[id]` identically at `XC_POLAR_SPEEDS_KMH[id]` (`36, 39, 42, 50 km/h`).
 */
export function wingFromSpeedKmh(speedKmh = XC_POLAR_SPEEDS_KMH[DEFAULT_XC_POLAR]): XcWingPolar {
  const raw = Number.isFinite(speedKmh) ? Math.max(5, Math.min(85, speedKmh)) : XC_POLAR_SPEEDS_KMH[DEFAULT_XC_POLAR];
  // Route Planner speeds below 36 km/h represent achieved XC task averages (e.g. 20 km/h default -> 35.2 km/h PG trim);
  // map continuously into 34.5..36.0 km/h wing trim so penetration stays physical and strictly monotonic across 5..85 km/h.
  const s = raw < 36 ? 34.5 + ((raw - 5) / 31) * 1.5 : raw;
  for (const p of ORDERED_PRESETS) {
    if (Math.abs(s - p.trimSpeedKmh) < 0.05) return p;
  }
  let lo = ORDERED_PRESETS[0]!, hi = ORDERED_PRESETS.at(-1)!;
  const trimSpeedKmh = Math.round(s * 10) / 10;
  let maxSpeedKmh: number, glideRatio: number, trimSinkMps: number, maxSpeedSinkMps: number;
  if (s < lo.trimSpeedKmh) {
    const scale = s / lo.trimSpeedKmh;
    maxSpeedKmh = Math.round(lo.maxSpeedKmh * scale * 10) / 10;
    glideRatio = Math.max(7.2, lo.glideRatio * scale);
    trimSinkMps = lo.trimSinkMps;
    maxSpeedSinkMps = lo.maxSpeedSinkMps;
  } else if (s > hi.trimSpeedKmh) {
    glideRatio = Math.min(14.5, hi.glideRatio + ((s - hi.trimSpeedKmh) / (85 - hi.trimSpeedKmh)) * (14.5 - hi.glideRatio));
    trimSinkMps = trimSpeedKmh / 3.6 / glideRatio;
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
    const t = Math.max(0, Math.min(1, (s - lo.trimSpeedKmh) / Math.max(0.1, hi.trimSpeedKmh - lo.trimSpeedKmh)));
    const lerp = (a: number, b: number) => a + (b - a) * t;
    maxSpeedKmh = Math.round(Math.max(s * 1.25, lerp(lo.maxSpeedKmh, hi.maxSpeedKmh)) * 10) / 10;
    glideRatio = Math.max(7.5, Math.min(14.5, lerp(lo.glideRatio, hi.glideRatio)));
    trimSinkMps = Math.max(0.85, lerp(lo.trimSinkMps, hi.trimSinkMps));
    maxSpeedSinkMps = Math.max(trimSinkMps * 1.35, lerp(lo.maxSpeedSinkMps, hi.maxSpeedSinkMps));
  }
  return {
    id: 'custom',
    trimSpeedKmh,
    trimSinkMps,
    maxSpeedKmh,
    maxSpeedSinkMps,
    cruiseCapMps: maxSpeedKmh / 3.6,
    glideRatio,
    minClearanceM: 350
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
  if (netClimbMps <= 0.12) return 0;
  const barFrac = Math.min(1, Math.max(0, (netClimbMps - 1.1) / 3.2));
  const glideAirMps = (polar.trimSpeedKmh + (polar.maxSpeedKmh - polar.trimSpeedKmh) * barFrac * 0.65) / 3.6;
  const glideSinkMps = polar.trimSinkMps + (polar.maxSpeedSinkMps - polar.trimSinkMps) * barFrac * barFrac * 0.65;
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
  minGroundSpeedMps = 2.0
): number {
  const cross = windU * courseUy - windV * courseUx;
  if (Math.abs(cross) >= airSpeedMps) return 0;
  const gs = Math.sqrt(airSpeedMps * airSpeedMps - cross * cross) + windU * courseUx + windV * courseUy;
  return gs >= minGroundSpeedMps ? gs : 0;
}
