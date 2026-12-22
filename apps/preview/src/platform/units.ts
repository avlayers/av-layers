import {
  baseUnitSystem, resolvedClimbUnit, resolvedWindUnit,
  type ClimbUnit, type DisplayUnits, type UnitPreferences, type UnitSystem, type WindSpeedUnit,
} from '@av/client';
import type { StorageLike } from './storage';

const UNITS_STORAGE_KEY = 'av.units';
const CLIMB_UNIT_STORAGE_KEY = 'av.climbUnit';
const WIND_UNIT_STORAGE_KEY = 'av.windUnit';
const LEGACY_UNITS_STORAGE_KEY = 'preview-units';

/** The 50 states' zones: a US language tag (phones report the device language) opens in miles and feet only in one of these. */
const US_ZONE = /^(America\/(New_York|Detroit|Chicago|Denver|Phoenix|Boise|Los_Angeles|Anchorage|Juneau|Sitka|Metlakatla|Yakutat|Nome|Adak|Indiana|Kentucky|Louisville|Menominee|North_Dakota)|Pacific\/Honolulu|US\/)/;

/** Miles and feet for a locale tagged US (`en-US`, `es-US`) in a US zone, else metric. */
export function localeUnits(language: string, zone: string): UnitSystem {
  try { return new Intl.Locale(language).region === 'US' && US_ZONE.test(zone) ? 'imperial' : 'metric'; } catch { return 'metric'; }
}

function parseClimbUnit(value: string | null): ClimbUnit | null {
  return value === 'm/s' || value === 'ft/min' ? value : null;
}

function parseWindUnit(value: string | null): WindSpeedUnit | null {
  return value === 'km/h' || value === 'mph' ? value : null;
}

/** URL-safe climb unit query parameter (`ms`, `fpm`). */
function parseClimbUnitParam(value: string | null): ClimbUnit | null {
  if (value === 'ms') return 'm/s';
  if (value === 'fpm') return 'ft/min';
  return null;
}

function serializeClimbUnitParam(climb: ClimbUnit): 'ms' | 'fpm' {
  return climb === 'ft/min' ? 'fpm' : 'ms';
}

/** URL-safe wind speed query parameter (`kmh`, `mph`). */
function parseWindUnitParam(value: string | null): WindSpeedUnit | null {
  if (value === 'kmh') return 'km/h';
  if (value === 'mph') return 'mph';
  return null;
}

function serializeWindUnitParam(wind: WindSpeedUnit): 'kmh' | 'mph' {
  return wind === 'mph' ? 'mph' : 'kmh';
}

/** Explicit unit preferences carried in URL query parameters (`units`, optional `climb` and `wind`). */
export interface LinkedUnits {
  readonly system?: UnitSystem;
  readonly climb?: ClimbUnit;
  readonly wind?: WindSpeedUnit;
}

export function parseLinkedUnits(params: URLSearchParams): LinkedUnits | null {
  const rawUnits = params.get('units');
  const system: UnitSystem | undefined = rawUnits === 'metric' || rawUnits === 'imperial' ? rawUnits : undefined;
  const climb = parseClimbUnitParam(params.get('climb')) ?? undefined;
  const wind = parseWindUnitParam(params.get('wind')) ?? undefined;
  if (!system && !climb && !wind) return null;
  return { ...(system ? { system } : {}), ...(climb ? { climb } : {}), ...(wind ? { wind } : {}) };
}

export function appendLinkedUnits(params: URLSearchParams, units: LinkedUnits | UnitSystem | null | undefined): void {
  if (!units) return;
  if (typeof units === 'string') { params.set('units', units); return; }
  const system = units.system;
  if (system) params.set('units', system);
  if (units.climb && (!system || units.climb !== (system === 'imperial' ? 'ft/min' : 'm/s'))) params.set('climb', serializeClimbUnitParam(units.climb));
  if (units.wind && (!system || units.wind !== (system === 'imperial' ? 'mph' : 'km/h'))) params.set('wind', serializeWindUnitParam(units.wind));
}

/** Normalizes unit preferences, omitting `climb`/`wind` overrides that already match `system`'s default. */
export function toUnitPreferences(units: DisplayUnits): UnitPreferences {
  if (typeof units === 'string') return { system: units };
  const { system } = units;
  const climb = units.climb && units.climb !== (system === 'imperial' ? 'ft/min' : 'm/s') ? units.climb : undefined;
  const wind = units.wind && units.wind !== (system === 'imperial' ? 'mph' : 'km/h') ? units.wind : undefined;
  return { system, ...(climb ? { climb } : {}), ...(wind ? { wind } : {}) };
}

export function isMixedUnits(units: DisplayUnits): boolean {
  const system = baseUnitSystem(units);
  return resolvedClimbUnit(units) !== (system === 'imperial' ? 'ft/min' : 'm/s')
    || resolvedWindUnit(units) !== (system === 'imperial' ? 'mph' : 'km/h');
}

export function withBaseSystem(current: UnitPreferences, system: UnitSystem): UnitPreferences {
  return toUnitPreferences({
    system,
    ...(current.climb ? { climb: current.climb } : {}),
    ...(current.wind ? { wind: current.wind } : {}),
  });
}

/**
 * Reads the pilot's saved base unit preference (`av.units`), falling back to legacy `preview-units === 'imperial'`.
 * Before `av.units`, every start wrote `preview-units`, so only its `'imperial'` was a pick.
 */
export function readSavedUnits(storage: StorageLike | null): UnitSystem | null {
  try {
    const value = storage?.getItem(UNITS_STORAGE_KEY) ?? (storage?.getItem(LEGACY_UNITS_STORAGE_KEY) === 'imperial' ? 'imperial' : null);
    return value === 'imperial' || value === 'metric' ? value : null;
  } catch {
    return null;
  }
}

function readSavedClimbUnit(storage: StorageLike | null): ClimbUnit | null {
  try { return parseClimbUnit(storage?.getItem(CLIMB_UNIT_STORAGE_KEY) ?? null); } catch { return null; }
}

function readSavedWindUnit(storage: StorageLike | null): WindSpeedUnit | null {
  try { return parseWindUnit(storage?.getItem(WIND_UNIT_STORAGE_KEY) ?? null); } catch { return null; }
}

export function readSavedUnitPreferences(storage: StorageLike | null): LinkedUnits | null {
  const system = readSavedUnits(storage) ?? undefined;
  const climb = readSavedClimbUnit(storage) ?? undefined;
  const wind = readSavedWindUnit(storage) ?? undefined;
  if (!system && !climb && !wind) return null;
  return { ...(system ? { system } : {}), ...(climb ? { climb } : {}), ...(wind ? { wind } : {}) };
}

export function writeUnitPreferences(storage: StorageLike | null, rawUnits: UnitPreferences): void {
  const units = toUnitPreferences(rawUnits);
  try {
    storage?.setItem(UNITS_STORAGE_KEY, units.system);
    if (units.climb) storage?.setItem(CLIMB_UNIT_STORAGE_KEY, units.climb);
    else storage?.removeItem?.(CLIMB_UNIT_STORAGE_KEY);
    if (units.wind) storage?.setItem(WIND_UNIT_STORAGE_KEY, units.wind);
    else storage?.removeItem?.(WIND_UNIT_STORAGE_KEY);
  } catch { /* ignore */ }
}

/** Merges saved, route, and fallback units in shared precedence: saved choice suppresses route overrides. */
export function mergeUnitPreferences(
  saved: LinkedUnits | null,
  routeUnits: LinkedUnits | UnitSystem | null,
  fallback: UnitSystem
): UnitPreferences {
  const route: LinkedUnits | null = typeof routeUnits === 'string' ? { system: routeUnits } : routeUnits;
  const system = saved?.system ?? route?.system ?? fallback;
  const climb = saved?.climb ?? (saved ? undefined : route?.climb);
  const wind = saved?.wind ?? (saved ? undefined : route?.wind);
  return toUnitPreferences({ system, ...(climb ? { climb } : {}), ...(wind ? { wind } : {}) });
}

/** Resolves unit preferences in the shared precedence: saved preference, then explicit URL units, then locale default. */
export function resolveUnits(
  routeUnits: LinkedUnits | UnitSystem | null,
  storage: StorageLike | null,
  language: string,
  zone: string
): UnitPreferences {
  return mergeUnitPreferences(readSavedUnitPreferences(storage), routeUnits, localeUnits(language, zone));
}
