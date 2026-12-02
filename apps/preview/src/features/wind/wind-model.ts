import { formatNumber } from '@av/client';
import { WIND_HEIGHTS } from '@av/contracts/wind-data';

export type WindStyle = 'trails' | 'barbs' | 'hybrid';
export type WindHeight = 'surface' | number | 'lift';
export type WindUnits = 'metric' | 'imperial';
export type WindStatus = 'ready' | 'loading' | 'unavailable';

export interface WindControlState {
  readonly style: WindStyle;
  readonly visible: boolean;
  readonly paused: boolean;
  readonly height: WindHeight;
}

export const WIND_STYLES: readonly WindStyle[] = ['trails', 'barbs', 'hybrid'];
export const WIND_STOPS: readonly number[] = WIND_HEIGHTS;
export const WIND_STYLE_LABELS: Record<WindStyle, string> = {
  trails: 'White trails', barbs: 'WMO barbs', hybrid: 'Flow and sparse barbs'
};
export const WIND_STATUS_LABELS: Record<WindStatus, string> = {
  ready: '', loading: 'Loading wind', unavailable: 'Wind unavailable'
};
export const WIND_STORAGE_KEY = 'av.wind-controls.v1';
const METRES_PER_FOOT = 0.3048;

const isWindStyle = (value: unknown): value is WindStyle => WIND_STYLES.includes(value as WindStyle);

export function snapWindHeight(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? WIND_STOPS.reduce((best, stop) => Math.abs(stop - value) < Math.abs(best - value) ? stop : best)
    : undefined;
}

function windHeightFromStorage(value: unknown): WindHeight | undefined {
  return value === 'surface' || value === 'lift' ? value : snapWindHeight(value);
}

export interface StoredWindPreferences {
  readonly style?: WindStyle;
  readonly visible?: boolean;
  readonly height?: WindHeight;
  readonly fixedHeight?: number;
}

export function parseWindPreferences(raw: string | null): StoredWindPreferences | null {
  try {
    const parsed = JSON.parse(raw ?? '') as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      style: isWindStyle(parsed.style) ? parsed.style : undefined,
      visible: typeof parsed.visible === 'boolean' ? parsed.visible : undefined,
      height: windHeightFromStorage(parsed.height),
      fixedHeight: snapWindHeight(parsed.fixedHeight)
    };
  } catch {
    return null;
  }
}

export function serializeWindPreferences(state: WindControlState, fixedHeight: number): string {
  return JSON.stringify({ style: state.style, visible: state.visible, height: state.height, fixedHeight });
}

/** The sampled height in display units: metres as published, or its real conversion to feet (nearest 10 ft below 1,000, else 100 ft). */
export function windStopValue(metres: number, units: WindUnits): number {
  if (units !== 'imperial') return metres;
  const feet = metres / METRES_PER_FOOT, step = feet < 1000 ? 10 : 100;
  return Math.round(feet / step) * step;
}

export function windStopLabel(metres: number, units: WindUnits): string {
  return formatNumber(windStopValue(metres, units));
}

/** A height in a few characters for a small badge: "TOL", "ground", "500" or "1k". */
export function compactWindHeight(height: WindHeight, units: WindUnits): string {
  if (height === 'surface') return 'ground';
  if (height === 'lift') return 'TOL';
  const value = windStopValue(height, units);
  return value >= 1000 ? `${Number((value / 1000).toFixed(1))}k` : String(value);
}
