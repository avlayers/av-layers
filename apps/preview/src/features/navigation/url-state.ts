import { LAYER_IDS, type LayerId } from '@av/contracts/layers';
import { WIND_HEIGHTS, WIND_MSL_HEIGHTS } from '@av/contracts/wind-data';
import type { UnitSystem } from '@av/client';
import { appendLinkedUnits, parseLinkedUnits, type LinkedUnits } from '../../platform/units';
import { finiteParam, queryCamera, queryModel, queryRun } from './query-model';
import { DEFAULT_THEME, parseMapTheme, type MapTheme } from '../../themes/registry';
import { isLiftLayer, LIFT, type AltitudeReference } from '../../layers/lift';
import type { SpeedMode } from '@av/client/route/model';

export type SatelliteTileMode = 'base' | 'q1' | 'q2' | 'q3' | 'q4';
export type SatelliteChoice = SatelliteTileMode | 'auto';

export function parseSatelliteChoice(raw: string | null | undefined): SatelliteChoice | null {
  if (raw === '1' || raw === 'base') return 'base';
  if (raw === 'auto' || raw === 'q1' || raw === 'q2' || raw === 'q3' || raw === 'q4') return raw;
  return null;
}

type WindStyleParam = 'trails' | 'barbs' | 'hybrid';
export type PointChartView = 'windgram' | 'sounding' | 'meteogram' | 'models';
export type GlideUrlMode = 'Forecast' | 'Still air';
export interface GlideUrlSettings {
  readonly ratio: number;
  readonly speedKmh: number;
  readonly extraM: number;
  readonly extraSinkMs: number;
  readonly minArrival: number;
}
export interface GlideUrlState {
  readonly from: { readonly lat: number; readonly lon: number };
  readonly to?: { readonly lat: number; readonly lon: number } | null;
  readonly mode?: GlideUrlMode;
  readonly settings?: GlideUrlSettings;
}

export const GLIDE_DEFAULT_SETTINGS: GlideUrlSettings = { ratio: 8, speedKmh: 36, extraM: 10, extraSinkMs: 0, minArrival: 0 };

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

function isDefaultGlideSettings(s: GlideUrlSettings): boolean {
  return s.ratio === GLIDE_DEFAULT_SETTINGS.ratio
    && s.speedKmh === GLIDE_DEFAULT_SETTINGS.speedKmh
    && s.extraM === GLIDE_DEFAULT_SETTINGS.extraM
    && s.extraSinkMs === GLIDE_DEFAULT_SETTINGS.extraSinkMs
    && s.minArrival === GLIDE_DEFAULT_SETTINGS.minArrival;
}

function parseGlidePolar(value: string | null): GlideUrlSettings | undefined {
  if (!value) return undefined;
  const parts = value.split(',').map(finiteParam);
  if (parts.length !== 5 || parts.some(v => v === null)) return undefined;
  const [ratio, speedKmh, extraM, extraSinkMs, minArrival] = parts as [number, number, number, number, number];
  const parsed: GlideUrlSettings = {
    ratio: Math.round(clamp(ratio, 4, 20) * 10) / 10,
    speedKmh: Math.round(clamp(speedKmh, 20, 80)),
    extraM: Math.round(clamp(extraM, 0, 2000)),
    extraSinkMs: Math.round(clamp(extraSinkMs, 0, 5) * 10) / 10,
    minArrival: Math.round(clamp(minArrival, 0, 1000))
  };
  return isDefaultGlideSettings(parsed) ? undefined : parsed;
}

function parsePointChartView(value: string | null): PointChartView | null {
  return value === 'windgram' || value === 'sounding' || value === 'meteogram' || value === 'models' ? value : null;
}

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
  const linkedUnits = parseLinkedUnits(params);
  const theme = params.get('theme');
  const camera = queryCamera(params);
  const rawTime = params.get('t');
  const validTime = rawTime && Number.isFinite(Date.parse(rawTime)) ? rawTime : null;
  const rawRouteSpeed = finiteParam(params.get('routeSpeed')), departure = params.get('routeAt');
  const routeSpeed = rawRouteSpeed !== null && rawRouteSpeed >= 5 && rawRouteSpeed <= 80 ? rawRouteSpeed : null;
  const route = /^[?-~]{4,400}$/.test(params.get('route') ?? '') ? params.get('route') : null;
  const routeModeParam: SpeedMode = params.get('routeMode') === 'ground' ? 'ground' : 'air';
  const groundRoute = Boolean(route && routeSpeed !== null && routeModeParam === 'ground');
  const rawLegs = groundRoute ? (params.get('routeLegs') ?? '').split(',').filter(Boolean).map(finiteParam) : [];
  const routeLegSpeeds = rawLegs.length >= 1 && rawLegs.length <= 12 && rawLegs.every((v): v is number => v !== null && v >= 1.8 && v <= 150)
    ? rawLegs.map(v => Math.round(v * 100) / 100) : null;
  const rawDwell = groundRoute ? finiteParam(params.get('routeDwell')) : null;
  const routeLaunchDwellS = rawDwell !== null && rawDwell > 0 && rawDwell <= 43_200 ? Math.round(rawDwell) : null;
  const site = parseSite(params.get('site'));
  const view = site ? parsePointChartView(params.get('view')) : null;
  const full = Boolean(view && params.get('full') === '1');
  const rawSpan = params.get('span');
  const span: '1d' | '3d' | null = view && (rawSpan === '1d' || rawSpan === '3d') ? rawSpan : null;
  const ribbon = Boolean(site && !view && params.get('ribbon') === '1');
  const glideFrom = !route && !site ? parseSite(params.get('glide')) : null;
  const glideTo = glideFrom ? parseSite(params.get('glideTo')) : null;
  const glideMode: GlideUrlMode | undefined = glideFrom && params.get('glideMode') === 'still' ? 'Still air' : undefined;
  const glideSettings = glideFrom ? parseGlidePolar(params.get('glidePolar')) : undefined;
  const glide: GlideUrlState | null = glideFrom
    ? { from: glideFrom, ...(glideTo ? { to: glideTo } : {}), ...(glideMode ? { mode: glideMode } : {}), ...(glideSettings ? { settings: glideSettings } : {}) }
    : null;
  return {
    model: queryModel(params, offline),
    run: queryRun(params),
    reference,
    layer: layer && !isLiftLayer(layer) ? layer : null,
    opacity: opacity === null ? null : Math.min(1, Math.max(0, opacity)),
    validTime,
    theme: parseMapTheme(theme),
    // `field` shows or hides the selected Field; `lift` is its name in older links.
    liftVisible: parseFlag(params.get('field') ?? params.get('lift')),
    ridge: params.get('ridge') === '1',
    ridgeHatches: parseFlag(params.get('hatches')),
    xcDistance: params.get('xc') === '1',
    xcShape: (['open', 'triangle'] as const).find(v => v === params.get('xcShape')) ?? null,
    xcWindow: (['hour', 'day'] as const).find(v => v === params.get('xcWin')) ?? null,
    xcPolar: (['pg-club', 'pg-sport', 'pg-comp', 'hang-glider'] as const).find(v => v === params.get('xcWing')) ?? null,
    cloudsVisible: parseFlag(params.get('clouds')),
    rainVisible: parseFlag(params.get('rain')),
    isobarsVisible: parseFlag(params.get('isobars')),
    // `convlines` shows convergence lines. `conv` (fill over the Field, before Convergence was a Field again)
    // reads as lines over the linked field. A Convergence Field link without either opens with its lines.
    convergenceLinesVisible: parseFlag(params.get('convlines')) ?? parseFlag(params.get('conv')) ?? (layer === 'bl-convergence' || layer === 'bl-w' ? true : null),
    ascentOnly: parseFlag(params.get('ascent')),
    airspaceVisible: params.get('airspace') === '1' ? true : null,
    satelliteVisible: parseSatelliteChoice(params.get('sat')) !== null ? true : null,
    satelliteSeason: parseSatelliteChoice(params.get('sat')),
    windVisible: parseFlag(params.get('wind')),
    windStyle: wstyle === 'trails' || wstyle === 'barbs' || wstyle === 'hybrid' ? wstyle as WindStyleParam : null,
    windHeight: parseWindHeight(params.get('wheight'), reference),
    units: linkedUnits,
    /** The flying site whose forecast the link opens. */
    site,
    /** The open chart inside the Place sheet, when expanded. */
    view,
    /** Full-screen chart flag (valid only with `view`). */
    full,
    /** Chart day span (`1d` | `3d`, valid only with `view`). */
    span,
    /** Day-wind ribbon open on the summary card (valid only with `site` and no `view`). */
    ribbon,
    /** The Glide planner state, when open. */
    glide,
    /** The route planner's encoded turnpoints (`@av/client/route/model`), validated when the planner decodes it. */
    route,
    routeAt: route && departure && Number.isFinite(Date.parse(departure)) ? new Date(departure).toISOString() : null,
    routeSpeed: route ? routeSpeed : null,
    routeSpeedMode: route && routeSpeed !== null ? routeModeParam as SpeedMode : null,
    routeLegSpeeds,
    routeLaunchDwellS,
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
  xcDistance?: boolean;
  xcShape?: 'open' | 'triangle';
  xcWindow?: 'hour' | 'day';
  xcPolar?: 'pg-club' | 'pg-sport' | 'pg-comp' | 'hang-glider';
  cloudsVisible?: boolean;
  rainVisible?: boolean;
  isobarsVisible?: boolean;
  convergenceLinesVisible?: boolean;
  ascentOnly?: boolean;
  airspaceVisible?: boolean;
  satelliteVisible?: boolean;
  satelliteSeason?: SatelliteChoice;
  windVisible?: boolean;
  windStyle?: WindStyleParam;
  windHeight?: 'surface' | number | 'lift';
  units?: LinkedUnits | UnitSystem | null;
  /** The flying site whose forecast is open. */
  site?: { lat: number; lon: number } | null;
  /** Expanded chart inside the Place sheet. */
  view?: PointChartView | null;
  full?: boolean;
  span?: '1d' | '3d' | null;
  ribbon?: boolean;
  /** Open Glide planner state. */
  glide?: GlideUrlState | null;
  /** The open route, encoded. */
  route?: string | null;
  routeAt?: string | null;
  routeSpeed?: number | null;
  routeSpeedMode?: SpeedMode | null;
  routeLegSpeeds?: readonly number[] | null;
  routeLaunchDwellS?: number | null;
  routeFit?: boolean;
}): string {
  const params = new URLSearchParams({
    model: state.model, ref: state.reference, ...(state.opacity === undefined ? {} : { opacity: String(Math.round(state.opacity * 100) / 100) }),
    lat: state.lat.toFixed(4), lon: state.lon.toFixed(4), z: String(Math.round(state.zoom * 100) / 100)
  });
  const set = (k: string, v: string | number | false | null | undefined) => {
    if (v !== false && v != null && v !== '') params.set(k, String(v));
  };
  set('run', state.run);
  set('layer', state.layer && !isLiftLayer(state.layer) && state.layer);
  set('t', state.validTime);
  set('theme', state.theme !== DEFAULT_THEME && state.theme);
  set('field', state.liftVisible === false && '0');
  set('ridge', state.ridge && '1');
  if (state.xcDistance && !state.ridge) {
    set('xc', '1');
    set('xcShape', state.xcShape ?? 'open');
    set('xcWin', state.xcWindow ?? 'hour');
    set('xcWing', state.xcPolar ?? 'pg-sport');
  }
  const flags = [['clouds', state.cloudsVisible], ['rain', state.rainVisible], ['isobars', state.isobarsVisible], ['convlines', state.convergenceLinesVisible], ['ascent', state.ascentOnly], ['hatches', state.ridgeHatches], ['wind', state.windVisible]] as const;
  for (const [name, value] of flags) if (value !== undefined) params.set(name, value ? '1' : '0');
  set('airspace', state.airspaceVisible && '1');
  set('sat', state.satelliteVisible && (state.satelliteSeason && state.satelliteSeason !== 'base' ? state.satelliteSeason : '1'));
  set('wstyle', state.windStyle !== 'trails' && state.windStyle);
  set('wheight', state.windHeight);
  appendLinkedUnits(params, state.units);
  if (state.route) {
    set('routeAt', state.routeAt);
    if (state.routeSpeed != null) {
      set('routeSpeed', state.routeSpeed);
      if (state.routeSpeedMode === 'ground') {
        set('routeMode', 'ground');
        set('routeLegs', state.routeLegSpeeds?.length ? state.routeLegSpeeds.map(v => Math.round(v * 100) / 100).join() : null);
        set('routeDwell', (state.routeLaunchDwellS ?? 0) > 0 && Math.round(state.routeLaunchDwellS!));
      }
    }
    set('routeFit', state.routeFit && '1');
  }
  const activeSite = state.site;
  if (activeSite && state.view) {
    set('view', state.view);
    set('full', state.full && '1');
    set('span', state.span);
  } else if (activeSite && state.ribbon) {
    set('ribbon', '1');
  }
  const activeGlide = !state.route && !activeSite ? state.glide : null;
  if (activeGlide) {
    set('glideMode', activeGlide.mode === 'Still air' && 'still');
    if (activeGlide.settings && !isDefaultGlideSettings(activeGlide.settings)) {
      const s = activeGlide.settings;
      set('glidePolar', `${s.ratio},${s.speedKmh},${s.extraM},${s.extraSinkMs},${s.minArrival}`);
    }
  }
  const site = activeSite ? `&site=${activeSite.lat.toFixed(5)},${activeSite.lon.toFixed(5)}` : '';
  const glide = activeGlide
    ? `&glide=${activeGlide.from.lat.toFixed(5)},${activeGlide.from.lon.toFixed(5)}${activeGlide.to ? `&glideTo=${activeGlide.to.lat.toFixed(5)},${activeGlide.to.lon.toFixed(5)}` : ''}`
    : '';
  // Last, so the readable part of a link comes first.
  const route = state.route ? `&${new URLSearchParams({ route: state.route })}` : '';
  return `${pathname}?${params}${site}${glide}${route}`;
}
