import { baseUnitSystem, SURFACE_VISIBILITY_BANDS_M, type DisplayUnits } from '@av/client';
import { METRES_PER_MILE } from '@av/contracts/units';

/** The upper edge of the reduced-visibility colours on the map, in metres. */
export const REDUCED_VISIBILITY_M = SURFACE_VISIBILITY_BANDS_M.reduced;

/** Surface horizontal visibility in km/m (metric) or mi (imperial), floored to each tier's step and capped at the map limit (10 km). */
export function formatVisibility(metres: number, units: DisplayUnits): { readonly text: string; readonly capped: boolean } {
  if (baseUnitSystem(units) === 'imperial') {
    if (metres >= 10_000) return { text: '6.2+ mi', capped: true };
    const mi = metres / METRES_PER_MILE;
    if (mi < 0.1) return { text: '< 0.1 mi', capped: false };
    if (mi < 1) return { text: `${Number((Math.floor(mi * 10) / 10).toFixed(1))} mi`, capped: false };
    return { text: `${Number((Math.floor(mi * 2) / 2).toFixed(1))} mi`, capped: false };
  }
  if (metres >= 10_000) return { text: '10+ km', capped: true };
  if (metres < 100) return { text: '< 100 m', capped: false };
  if (metres < 1000) return { text: `${Math.floor(metres / 100) * 100} m`, capped: false };
  if (metres < REDUCED_VISIBILITY_M) return { text: `${Number((Math.floor(metres / 500) * 0.5).toFixed(1))} km`, capped: false };
  return { text: `${Math.floor(metres / 1000)} km`, capped: false };
}
