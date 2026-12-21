import { parseUnits } from '@av/contracts/units';
import type { UnitSystem } from '@av/client';
import type { StorageLike } from './storage';

export const UNITS_STORAGE_KEY = 'av.units';
const LEGACY_UNITS_STORAGE_KEY = 'preview-units';

/** The 50 states' zones: a US language tag (phones report the device language) opens in miles and feet only in one of these. */
const US_ZONE = /^(America\/(New_York|Detroit|Chicago|Denver|Phoenix|Boise|Los_Angeles|Anchorage|Juneau|Sitka|Metlakatla|Yakutat|Nome|Adak|Indiana|Kentucky|Louisville|Menominee|North_Dakota)|Pacific\/Honolulu|US\/)/;

/** Miles and feet for a locale tagged US (`en-US`, `es-US`) in a US zone, else metric. */
export function localeUnits(language: string, zone: string): UnitSystem {
  try { return new Intl.Locale(language).region === 'US' && US_ZONE.test(zone) ? 'imperial' : 'metric'; } catch { return 'metric'; }
}

/**
 * Reads the pilot's saved unit preference (`av.units`), falling back to legacy `preview-units === 'imperial'`.
 * Before `av.units`, every start wrote `preview-units`, so only its `'imperial'` was a pick.
 */
export function readSavedUnits(storage: StorageLike | null): UnitSystem | null {
  try {
    const value = storage?.getItem(UNITS_STORAGE_KEY) ?? (storage?.getItem(LEGACY_UNITS_STORAGE_KEY) === 'imperial' ? 'imperial' : null);
    return parseUnits(value);
  } catch {
    return null;
  }
}

/** Resolves units in the shared precedence: saved preference, then explicit URL units, then locale default. */
export function resolveUnits(
  routeUnits: UnitSystem | null,
  storage: StorageLike | null,
  language: string,
  zone: string
): UnitSystem {
  return readSavedUnits(storage) ?? routeUnits ?? localeUnits(language, zone);
}
