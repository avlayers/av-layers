import { LENSCHOW_F_MAX, SINK_RATE_MPS } from '@av/soaring/velocity';

export const KPH_PER_MPS = 3.6;
export const MPH_PER_MPS = 3600 / 1609.344;
export const KNOTS_PER_MPS = 3600 / 1852;
export const DISPLAY_MPH_PER_MPS = 2.2369362921;
export const DISPLAY_KNOTS_PER_MPS = 1.9438444924;
export const CALM_BARB_KNOTS = 2.5;

export type WindSpeedSystem = 'metric' | 'imperial' | 'knots';

export function windSpeedUnitLabel(system: WindSpeedSystem): 'km/h' | 'mph' | 'kt' {
  return system === 'knots' ? 'kt' : system === 'imperial' ? 'mph' : 'km/h';
}

/** Map and point labels truncate the converted display speed. */
export function displayedWindSpeed(speedMps: number, system: WindSpeedSystem): number | null {
  const speed = speedMps * (system === 'knots' ? DISPLAY_KNOTS_PER_MPS : system === 'imperial' ? DISPLAY_MPH_PER_MPS : KPH_PER_MPS);
  return Number.isFinite(speed) && speed >= 0 ? Math.trunc(speed) : null;
}

/** WMO/ICAO wind barbs quantize true knots to the nearest 5 kt, with calm below 2.5 kt. */
export function quantizedBarbSpeed(speedKt: number): number {
  return Number.isFinite(speedKt) && speedKt >= CALM_BARB_KNOTS ? Math.round(speedKt / 5) * 5 : 0;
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
  calmKt: 2.5,
  greenMaxKt: 12.5,
  whiteMaxKt: 17.5,
  yellowMaxKt: 27.5,
  redMaxKt: 47.5,
} as const;

/** A 10 m gust that stands out from the wind it rides on: 4 kt over it from white-tier gusts up, 5 kt below. */
export function gustStandsOut(windKt: number | null, gustKt: number | null): gustKt is number {
  if (windKt === null || gustKt === null || !Number.isFinite(windKt) || !Number.isFinite(gustKt)) return false;
  return gustKt - windKt >= (gustKt >= WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt ? 4 : 5);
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

/**
 * The Windgram's 6-band net-climb scale (modelled updraft minus `SINK_RATE_MPS` glider sink), in m/s:
 * 0.75 / 1.5 / 2.5 / 3.5 / 4.5 m/s ≈ 150 / 295 / 490 / 690 / 885 ft/min.
 */
export const CLIMB_BANDS = [
  { className: 'wg-climb-marginal', minMps: 0, maxMps: 0.75, color: '#3b82c4', label: 'Zero-sink' },
  { className: 'wg-climb-light', minMps: 0.75, maxMps: 1.5, color: '#3ec483', label: 'Light' },
  { className: 'wg-climb-moderate', minMps: 1.5, maxMps: 2.5, color: '#f2c12e', label: 'Moderate' },
  { className: 'wg-climb-good', minMps: 2.5, maxMps: 3.5, color: '#f58220', label: 'Good' },
  { className: 'wg-climb-strong', minMps: 3.5, maxMps: 4.5, color: '#e5484d', label: 'Strong Thermal' },
  { className: 'wg-climb-booming', minMps: 4.5, maxMps: Infinity, color: '#b91c5c', label: 'Booming' },
] as const;

/** The band of the peak net climb the Windgram can draw from a convective velocity w*, or null when that climb is not above zero. */
export function updraftClimbBand(thermalVelocityMps: number | null): (typeof CLIMB_BANDS)[number] | null {
  const net = thermalVelocityMps === null ? NaN : thermalVelocityMps * LENSCHOW_F_MAX - SINK_RATE_MPS;
  return net > 0 ? CLIMB_BANDS.find(band => net < band.maxMps) ?? null : null;
}
