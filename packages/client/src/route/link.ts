import type { ClimbUnit, UnitSystem, WindSpeedUnit } from '../client-view.ts';
import { SPEED_PRECISION, MAX_DWELL_SECONDS, MAX_LEGS, MAX_LEG_SPEED_KMH, MAX_SPEED_KMH, MIN_LEG_SPEED_KMH, MIN_SPEED_KMH } from '@av/contracts/route-limits';
import type { SpeedMode } from './model.ts';

/** A URL parameter as a finite number, or null. */
export function finiteParam(value: string | null): number | null {
  if (value === null || value.trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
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

/** Explicit unit preferences carried in URL query parameters (`units`, optional `climb` and `wunit`). */
export interface LinkedUnits {
  readonly system?: UnitSystem;
  readonly climb?: ClimbUnit;
  readonly wind?: WindSpeedUnit;
}

export function parseLinkedUnits(params: URLSearchParams): LinkedUnits | null {
  const rawUnits = params.get('units');
  const system: UnitSystem | undefined = rawUnits === 'metric' || rawUnits === 'imperial' ? rawUnits : undefined;
  const climb = parseClimbUnitParam(params.get('climb')) ?? undefined;
  const wind = parseWindUnitParam(params.get('wunit')) ?? parseWindUnitParam(params.get('wind')) ?? undefined;
  if (!system && !climb && !wind) return null;
  return { ...(system ? { system } : {}), ...(climb ? { climb } : {}), ...(wind ? { wind } : {}) };
}

export function appendLinkedUnits(params: URLSearchParams, units: LinkedUnits | UnitSystem | null | undefined): void {
  if (!units) return;
  if (typeof units === 'string') { params.set('units', units); return; }
  const system = units.system;
  if (system) params.set('units', system);
  if (units.climb && (!system || units.climb !== (system === 'imperial' ? 'ft/min' : 'm/s'))) params.set('climb', serializeClimbUnitParam(units.climb));
  if (units.wind && (!system || units.wind !== (system === 'imperial' ? 'mph' : 'km/h'))) params.set('wunit', serializeWindUnitParam(units.wind));
}

export function routeParams(params: URLSearchParams) {
  const rawRouteSpeed = finiteParam(params.get('routeSpeed')), departure = params.get('routeAt');
  const routeSpeed = rawRouteSpeed !== null && rawRouteSpeed >= MIN_SPEED_KMH && rawRouteSpeed <= MAX_SPEED_KMH ? rawRouteSpeed : null;
  const route = /^[?-~]{4,400}$/.test(params.get('route') ?? '') ? params.get('route') : null;
  const routeModeParam: SpeedMode = params.get('routeMode') === 'ground' ? 'ground' : 'air';
  const groundRoute = Boolean(route && routeSpeed !== null && routeModeParam === 'ground');
  const rawLegs = groundRoute ? (params.get('routeLegs') ?? '').split(',').filter(Boolean).map(finiteParam) : [];
  const routeLegSpeeds = rawLegs.length >= 1 && rawLegs.length <= MAX_LEGS && rawLegs.every((v): v is number => v !== null && v >= MIN_LEG_SPEED_KMH && v <= MAX_LEG_SPEED_KMH)
    ? rawLegs.map(v => Math.round(v * SPEED_PRECISION) / SPEED_PRECISION) : null;
  const rawDwell = groundRoute ? finiteParam(params.get('routeDwell')) : null;
  const routeLaunchDwellS = rawDwell !== null && rawDwell > 0 && rawDwell <= MAX_DWELL_SECONDS ? Math.round(rawDwell) : null;
  return {
    /** The route planner's encoded turnpoints (`@av/client/route/model`), validated when the planner decodes it. */
    route,
    ...(route && params.get('routeControlled') === '1' ? { routeControlled: true } : {}),
    routeAt: route && departure && Number.isFinite(Date.parse(departure)) ? new Date(departure).toISOString() : null,
    routeSpeed: route ? routeSpeed : null,
    routeSpeedMode: route && routeSpeed !== null ? routeModeParam as SpeedMode : null,
    routeLegSpeeds,
    routeLaunchDwellS
  };
}

export function appendRouteParams(params: URLSearchParams, state: {
  /** The open route, encoded. */
  route?: string | null;
  routeAt?: string | null;
  routeSpeed?: number | null;
  routeSpeedMode?: SpeedMode | null;
  routeLegSpeeds?: readonly number[] | null;
  routeLaunchDwellS?: number | null;
  routeFit?: boolean;
  routeControlled?: boolean;
}) {
  const set = (k: string, v: string | number | false | null | undefined) => {
    if (v !== false && v != null && v !== '') params.set(k, String(v));
  };
  if (state.route) {
    set('routeAt', state.routeAt);
    set('routeControlled', state.routeControlled && '1');
    if (state.routeSpeed != null) {
      set('routeSpeed', state.routeSpeed);
      if (state.routeSpeedMode === 'ground') {
        set('routeMode', 'ground');
        set('routeLegs', state.routeLegSpeeds?.length ? state.routeLegSpeeds.map(v => Math.round(v * SPEED_PRECISION) / SPEED_PRECISION).join() : null);
        set('routeDwell', (state.routeLaunchDwellS ?? 0) > 0 && Math.round(state.routeLaunchDwellS!));
      }
    }
    set('routeFit', state.routeFit && '1');
  }
}
