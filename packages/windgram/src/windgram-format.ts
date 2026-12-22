// Unit conversions and formatting shared by the charts and readouts.

export type { DisplayUnits, UnitSystem } from '@av/client';
import { baseUnitSystem, formatNumber, resolvedClimbUnit, resolvedWindUnit, type DisplayUnits } from '@av/client';
import { FEET_PER_MINUTE_TO_MPS, KNOTS_PER_MPS } from '@av/soaring';
import { compassPoint, displayedGustSpeed, formatPrecipitation, KPH_PER_MPS, MM_PER_INCH, MPH_PER_MPS } from '@av/contracts/units';
import type { SiteForecast } from './internal-meteo.ts';

const METRES_PER_FOOT = 0.3048;
const FEET_PER_METRE = 1 / METRES_PER_FOOT;
export const METRES_PER_THOUSAND_FEET = 1000 * METRES_PER_FOOT;
const FPM_PER_MPS = 1 / FEET_PER_MINUTE_TO_MPS;

export const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));
export const svgNumber = (value: number) => Number(value.toFixed(2));

export const knotsToMps = (knots: number): number => knots / KNOTS_PER_MPS;
export const mpsToKnots = (mps: number): number => mps * KNOTS_PER_MPS;
export const celsiusToFahrenheit = (celsius: number): number => (celsius * 9) / 5 + 32;
export const fahrenheitToCelsius = (fahrenheit: number): number => (fahrenheit - 32) / 1.8;

export const compass16 = (directionDeg: number): string => compassPoint(directionDeg, 16);
/** `SW 225°` style wind-direction label. */
export const compassDegrees = (direction: number) => `${compass16(direction)} ${Math.round(direction) % 360}°`;

export function finiteScalar(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

type QuantitySpec = readonly [scale: number, offset: number, label: string, digits: number];

const LIFT_SPECS = {
  'ft/min': [FPM_PER_MPS, 0, 'ft/min', 0],
  'ft/s': [FEET_PER_METRE, 0, 'ft/s', 1],
  'm/s': [1, 0, 'm/s', 2],
} as const satisfies Record<'m/s' | 'ft/min' | 'ft/s', QuantitySpec>;

const WIND_SPECS = {
  mph: [MPH_PER_MPS, 0, 'mph', 1],
  'km/h': [KPH_PER_MPS, 0, 'km/h', 1],
} as const satisfies Record<'km/h' | 'mph', QuantitySpec>;

const quantityDefinitions = {
  // Inputs remain physical values: metres, kilometres, Celsius, m/s, mm, hPa,
  // and the source windgram lapse gradient in Celsius per 1,000 feet.
  elevation: { imperial: [FEET_PER_METRE, 0, 'ft', 0], metric: [1, 0, 'm', 0] },
  temperature: { imperial: [1.8, 32, '°F', 0], metric: [1, 0, '°C', 0] },
  rainRate: { imperial: [1 / MM_PER_INCH, 0, 'in/h', 2], metric: [1, 0, 'mm/h', 1] },
  precipAmount: { imperial: [1 / MM_PER_INCH, 0, 'in', 2], metric: [1, 0, 'mm', 1] },
  pressure: { imperial: [1 / 33.8638866667, 0, 'inHg', 2], metric: [1, 0, 'hPa', 0] },
  lapseRate: { imperial: [1.8, 0, '°F/1,000 ft', 1], metric: [1000 / METRES_PER_THOUSAND_FEET, 0, '°C/km', 1] },
} as const;

type QuantityKind = keyof typeof quantityDefinitions | 'wind' | 'lift';

function quantitySpec(kind: QuantityKind, units: DisplayUnits): QuantitySpec {
  if (kind === 'lift') return LIFT_SPECS[resolvedClimbUnit(units)];
  if (kind === 'wind') return WIND_SPECS[resolvedWindUnit(units)];
  return quantityDefinitions[kind][baseUnitSystem(units)];
}

export const unitLabel = (kind: QuantityKind, system: DisplayUnits): string => quantitySpec(kind, system)[2];

export function convertQuantity(value: number | null | undefined, kind: QuantityKind, system: DisplayUnits): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  const [scale, offset] = quantitySpec(kind, system);
  return value * scale + offset;
}

const ELEVATION_STEPS = [100, 200, 500, 1000, 2000, 5000] as const;
const ELEVATION_LABEL_GAP = 28;

/** Axis altitude, in display units, on the nearest hundred. */
export function roundedElevationLabel(meters: number, system: DisplayUnits): string {
  const value = convertQuantity(meters, 'elevation', system);
  if (value === null) return '';
  return formatNumber(Math.round(value / 100) * 100, 0);
}

/** Regular height steps that fit the plot, in metres. */
export function elevationTickMeters(floorM: number, topM: number, system: DisplayUnits, plotHeight: number): number[] {
  const floor = convertQuantity(floorM, 'elevation', system);
  const top = convertQuantity(topM, 'elevation', system);
  if (floor === null || top === null || !(top > floor) || !(plotHeight > 0)) return [];
  const room = Math.max(2, Math.floor(plotHeight / ELEVATION_LABEL_GAP));
  const raw = (top - floor) / room;
  const step = ELEVATION_STEPS.find(candidate => candidate >= raw) ?? ELEVATION_STEPS[ELEVATION_STEPS.length - 1];
  const scale = quantitySpec('elevation', system)[0];
  const first = Math.ceil(floor / step) * step;
  const last = Math.floor(top / step) * step;
  const ticks: number[] = [];
  for (let index = 0; index <= Math.round((last - first) / step); index++) {
    const value = first + index * step;
    if (value > floor && value < top) ticks.push(value / scale);
  }
  return ticks;
}

/** An outlook hour's climb: on 0.5 m/s, 100 ft/min, or 2 ft/s, never -0. */
export function outlookClimbMps(mps: number, system: DisplayUnits): number {
  const climb = resolvedClimbUnit(system);
  const perStep = climb === 'ft/min' ? FPM_PER_MPS / 100 : climb === 'ft/s' ? FEET_PER_METRE / 2 : 2;
  return Math.round(mps * perStep) / perStep + 0;
}

/** An outlook hour's height step: 250 m, or 1,000 ft. */
export const outlookStepM = (system: DisplayUnits) => baseUnitSystem(system) === 'metric' ? 250 : 1000 * METRES_PER_FOOT;

/** An outlook hour's height: on 250 m or 1,000 ft; `floor` keeps a clearance from growing. */
export function outlookHeightM(metres: number, system: DisplayUnits, floor = false): number {
  const step = outlookStepM(system);
  return (floor ? Math.floor : Math.round)(metres / step) * step + 0;
}

/** Signed climb rate: ft/min rounded to 5, or m/s / ft/s to one decimal. */
export function formatClimbRate(mps: number, system: DisplayUnits): string {
  const sign = mps < 0 ? '-' : '+';
  const climb = resolvedClimbUnit(system);
  const value = climb === 'ft/min'
    ? Math.round(Math.abs(mps) * FPM_PER_MPS / 5) * 5
    : climb === 'ft/s'
      ? Math.round(Math.abs(mps) * FEET_PER_METRE * 10) / 10
      : Math.round(Math.abs(mps) * 10) / 10;
  const digits = climb === 'ft/min' ? 0 : 1;
  return `${value > 0 ? sign : ''}${formatNumber(value, digits)} ${unitLabel('lift', system)}`;
}

export function formatQuantity(value: number | null | undefined, kind: QuantityKind, digits: number | undefined, system: DisplayUnits): string {
  if (value != null && Number.isFinite(value) && digits === undefined && (kind === 'rainRate' || kind === 'precipAmount')) {
    return `${formatPrecipitation(value, system)} ${unitLabel(kind, system)}`;
  }
  const converted = convertQuantity(value, kind, system);
  if (converted === null) return '—';
  const precision = digits ?? quantitySpec(kind, system)[3];
  return `${formatNumber(converted, precision)} ${unitLabel(kind, system)}`;
}

/** A 10 m gust reads at least the mean wind, like the point card. */
export function surfaceGustMps(gust: number | null, wind: number | null): number | null {
  return gust === null ? null : Math.max(gust, wind ?? 0);
}

export function formatGust(gustMps: number | null, system: DisplayUnits): string {
  const gust = gustMps === null ? null : displayedGustSpeed(gustMps, system);
  return gust === null ? '—' : `${formatNumber(gust)} ${unitLabel('wind', system)}`;
}

/** Noun for a surface gust reading from the document's declaration; defaults to "gust". */
export function gustNoun(semantics: SiteForecast['semantics']['gust']): string {
  if (semantics === 'hourMax') return 'hour-max gust';
  if (semantics === 'instant') return 'gust sample';
  return 'gust';
}

/** The hourly climb row: one decimal in m/s or ft/s only when not whole (`2.5`, `1`), whole ft/min grouped (`1,020`). */
export function compactLift(value: number, system: DisplayUnits): string {
  const rounded = resolvedClimbUnit(system) === 'ft/min' ? Math.round(value) : Math.round(value * 10) / 10;
  return formatNumber(rounded, Number.isInteger(rounded) ? 0 : 1);
}

/** Compact hour span string (`1`, `3`, `1.5`) for interval labels. */
function formatWindowHours(hours: number): string {
  const rounded = Math.round(hours * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/** Precipitation interval summary (`windowTag` and total amount) when a positive interval length is known. */
export function precipIntervalDetail(
  rateMmHr: number,
  windowH: number | null | undefined,
  outlook: boolean | undefined,
  system: DisplayUnits,
): { readonly hoursText: string; readonly windowTag: string; readonly compactWindow: string; readonly totalText: string } | null {
  if (windowH == null || !Number.isFinite(windowH) || windowH <= 0) return null;
  const hoursText = formatWindowHours(windowH);
  const isOutlookMean = windowH > 1 && Boolean(outlook);
  return {
    hoursText,
    windowTag: isOutlookMean ? `${hoursText}h outlook mean` : `${hoursText}h mean`,
    compactWindow: isOutlookMean ? `${hoursText}h outlook` : `${hoursText}h`,
    totalText: formatQuantity(rateMmHr * windowH, 'precipAmount', undefined, system),
  };
}
