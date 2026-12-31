import { KPH_PER_MPS, METRES_PER_FOOT, KNOTS_PER_MPS, LENSCHOW_F_MAX, LENSCHOW_PEAK_ZETA, lenschowNormalizedUpdraft, SINK_RATE_MPS, usableLiftDepthM } from '@av/soaring/velocity';
import { CLOUD_SUPPORT_MASK } from './layers.js';

export { KNOTS_PER_MPS, KPH_PER_MPS, METRES_PER_FOOT };
/** International mile (NIST SP 811, Appendix B.8). */
export const METRES_PER_MILE = 1609.344;
export const MPH_PER_MPS = 3600 / METRES_PER_MILE;
/** Keep the display precision used at rounding boundaries. Wind barbs use KNOTS_PER_MPS. */
export const DISPLAY_KNOTS_PER_MPS = 1.9438444924;
export const MM_PER_INCH = 25.4;
export const FAHRENHEIT_PER_CELSIUS = 1.8, FREEZING_F = 32;

const CLEARANCE_STEP_M = { imperial: 100 * METRES_PER_FOOT, metric: 50 } as const;
const STEP_EPSILON = 1e-9;
const GUST_ROUNDING_EPSILON = 1e-6;
const BARB_STEP_KT = 5;
const GUST_MARGIN_KT = { belowYellow: 5, yellowAndAbove: 4 } as const;

export type UnitSystem = 'metric' | 'imperial';
export type ClimbUnit = 'm/s' | 'ft/min';
export type WindSpeedUnit = 'km/h' | 'mph';

export interface UnitPreferences {
  readonly system: UnitSystem;
  readonly climb?: ClimbUnit;
  readonly wind?: WindSpeedUnit;
}

/** A base unit system (`'metric' | 'imperial'`) or mixed per-quantity preferences. */
export type DisplayUnits = UnitSystem | UnitPreferences;

export function baseUnitSystem(units: DisplayUnits): UnitSystem {
  return typeof units === 'string' ? units : units.system;
}

export function resolvedClimbUnit(units: DisplayUnits): ClimbUnit {
  if (typeof units !== 'string' && units.climb) return units.climb;
  return baseUnitSystem(units) === 'imperial' ? 'ft/min' : 'm/s';
}

export function resolvedWindUnit(units: DisplayUnits): WindSpeedUnit {
  if (typeof units !== 'string' && units.wind) return units.wind;
  return baseUnitSystem(units) === 'imperial' ? 'mph' : 'km/h';
}

export function sameDisplayUnits(a: DisplayUnits, b: DisplayUnits): boolean {
  return baseUnitSystem(a) === baseUnitSystem(b)
    && resolvedClimbUnit(a) === resolvedClimbUnit(b)
    && resolvedWindUnit(a) === resolvedWindUnit(b);
}

/** Stable cache key for any `DisplayUnits` combination. */
export function unitsKey(units: DisplayUnits): string {
  return `${baseUnitSystem(units)}:${resolvedClimbUnit(units)}:${resolvedWindUnit(units)}`;
}

/** A precipitation amount or rate, without units. Keep a positive trace distinct from zero. */
export function formatPrecipitation(mm: number, units: DisplayUnits): string {
  const imperial = baseUnitSystem(units) === 'imperial';
  const text = imperial ? (mm / MM_PER_INCH).toFixed(2) : mm.toFixed(1);
  return mm > 0 && Number(text) === 0 ? imperial ? '<0.01' : '<0.1' : text;
}

/**
 * A ground clearance as shown, in metres: rounded down to 50 m or 100 ft, so the figure never overstates the room.
 * A ceiling under the ground stays negative.
 */
export function shownClearanceM(clearanceM: number, units: DisplayUnits): number {
  const step = CLEARANCE_STEP_M[baseUnitSystem(units)];
  // The nudge keeps an exact multiple of the step (304.8 m is 1,000 ft) on its own figure.
  return Math.floor(clearanceM / step + STEP_EPSILON) * step;
}

export function windSpeedUnitLabel(units: DisplayUnits): WindSpeedUnit {
  return resolvedWindUnit(units);
}

const displaySpeed = (speedMps: number, units: DisplayUnits): number => speedMps * (resolvedWindUnit(units) === 'mph' ? MPH_PER_MPS : KPH_PER_MPS);
/** Map and point labels round the converted display speed. */
export function displayedWindSpeed(speedMps: number, units: DisplayUnits): number | null {
  const speed = displaySpeed(speedMps, units);
  return Number.isFinite(speed) && speed >= 0 ? Math.round(speed) : null;
}
/** A gust rounds up, so it never reads below the gust that judged it. */
export function displayedGustSpeed(speedMps: number, units: DisplayUnits): number | null {
  const speed = displaySpeed(speedMps, units);
  return Number.isFinite(speed) && speed >= 0 ? Math.max(0, Math.ceil(speed - GUST_ROUNDING_EPSILON)) : null;
}

/** WMO/ICAO wind barbs quantize true knots to the nearest 5 kt, with calm below 2.5 kt. */
export function quantizedBarbSpeed(speedKt: number): number {
  return Number.isFinite(speedKt) && speedKt >= WIND_SPEED_KNOT_THRESHOLDS.calmKt ? Math.round(speedKt / BARB_STEP_KT) * BARB_STEP_KT : 0;
}

const COMPASS_16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'] as const;

/** The compass point nearest `directionDeg`, from 8 points (N, NE, …) or 16 (N, NNE, …). */
export function compassPoint(directionDeg: number, points: 8 | 16 = 8): string {
  const step = 16 / points, index = ((Math.round(directionDeg / (22.5 * step)) % points) + points) % points;
  return COMPASS_16[index * step]!;
}

export type ParagliderWindLevel = 'missing' | 'calm' | 'ok' | 'moderate' | 'caution' | 'danger' | 'pennant';

/**
 * WMO 5-knot rounding boundaries (`2.5 + 5n` kt) shared by Windgram barbs, its hover tile, the point card and
 * the map reticle, so each barb glyph maps to one colour at every height.
 */
export const WIND_SPEED_KNOT_THRESHOLDS = {
  calmKt: BARB_STEP_KT / 2,
  greenMaxKt: 12.5,
  whiteMaxKt: 17.5,
  yellowMaxKt: 27.5,
  redMaxKt: 47.5,
} as const;

/** A 10 m gust that stands out from the wind it rides on: 4 kt over it from yellow-tier gusts up, 5 kt below. */
export function gustStandsOut(windKt: number | null, gustKt: number | null): boolean {
  if (windKt === null || gustKt === null || !Number.isFinite(windKt) || !Number.isFinite(gustKt)) return false;
  return gustKt - windKt >= (gustKt >= WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt ? GUST_MARGIN_KT.yellowAndAbove : GUST_MARGIN_KT.belowYellow);
}

/** Wind-barb speed colour (knots to hex): green to 10 kt, white 15 kt, yellow 20–25 kt, coral 30–45 kt, magenta pennant. */
export function windBarbSpeedColor(speedKt: number): string {
  if (speedKt < WIND_SPEED_KNOT_THRESHOLDS.greenMaxKt) return '#78ff78';
  if (speedKt < WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt) return '#ffffff';
  if (speedKt < WIND_SPEED_KNOT_THRESHOLDS.yellowMaxKt) return '#fde047';
  if (speedKt < WIND_SPEED_KNOT_THRESHOLDS.redMaxKt) return '#fca5a5';
  return '#e879f9';
}

/** The wind-barb tier of a speed (<2.5 calm, <12.5 ok, <17.5 moderate, <27.5 caution, <47.5 danger, else pennant, in knots). */
export function classifyParagliderWind(speedMps: number | null): ParagliderWindLevel {
  if (speedMps === null || !Number.isFinite(speedMps)) return 'missing';
  const kt = speedMps * KNOTS_PER_MPS;
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.calmKt) return 'calm';
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.greenMaxKt) return 'ok';
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt) return 'moderate';
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.yellowMaxKt) return 'caution';
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.redMaxKt) return 'danger';
  return 'pennant';
}

/** Net-climb band boundaries (m/s). Sky has its own lower limit for showing marginal lift. */
export const CLIMB_THRESHOLDS = { light: 0.75, moderate: 1.5, good: 2.5, strong: 3.5, booming: 4.5 } as const;

/**
 * The Windgram's 6-band net-climb scale (modelled updraft minus `SINK_RATE_MPS` glider sink), in m/s:
 * 0.75 / 1.5 / 2.5 / 3.5 / 4.5 m/s ≈ 150 / 295 / 490 / 690 / 885 ft/min.
 */
export const CLIMB_BANDS = /* @__PURE__ */ (() => [
  { className: 'wg-climb-marginal', minMps: 0, maxMps: CLIMB_THRESHOLDS.light, color: '#3b82c4', label: 'Zero-sink' },
  { className: 'wg-climb-light', minMps: CLIMB_THRESHOLDS.light, maxMps: CLIMB_THRESHOLDS.moderate, color: '#3ec483', label: 'Light' },
  { className: 'wg-climb-moderate', minMps: CLIMB_THRESHOLDS.moderate, maxMps: CLIMB_THRESHOLDS.good, color: '#f2c12e', label: 'Moderate' },
  { className: 'wg-climb-good', minMps: CLIMB_THRESHOLDS.good, maxMps: CLIMB_THRESHOLDS.strong, color: '#f58220', label: 'Good' },
  { className: 'wg-climb-strong', minMps: CLIMB_THRESHOLDS.strong, maxMps: CLIMB_THRESHOLDS.booming, color: '#e5484d', label: 'Strong Thermal' },
  { className: 'wg-climb-booming', minMps: CLIMB_THRESHOLDS.booming, maxMps: Infinity, color: '#b91c5c', label: 'Booming' },
] as const)();

/**
 * Peak net climb from a convective velocity w*, in m/s: the Windgram's peak updraft (w*·`LENSCHOW_F_MAX`) less
 * `SINK_RATE_MPS`; null when it is not above zero. The map Climb layer shows it.
 */
export function peakNetClimbMps(thermalVelocityMps: number | null): number | null {
  const net = thermalVelocityMps === null ? NaN : thermalVelocityMps * LENSCHOW_F_MAX - SINK_RATE_MPS;
  return net > 0 ? net : null;
}

/**
 * Peak net climb (m/s) reachable below `cloudBaseM` in a column with dry usable lift `liftMslM` / `liftAglM`
 * and convective velocity `thermalVelocityMps`; null at or below zero or when cloud base leaves no climbable
 * subcloud depth. Falls back to `peakNetClimbMps` when ground datum (`liftMslM` and `liftAglM`) is incomplete.
 */
export function cappedPeakNetClimbMps(
  thermalVelocityMps: number | null,
  liftMslM: number | null,
  liftAglM: number | null,
  cloudBaseM: number | null,
): number | null {
  const dryPeak = peakNetClimbMps(thermalVelocityMps);
  if (dryPeak === null) return null;
  if (liftAglM !== null && (!Number.isFinite(liftAglM) || liftAglM <= 0)) return null;
  if (liftMslM === null || liftAglM === null || !Number.isFinite(liftMslM)) return dryPeak;
  const ceiling = pilotCeiling(liftMslM, cloudBaseM);
  if (!ceiling || !ceiling.cloudBase) return dryPeak;
  const accessibleDepthM = liftAglM - (liftMslM - ceiling.m);
  if (accessibleDepthM <= 0) return null;
  const unitCrit = usableLiftDepthM(1, thermalVelocityMps!);
  const convectiveDepthM = unitCrit !== null && unitCrit > 0 ? liftAglM / unitCrit : liftAglM;
  if (!(convectiveDepthM > 0)) return null;
  const peakZeta = Math.min(LENSCHOW_PEAK_ZETA, accessibleDepthM / convectiveDepthM);
  const net = thermalVelocityMps! * lenschowNormalizedUpdraft(peakZeta) - SINK_RATE_MPS;
  return net > 0 ? net : null;
}

/** The w* whose peak net climb is `netMps`: where the map's net-climb ramp sits on the published w* field. */
export const thermalVelocityForNetClimb = (netMps: number): number => (netMps + SINK_RATE_MPS) / LENSCHOW_F_MAX;

/** The Windgram band of a net climb, or null when it is not above zero. */
export function climbBandForNet(netMps: number | null): (typeof CLIMB_BANDS)[number] | null {
  return netMps !== null && netMps > 0 ? CLIMB_BANDS.find(band => netMps < band.maxMps) ?? null : null;
}

/** The band of the peak net climb the Windgram can draw from a convective velocity w*, or null when that climb is not above zero. */
export const updraftClimbBand = (thermalVelocityMps: number | null): (typeof CLIMB_BANDS)[number] | null =>
  climbBandForNet(peakNetClimbMps(thermalVelocityMps));

/** Cloud base, m MSL: the surface LCL where the column's support bits say it makes cumulus, spreads out or is cloud-capped; else null. */
export const cloudBaseM = (lclMslM: number | null, support: number): number | null => support & CLOUD_SUPPORT_MASK ? lclMslM : null;

/**
 * The pilot ceiling, m MSL: the top of usable lift held under cloud base, and whether cloud base sets it; null
 * without lift. The point card, compare and route all show it.
 */
export function pilotCeiling(liftMslM: number | null, baseM: number | null): { readonly m: number; readonly cloudBase: boolean } | null {
  if (liftMslM === null) return null;
  return baseM !== null && baseM < liftMslM ? { m: baseM, cloudBase: true } : { m: liftMslM, cloudBase: false };
}
