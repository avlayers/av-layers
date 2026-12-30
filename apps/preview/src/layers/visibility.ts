import { baseUnitSystem, SURFACE_VISIBILITY_BANDS_M, type DisplayUnits } from '@av/client';
import { METRES_PER_MILE } from '@av/contracts/units';

/** The upper edge of the reduced-visibility colours on the map, in metres. */
export const REDUCED_VISIBILITY_M = SURFACE_VISIBILITY_BANDS_M.reduced;
/** Visibility at or above this distance draws clear on the map, in metres. */
export const CLEAR_VISIBILITY_M = 10_000;

/** The three visible map band labels (`< 1.5`, `1.5–5`, `5–10` km or `< 0.9`, `0.9–3.1`, `3.1–6.2` mi) shared by Key and Guide. */
export function visibilityBandLabels(units: DisplayUnits): readonly [string, string, string] {
  return baseUnitSystem(units) === 'imperial' ? ['< 0.9', '0.9–3.1', '3.1–6.2'] : ['< 1.5', '1.5–5', '5–10'];
}

/** Threshold edge labels (`1.5 km` / `5 km` / `10 km` or `0.9 mi` / `3.1 mi` / `6.2 mi`) matching the map Key. */
export function visibilityThresholds(units: DisplayUnits): { readonly veryLow: string; readonly reduced: string; readonly clear: string } {
  return baseUnitSystem(units) === 'imperial'
    ? { veryLow: '0.9 mi', reduced: '3.1 mi', clear: '6.2 mi' }
    : { veryLow: '1.5 km', reduced: '5 km', clear: '10 km' };
}

/** Surface horizontal visibility in km/m (metric) or mi (imperial), floored to each tier's step and capped at the map limit (10 km). */
export function formatVisibility(metres: number, units: DisplayUnits): { readonly text: string; readonly capped: boolean } {
  if (baseUnitSystem(units) === 'imperial') {
    if (metres >= CLEAR_VISIBILITY_M) return { text: '6.2+ mi', capped: true };
    const mi = metres / METRES_PER_MILE;
    if (mi < 0.1) return { text: '< 0.1 mi', capped: false };
    if (mi < 1) return { text: `${Number((Math.floor(mi * 10) / 10).toFixed(1))} mi`, capped: false };
    return { text: `${Number((Math.floor(mi * 2) / 2).toFixed(1))} mi`, capped: false };
  }
  if (metres >= CLEAR_VISIBILITY_M) return { text: '10+ km', capped: true };
  if (metres < 100) return { text: '< 100 m', capped: false };
  if (metres < 1000) return { text: `${Math.floor(metres / 100) * 100} m`, capped: false };
  if (metres < REDUCED_VISIBILITY_M) return { text: `${Number((Math.floor(metres / 500) * 0.5).toFixed(1))} km`, capped: false };
  return { text: `${Math.floor(metres / 1000)} km`, capped: false };
}
