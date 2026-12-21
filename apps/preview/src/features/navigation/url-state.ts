import { LAYER_IDS, type LayerId } from '@av/contracts/layers';
import { WIND_HEIGHTS, WIND_MSL_HEIGHTS } from '@av/contracts/wind-data';
import type { UnitSystem } from '@av/client';
import { finiteParam, queryCamera, queryModel, queryRun } from './query-model';
import { DEFAULT_THEME, parseMapTheme, type MapTheme } from '../../themes/registry';
import { isLiftLayer, LIFT, type AltitudeReference } from '../../layers/lift';
import type { SpeedMode } from '../route/route-model';

type WindStyleParam = 'trails' | 'barbs' | 'hybrid';

function parseFlag(value: string | null): boolean | null {
  return value === '0' ? false : value === '1' ? true : null;
}

function parseWindHeight(value: string | null, reference: AltitudeReference = 'agl'): 'surface' | number | 'lift' | null {
  if (value === 'surface' || value === 'lift') return value;
  const n = finiteParam(value), stops: readonly number[] = reference === 'msl' ? WIND_MSL_HEIGHTS : WIND_HEIGHTS;
  return n !== null && n > 0 ? stops.reduce((best, stop) => Math.abs(stop - n) < Math.abs(best - n) ? stop : best) : null;
}

/** "45.81400,6.24700" as a point. */
function parseSite(value: string | null): { lat: number; lon: number } | null {
  const [lat, lon, ...rest] = (value ?? '').split(',').map(finiteParam);
  return lat != null && lon != null && !rest.length && Math.abs(lat) <= 85 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

export function previewQuery(search: string, offline: boolean) {
  const params = new URLSearchParams(search);
  const opacity = finiteParam(params.get('opacity'));
  const rawLayer = params.get('layer');
  const layer = rawLayer && (LAYER_IDS as readonly string[]).includes(rawLayer) ? rawLayer as LayerId : null;
  const reference: AltitudeReference = params.get('ref') === 'msl' || layer === LIFT.msl ? 'msl' : 'agl';
  const wstyle = params.get('wstyle');
  const units = params.get('units');
  const theme = params.get('theme');
  const camera = queryCamera(params);
  const rawRouteSpeed = finiteParam(params.get('routeSpeed')), departure = params.get('routeAt');
  const routeSpeed = rawRouteSpeed !== null && rawRouteSpeed >= 5 && rawRouteSpeed <= 80 ? rawRouteSpeed : null;
  return {
    model: queryModel(params, offline),
    run: queryRun(params),
    reference,
    layer: layer && !isLiftLayer(layer) ? layer : null,
    opacity: opacity === null ? null : Math.min(1, Math.max(0, opacity)),
    validTime: params.get('t'),
    theme: parseMapTheme(theme),
    // `field` shows or hides the selected Field; `lift` is its name in older links.
    liftVisible: parseFlag(params.get('field') ?? params.get('lift')),
    ridge: params.get('ridge') === '1',
    ridgeHatches: parseFlag(params.get('hatches')),
    stormMarks: parseFlag(params.get('storms')),
    windMarks: parseFlag(params.get('gales')),
    gustMarks: parseFlag(params.get('gusts')),
    cloudsVisible: parseFlag(params.get('clouds')),
    rainVisible: parseFlag(params.get('rain')),
    isobarsVisible: parseFlag(params.get('isobars')),
    // `convlines` shows convergence lines. `conv` (fill over the Field, before Convergence was a Field again)
    // reads as lines over the linked field. A Convergence Field link without either opens with its lines.
    convergenceLinesVisible: parseFlag(params.get('convlines')) ?? parseFlag(params.get('conv')) ?? (layer === 'bl-convergence' || layer === 'bl-w' ? true : null),
    ascentOnly: parseFlag(params.get('ascent')),
    airspaceVisible: params.get('airspace') === '1' ? true : null,
    windVisible: parseFlag(params.get('wind')),
    windStyle: wstyle === 'trails' || wstyle === 'barbs' || wstyle === 'hybrid' ? wstyle as WindStyleParam : null,
    windHeight: parseWindHeight(params.get('wheight'), reference),
    units: units === 'metric' || units === 'imperial' ? units as UnitSystem : null,
    /** The flying site whose forecast the link opens. */
    site: parseSite(params.get('site')),
    /** The route planner's encoded turnpoints (`route-model.ts`), validated when the planner decodes it. */
    route: /^[?-~]{4,400}$/.test(params.get('route') ?? '') ? params.get('route') : null,
    routeAt: departure && Number.isFinite(Date.parse(departure)) ? new Date(departure).toISOString() : null,
    routeSpeed,
    routeSpeedMode: routeSpeed !== null ? (params.get('routeMode') === 'ground' ? 'ground' : 'air') as SpeedMode : null,
    fitRoute: !camera || params.get('routeFit') === '1',
    camera
  };
}

export function previewUrl(pathname: string, state: {
  model: string;
  run?: string | null;
  reference: AltitudeReference;
  layer?: LayerId | null;
  /** The pilot's opacity for the shown theme and field; absent until the pilot sets one there. */
  opacity?: number;
  lat: number;
  lon: number;
  zoom: number;
  validTime?: string | null;
  theme?: MapTheme;
  liftVisible?: boolean;
  ridge?: boolean;
  ridgeHatches?: boolean;
  stormMarks?: boolean;
  windMarks?: boolean;
  gustMarks?: boolean;
  cloudsVisible?: boolean;
  rainVisible?: boolean;
  isobarsVisible?: boolean;
  convergenceLinesVisible?: boolean;
  ascentOnly?: boolean;
  airspaceVisible?: boolean;
  windVisible?: boolean;
  windStyle?: WindStyleParam;
  windHeight?: 'surface' | number | 'lift';
  units?: UnitSystem | null;
  /** The flying site whose forecast is open. */
  site?: { lat: number; lon: number } | null;
  /** The open route, encoded. */
  route?: string | null;
  routeAt?: string | null;
  routeSpeed?: number | null;
  routeSpeedMode?: SpeedMode | null;
}): string {
  const params = new URLSearchParams({
    model: state.model, ref: state.reference, ...(state.opacity === undefined ? {} : { opacity: String(Math.round(state.opacity * 100) / 100) }),
    lat: state.lat.toFixed(4), lon: state.lon.toFixed(4), z: String(Math.round(state.zoom * 100) / 100)
  });
  if (state.run) params.set('run', state.run);
  if (state.layer && !isLiftLayer(state.layer)) params.set('layer', state.layer);
  if (state.validTime) params.set('t', state.validTime);
  if (state.theme && state.theme !== DEFAULT_THEME) params.set('theme', state.theme);
  if (state.liftVisible === false) params.set('field', '0');
  if (state.ridge) params.set('ridge', '1');
  // Every overlay flag is written, so a link shows the sender's overlays whatever the reader's own Field sets are.
  const flags = [['clouds', state.cloudsVisible], ['rain', state.rainVisible], ['isobars', state.isobarsVisible], ['convlines', state.convergenceLinesVisible], ['ascent', state.ascentOnly], ['hatches', state.ridgeHatches], ['storms', state.stormMarks], ['gales', state.windMarks], ['gusts', state.gustMarks], ['wind', state.windVisible]] as const;
  for (const [name, value] of flags) if (value !== undefined) params.set(name, value ? '1' : '0');
  // Written only while on, so no link switches a reader's airspace off.
  if (state.airspaceVisible) params.set('airspace', '1');
  if (state.windStyle && state.windStyle !== 'trails') params.set('wstyle', state.windStyle);
  // Written for ground wind too: a reader's saved height must not move a linked ground view to 1,500 m.
  if (state.windHeight) params.set('wheight', String(state.windHeight));
  if (state.units) params.set('units', state.units);
  if (state.route && state.routeAt) params.set('routeAt', state.routeAt);
  if (state.route && state.routeSpeed != null) {
    params.set('routeSpeed', String(state.routeSpeed));
    if (state.routeSpeedMode === 'ground') params.set('routeMode', 'ground');
  }
  const site = state.site ? `&site=${state.site.lat.toFixed(5)},${state.site.lon.toFixed(5)}` : '';
  // Last, so the readable part of a link comes first.
  const route = state.route ? `&${new URLSearchParams({ route: state.route })}` : '';
  return `${pathname}?${params}${site}${route}`;
}
