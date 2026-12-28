import { baseUnitSystem, formatNumber, type DisplayUnits } from '@av/client';
import type { WindReference } from '@av/client/wind';
import { METRES_PER_FOOT } from '@av/contracts/units';
import { WIND_HEIGHTS, WIND_MSL_HEIGHTS } from '@av/contracts/wind-data';

export type { WindReference };
export type WindStyle = 'trails' | 'barbs' | 'hybrid';
export type WindHeight = 'surface' | number | 'lift';
type WindUnits = DisplayUnits;
export type WindStatus = 'ready' | 'loading' | 'unavailable' | 'below-terrain';

export interface WindControlState {
  readonly style: WindStyle;
  readonly visible: boolean;
  readonly paused: boolean;
  readonly height: WindHeight;
}

const WIND_STYLES: readonly WindStyle[] = ['trails', 'barbs', 'hybrid'];
export const windStopsFor = (reference: WindReference = 'agl'): readonly number[] =>
  reference === 'msl' ? WIND_MSL_HEIGHTS : WIND_HEIGHTS;
/** Labelled major tick indices for each ladder; every imperial label stays <= 4 characters beside the wind column's ladder. */
export const windLabelledTicks = (reference: WindReference = 'agl'): readonly number[] =>
  reference === 'msl' ? [0, 4, 8, 11] : [0, 2, 5, 9];
export const WIND_STYLE_LABELS: Record<WindStyle, string> = {
  trails: 'White trails', barbs: 'WMO barbs', hybrid: 'Flow and sparse barbs'
};
export const WIND_STATUS_LABELS: Record<WindStatus, string> = {
  ready: '', loading: 'Loading wind', unavailable: 'Wind unavailable', 'below-terrain': 'Below terrain'
};
export const WIND_STORAGE_KEY = 'av.wind-controls.v1';

const isWindStyle = (value: unknown): value is WindStyle => WIND_STYLES.includes(value as WindStyle);
const isWindReference = (value: unknown): value is WindReference => value === 'agl' || value === 'msl';

function snapWindHeight(value: unknown, reference: WindReference = 'agl'): number | undefined {
  const stops = windStopsFor(reference);
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? stops.reduce((best, stop) => Math.abs(stop - value) < Math.abs(best - value) ? stop : best)
    : undefined;
}

/** True when an MSL wind stop lies at or below `groundM` (m MSL). Absent or non-finite ground leaves every stop above ground. */
export const isMslStopBelowGround = (stop: number, groundM: number | null | undefined): boolean =>
  groundM != null && Number.isFinite(groundM) && stop <= groundM;

/** Lowest MSL stop strictly above `groundM` (m MSL), or `undefined` when every stop lies at or below terrain. */
export function lowestAboveGroundMslStop(groundM: number | null | undefined): number | undefined {
  return WIND_MSL_HEIGHTS.find(stop => !isMslStopBelowGround(stop, groundM));
}

/**
 * Translates a numeric wind stop across `from -> to` using local `groundM` (m MSL) when available,
 * choosing the nearest MSL stop strictly above `groundM` so toggling `AGL -> MSL` over high terrain stays in open air.
 */
export function translateWindHeight(height: WindHeight, from: WindReference, to: WindReference, groundM?: number | null): WindHeight {
  if (from === to || typeof height !== 'number') return height;
  if (groundM != null && Number.isFinite(groundM)) {
    if (to === 'msl') {
      const target = groundM + height, above = WIND_MSL_HEIGHTS.filter(stop => stop > groundM);
      const pool = above.length ? above : [WIND_MSL_HEIGHTS.at(-1)!];
      return pool.reduce((best, stop) => Math.abs(stop - target) < Math.abs(best - target) ? stop : best);
    }
    return snapWindHeight(Math.max(WIND_HEIGHTS[0], height - groundM), 'agl')!;
  }
  return snapWindHeight(height, to) ?? windStopsFor(to)[0]!;
}

function windHeightFromStorage(value: unknown, reference: WindReference = 'agl'): WindHeight | undefined {
  return value === 'surface' || value === 'lift' ? value : snapWindHeight(value, reference);
}

export interface StoredWindPreferences {
  readonly style?: WindStyle;
  readonly visible?: boolean;
  readonly height?: WindHeight;
  readonly fixedHeight?: number;
  readonly fixedMslHeight?: number;
  readonly reference?: WindReference;
}

export function parseWindPreferences(raw: string | null, reference?: WindReference): StoredWindPreferences | null {
  try {
    const parsed = JSON.parse(raw ?? '') as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    const savedRef = isWindReference(parsed.reference) ? parsed.reference : 'agl';
    const ref = reference ?? savedRef;
    const fixedHeight = snapWindHeight(parsed.fixedHeight, 'agl');
    const fixedMslHeight = snapWindHeight(parsed.fixedMslHeight, 'msl');
    const height = parsed.height === 'surface' || parsed.height === 'lift' || ref === savedRef
      ? windHeightFromStorage(parsed.height, ref)
      : (ref === 'msl' ? fixedMslHeight : fixedHeight);
    return {
      style: isWindStyle(parsed.style) ? parsed.style : undefined,
      visible: typeof parsed.visible === 'boolean' ? parsed.visible : undefined,
      height,
      fixedHeight,
      fixedMslHeight,
      ...(isWindReference(parsed.reference) ? { reference: parsed.reference } : {})
    };
  } catch {
    return null;
  }
}

export function serializeWindPreferences(state: WindControlState, fixedHeight: number, fixedMslHeight?: number, reference?: WindReference): string {
  return JSON.stringify({
    style: state.style, visible: state.visible, height: state.height, fixedHeight,
    ...(fixedMslHeight !== undefined ? { fixedMslHeight } : {}),
    ...(reference !== undefined ? { reference } : {})
  });
}

/** The sampled height in display units: metres as published, or its real conversion to feet (nearest 10 ft below 1,000, else 100 ft). */
export function windStopValue(metres: number, units: WindUnits): number {
  if (baseUnitSystem(units) !== 'imperial') return metres;
  const feet = metres / METRES_PER_FOOT, step = feet < 1000 ? 10 : 100;
  return Math.round(feet / step) * step;
}

export function windStopLabel(metres: number, units: WindUnits): string {
  return formatNumber(windStopValue(metres, units));
}

const windEnd = (label: string, title: string) => ({ label, title, name: `${label} · ${title}` });
export const WIND_ENDS = {
  lift: windEnd('TOL', 'Wind at top of lift'),
  surface: windEnd('SFC', 'Wind at the surface')
};

/** A height in a few characters for a small badge: "TOL", "SFC", "500" or "1k". */
export function compactWindHeight(height: WindHeight, units: WindUnits): string {
  if (typeof height !== 'number') return WIND_ENDS[height].label;
  const value = windStopValue(height, units);
  return value >= 1000 ? `${Number((value / 1000).toFixed(1))}k` : String(value);
}
