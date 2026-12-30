import { signal, type Signal } from '@preact/signals';
import type { ExpressionSpecification, FilterSpecification, LayerSpecification, StyleSpecification } from 'maplibre-gl';
import { WEATHER_CEILING_ID } from '@av/client';
import { DEFAULT_THEME, themeOption, type MapTheme } from '../../themes/registry';
import type { BasemapTokens } from '../../themes/theme';
import type { ChannelView, MapChannel } from '../../channels/channel';
import { DEM_TILE_SIZE, DEM_TILES } from './dem';
import { parseSatelliteChoice, type SatelliteChoice, type SatelliteTileMode } from '../navigation/url-state';

export { parseSatelliteChoice, type SatelliteChoice, type SatelliteTileMode };

/** DEM ceiling during gestures and on constrained links. */
export const DEM_BASE_ZOOM = 15;
const VECTOR_SOURCE_ID = 'openmaptiles';
export const VECTOR_TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
export const GLYPHS_URL = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
export const SPRITE_URL = 'https://tiles.openfreemap.org/sprites/ofm_f384/ofm';
const TERRAIN_BG_ID = 'terrain-background';
export const TERRAIN_RELIEF_ID = 'terrain-relief';
export const TERRAIN_BACKDROP_ID = 'terrain-backdrop';
const TERRAIN_HILLSHADE_BASE_ID = 'terrain-hillshade-base';
export const TERRAIN_SOURCE_ID = 'terrain-dem';
export const SATELLITE_SOURCE_ID = 'satellite-imagery';
/** @internal */
export const SATELLITE_LAYER_ID = 'satellite-raster';
export const SATELLITE_TILES = import.meta.env.VITE_SATELLITE_TILES ?? '';
export const SATELLITE_CREDIT = import.meta.env.VITE_SATELLITE_CREDIT ?? 'Satellite imagery';
const CC_BY_CREDIT = '<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank">CC BY 4.0</a>, modified';
const NOAA_CREDIT = 'NOAA', DWD_CREDIT = `DWD (${CC_BY_CREDIT})`, METEOSWISS_CREDIT = `Source: MeteoSwiss (${CC_BY_CREDIT})`;
const MODEL_CREDITS: Readonly<Record<string, string>> = {
  gfs: NOAA_CREDIT, rrfs: NOAA_CREDIT, 'icon-eu': DWD_CREDIT, icon: DWD_CREDIT, 'icon-ch1': METEOSWISS_CREDIT, 'icon-ch2': METEOSWISS_CREDIT,
  hrdps: 'ECCC (<a href="https://eccc-msc.github.io/open-data/en/licence/" target="_blank">Data Servers End-use Licence</a>)',
  'av-wrf': `WRF · ${DWD_CREDIT}`, 'wrf-va-1km': `WRF · ${NOAA_CREDIT}`, 'wrf-nz-alps-1p5km': `WRF · ${DWD_CREDIT}`
};

/** Forecast data attribution HTML required by `model`'s licence. */
export function modelCreditHtml(model: string | null | undefined): string | undefined {
  return model ? MODEL_CREDITS[model] : undefined;
}
const DEFAULT_SATELLITE_MAX_ZOOM = 19;
const DEFAULT_SEASONAL_MAX_ZOOM = 14;
const WATER_FILL_ID = 'water';

const QUARTERS: readonly ['q1', 'q2', 'q3', 'q4'] = ['q1', 'q2', 'q3', 'q4'];
const VALID_MODES: readonly SatelliteTileMode[] = ['base', 'q1', 'q2', 'q3', 'q4'];
const SAT_SEASON_OPTIONS: readonly (readonly [SatelliteChoice, string, string])[] = [
  ['base', 'Clear', 'Cloud-free aerial'],
  ['auto', 'Auto', 'Prior-year quarter'],
  ['q1', 'Q1', 'Jan-Mar'],
  ['q2', 'Q2', 'Apr-Jun'],
  ['q3', 'Q3', 'Jul-Sep'],
  ['q4', 'Q4', 'Oct-Dec']
];

const HTML_ESC: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escHtml = (s: string) => s.replace(/[&<>"']/g, ch => HTML_ESC[ch]!);
const SAFE_LINK_RE = /<a\s+href="(https:\/\/[^"<>\s]+)"(?:\s+target="_blank")?(?:\s+rel="[^"]*")?\s*>([^<]{1,120})<\/a>/gi;

/** Sanitizes network attribution strings to plain text and HTTPS `<a>` links with `rel="noopener noreferrer"`. */
export function sanitizeAttributionHtml(raw: string): string {
  const trimmed = raw.trim().slice(0, 400);
  let out = '', last = 0;
  for (const match of trimmed.matchAll(SAFE_LINK_RE)) {
    const idx = match.index ?? 0;
    out += escHtml(trimmed.slice(last, idx));
    let safeHref: string | null = null;
    try {
      const u = new URL(match[1]!);
      if (u.protocol === 'https:' && !u.username && !u.password) safeHref = escHtml(u.href);
    } catch { /* ignore malformed URL */ }
    const label = escHtml(match[2]!);
    out += safeHref ? `<a href="${safeHref}" target="_blank" rel="noopener noreferrer">${label}</a>` : label;
    last = idx + match[0].length;
  }
  out += escHtml(trimmed.slice(last));
  return out || 'Satellite imagery';
}

/** Single owner for map/legend theme contrast over dark satellite imagery. */
export function effectiveMapTheme(theme: MapTheme, satellite = false): MapTheme {
  return satellite ? 'slate' : theme;
}

interface SatelliteMetaSource {
  readonly attribution: string;
  readonly minZoom: number;
  readonly maxZoom: number;
  readonly bounds?: readonly (readonly [number, number, number, number])[];
  readonly seasons?: readonly SatelliteTileMode[];
}

interface SatelliteMeta {
  readonly maxZoom: number;
  readonly seasonalMaxZoom: number;
  readonly tileSize: 256 | 512;
  readonly seasons: boolean;
  readonly attribution: string;
  readonly sources: readonly SatelliteMetaSource[];
}

let metaState: {
  readonly byUrl: Map<string, SatelliteMeta>;
  readonly loading: Map<string, { readonly listeners: Set<() => void>; readonly promise: Promise<void> }>;
  readonly listeners: Set<() => void>;
  readonly revision: Signal<number>;
} | null = null;

function metaStore() {
  return (metaState ??= {
    byUrl: new Map(),
    loading: new Map(),
    listeners: new Set(),
    revision: signal(0)
  });
}

function satelliteMetaUrl(tilesUrl: string): string | null {
  const idx = tilesUrl.indexOf('/v1/satellite/');
  return idx >= 0 ? `${tilesUrl.slice(0, idx)}/v1/satellite/meta` : null;
}

function getMeta(tilesUrl = SATELLITE_TILES): SatelliteMeta | undefined {
  const metaUrl = satelliteMetaUrl(tilesUrl);
  return metaUrl ? metaStore().byUrl.get(metaUrl) : undefined;
}

/** Reactive read of whether the configured `@av/tiles` catalog offers seasonal `q1`–`q4` modes. */
export function satelliteSeasonsAvailable(tilesUrl = SATELLITE_TILES): boolean {
  void metaStore().revision.value;
  return getMeta(tilesUrl)?.seasons ?? false;
}

/** Reactive seasonal choices (`Clear`, `Auto`, `Q1`–`Q4`) once `/v1/satellite/meta` confirms seasonal coverage, or null. */
export function satelliteSeasonOptions(isOnline = true, tilesUrl = SATELLITE_TILES): readonly (readonly [SatelliteChoice, string, string])[] | null {
  if (!tilesUrl) return null;
  if (isOnline) ensureSatelliteMeta(undefined, tilesUrl);
  return satelliteSeasonsAvailable(tilesUrl) ? SAT_SEASON_OPTIONS : null;
}

export function resolveSatelliteMode(
  choice: SatelliteChoice | undefined,
  validTime?: string | null,
  seasons?: boolean,
  tilesUrl = SATELLITE_TILES
): SatelliteTileMode {
  const meta = getMeta(tilesUrl);
  const allowed = seasons ?? (meta ? meta.seasons : satelliteMetaUrl(tilesUrl) !== null);
  if (!allowed || !choice || choice === 'base') return 'base';
  if (choice !== 'auto') return choice;
  const parsed = validTime ? Date.parse(validTime) : NaN;
  const month = new Date(Number.isFinite(parsed) ? parsed : Date.now()).getUTCMonth();
  return QUARTERS[Math.floor(month / 3)] ?? 'q3';
}

export function satelliteTileUrl(template: string, mode: SatelliteTileMode): string {
  if (template.includes('{mode}')) return template.replaceAll('{mode}', mode);
  if (mode !== 'base' && template.includes('/v1/satellite/{z}/')) {
    return template.replace('/v1/satellite/{z}/', `/v1/satellite/${mode}/{z}/`);
  }
  return template;
}

function boxesOverlap(view: readonly [number, number, number, number], region: readonly [number, number, number, number]): boolean {
  const [vw, vs, ve, vn] = view, [rw, rs, re, rn] = region;
  if (vn <= rs || vs >= rn) return false;
  if (ve - vw >= 360) return true;
  const norm = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;
  const w = norm(vw), e = norm(ve);
  const segOverlap = (aw: number, ae: number, bw: number, be: number) => aw < be && ae > bw;
  const vSegs: readonly (readonly [number, number])[] = w <= e ? [[w, e]] : [[w, 180], [-180, e]];
  const rSegs: readonly (readonly [number, number])[] = rw <= re ? [[rw, re]] : [[rw, 180], [-180, re]];
  return vSegs.some(([aw, ae]) => rSegs.some(([bw, be]) => segOverlap(aw, ae, bw, be)));
}

function parseMetaPayload(raw: unknown): SatelliteMeta | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const clamp = (v: unknown, fb: number) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 20 ? v : fb;
  const maxZoom = clamp(obj.maxZoom, DEFAULT_SATELLITE_MAX_ZOOM);
  const seasonalMaxZoom = clamp(obj.seasonalMaxZoom, Math.min(maxZoom, DEFAULT_SEASONAL_MAX_ZOOM));
  const tileSize: 256 | 512 = obj.tileSize === 512 ? 512 : 256;
  const seasons = obj.seasons === true;
  const attribution = typeof obj.attribution === 'string' ? sanitizeAttributionHtml(obj.attribution) : SATELLITE_CREDIT;
  const rawSources = Array.isArray(obj.sources) ? obj.sources : [];
  const sources: SatelliteMetaSource[] = [];
  for (const item of rawSources) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.attribution !== 'string' || !rec.attribution.trim()) continue;
    const minZ = clamp(rec.minZoom, 0), maxZ = clamp(rec.maxZoom, maxZoom);
    if (minZ > maxZ) continue;
    let bounds: (readonly [number, number, number, number])[] | undefined;
    if (Array.isArray(rec.bounds)) {
      const validBoxes = rec.bounds.filter((b): b is [number, number, number, number] =>
        Array.isArray(b) && b.length === 4 && b.every(n => typeof n === 'number' && Number.isFinite(n)));
      if (validBoxes.length) bounds = validBoxes;
    }
    let srcSeasons: SatelliteTileMode[] | undefined;
    if (Array.isArray(rec.seasons)) {
      const validSeasons = rec.seasons.filter((s): s is SatelliteTileMode => typeof s === 'string' && (VALID_MODES as readonly string[]).includes(s));
      if (validSeasons.length) srcSeasons = validSeasons;
    }
    sources.push({
      attribution: sanitizeAttributionHtml(rec.attribution),
      minZoom: minZ,
      maxZoom: maxZ,
      ...(bounds ? { bounds } : {}),
      ...(srcSeasons ? { seasons: srcSeasons } : {})
    });
  }
  return { maxZoom, seasonalMaxZoom, tileSize, seasons, attribution, sources };
}

/**
 * Lazily loads and validates `/v1/satellite/meta` when Satellite or Layers opens; retries automatically after transient failures.
 * Returns the in-flight promise while metadata is loading, or `null` when metadata is already cached or inapplicable.
 */
export function ensureSatelliteMeta(onLoaded?: () => void, tilesUrl = SATELLITE_TILES): Promise<void> | null {
  const metaUrl = satelliteMetaUrl(tilesUrl);
  if (!metaUrl) return null;
  const store = metaStore();
  if (store.byUrl.has(metaUrl)) return null;
  if (typeof fetch !== 'function') return null;
  const existing = store.loading.get(metaUrl);
  if (existing) {
    if (onLoaded) existing.listeners.add(onLoaded);
    return existing.promise;
  }
  const listeners = new Set<() => void>(onLoaded ? [onLoaded] : []);
  const promise = fetch(metaUrl, { signal: AbortSignal.timeout(8_000) })
    .then(res => res.ok ? res.json() : null)
    .then((data: unknown) => {
      store.loading.delete(metaUrl);
      const parsed = parseMetaPayload(data);
      if (!parsed) return;
      store.byUrl.set(metaUrl, parsed);
      store.revision.value++;
      for (const fn of listeners) {
        try { fn(); } catch { /* isolate caller */ }
      }
      for (const fn of store.listeners) {
        try { fn(); } catch { /* isolate caller */ }
      }
    }, () => { store.loading.delete(metaUrl); });
  store.loading.set(metaUrl, { listeners, promise });
  return promise;
}

/** Active licence attributions for the current camera bounds, zoom (clamped to overzoomed source ceiling), and mode. */
export function satelliteCreditsForView(
  bounds: readonly [number, number, number, number] | null,
  zoom: number,
  mode: SatelliteTileMode,
  tilesUrl = SATELLITE_TILES
): readonly string[] {
  const meta = getMeta(tilesUrl);
  const fallback = meta?.attribution ?? sanitizeAttributionHtml(SATELLITE_CREDIT);
  if (!meta?.sources.length) return [fallback];
  const ceiling = mode === 'base' ? meta.maxZoom : meta.seasonalMaxZoom;
  const effectiveZoom = Math.min(ceiling, Math.floor(zoom));
  const credits: string[] = [];
  for (const s of meta.sources) {
    if (zoom + 1 < s.minZoom || effectiveZoom > s.maxZoom) continue;
    if (s.seasons && !s.seasons.includes(mode)) continue;
    if (s.bounds && bounds && !s.bounds.some(box => boxesOverlap(bounds, box))) continue;
    if (!credits.includes(s.attribution)) credits.push(s.attribution);
  }
  return credits.length ? credits : [fallback];
}

export function satelliteActive(view: { readonly satelliteVisible?: boolean }, isOnline = true, tiles = SATELLITE_TILES): boolean {
  return Boolean(tiles && view.satelliteVisible && isOnline);
}

const HILLSHADE = {
  'hillshade-method': 'multidirectional' as const,
  'hillshade-illumination-direction': [315, 270, 355, 30],
  'hillshade-illumination-altitude': [30, 35, 35, 45]
};

function hillshadeRamp(low: number | ExpressionSpecification, high: number | ExpressionSpecification): ExpressionSpecification {
  return ['interpolate', ['linear'], ['zoom'], 12, low, 15, high];
}

function multidirectionalColorRamp([low, high]: readonly [string, string]): ExpressionSpecification {
  return hillshadeRamp(['literal', [low, low, low, low]], ['literal', [high, high, high, high]]);
}

const NAME_EXPR: ExpressionSpecification = ['coalesce', ['get', 'name:en'], ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']];
const LINE_GEOM: ExpressionSpecification = ['==', ['geometry-type'], 'LineString'];
const POINT_GEOM: ExpressionSpecification = ['==', ['geometry-type'], 'Point'];
const NOT_TUNNEL: ExpressionSpecification = ['!=', ['get', 'brunnel'], 'tunnel'];
const NOT_BRUNNEL: ExpressionSpecification = ['!', ['in', ['get', 'brunnel'], ['literal', ['bridge', 'tunnel']]]];
const MAJOR_ROAD_CLASS: ExpressionSpecification = ['match', ['get', 'class'], ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'], true, false];
const SECONDARY_TERTIARY_CLASS: ExpressionSpecification = ['match', ['get', 'class'], ['secondary', 'tertiary'], true, false];
const TRUNK_PRIMARY_CLASS: ExpressionSpecification = ['match', ['get', 'class'], ['trunk', 'primary'], true, false];
const PEAK_CLASS: ExpressionSpecification = ['match', ['get', 'class'], ['peak', 'volcano'], true, false];
const PEAK_LABEL_EXPR: ExpressionSpecification = [
  'case',
  ['all', ['has', 'name'], ['has', 'ele']],
  ['concat', NAME_EXPR, '\n▲\n', ['to-string', ['get', 'ele']], 'm'],
  ['has', 'name'],
  ['concat', NAME_EXPR, '\n▲'],
  '▲'
];

function expWidth(base: number, ...stops: number[]): unknown[] {
  return ['interpolate', ['exponential', base], ['zoom'], ...stops];
}

function lineLayer(
  id: string,
  sourceLayer: string,
  filter: FilterSpecification,
  paint: Record<string, unknown>,
  options: { minzoom?: number; cap?: 'butt' | 'round' | 'square'; join?: 'bevel' | 'miter' | 'round' } = {}
): LayerSpecification {
  const layer: Record<string, unknown> = {
    id,
    type: 'line',
    source: VECTOR_SOURCE_ID,
    'source-layer': sourceLayer,
    filter,
    layout: { 'line-cap': options.cap ?? 'round', 'line-join': options.join ?? 'round' },
    paint
  };
  if (options.minzoom !== undefined) layer.minzoom = options.minzoom;
  return layer as LayerSpecification;
}

function aeroLayer(
  id: string,
  minzoom: number,
  filter: FilterSpecification,
  iconImage: string,
  textField: unknown[],
  t: BasemapTokens,
  maxzoom?: number
): LayerSpecification {
  const layer: Record<string, unknown> = {
    id,
    type: 'symbol',
    source: VECTOR_SOURCE_ID,
    'source-layer': 'aerodrome_label',
    minzoom,
    filter,
    layout: {
      'text-font': ['Noto Sans Regular'],
      'text-size': ['interpolate', ['linear'], ['zoom'], 8, 11, 14, 13],
      'icon-image': iconImage,
      'text-field': textField,
      'text-offset': [0, 0.4],
      'icon-allow-overlap': true,
      'text-anchor': 'top'
    },
    paint: { 'text-color': t.aeroText, 'text-halo-color': t.textHalo, 'text-halo-width': 2 }
  };
  if (maxzoom !== undefined) layer.maxzoom = maxzoom;
  return layer as LayerSpecification;
}

function placeLayer(
  id: string,
  minzoom: number,
  filter: FilterSpecification,
  layout: Record<string, unknown>,
  t: BasemapTokens,
  maxzoom?: number
): LayerSpecification {
  const layer: Record<string, unknown> = {
    id,
    type: 'symbol',
    source: VECTOR_SOURCE_ID,
    'source-layer': 'place',
    minzoom,
    filter,
    layout: { 'text-field': NAME_EXPR, ...layout },
    paint: { 'text-color': t.placeText, 'text-halo-color': t.textHalo, 'text-halo-width': 2 }
  };
  if (maxzoom !== undefined) layer.maxzoom = maxzoom;
  return layer as LayerSpecification;
}

function basemapTokens(theme: MapTheme, satellite = false): BasemapTokens {
  if (!satellite) return themeOption(theme).basemap;
  return {
    ...themeOption('slate').basemap,
    roadMajor: 'rgba(226, 238, 252, 0.56)',
    roadMinor: 'rgba(203, 213, 225, 0.36)',
    roadCase: 'rgba(8, 13, 22, 0.68)',
    waterway: 'rgba(96, 165, 250, 0.55)'
  };
}

function basemapLayers(theme: MapTheme, hidden = false, satellite = false): LayerSpecification[] {
  const t = basemapTokens(theme, satellite);
  const layout = hidden ? { visibility: 'none' as const } : undefined;
  return [
    { id: TERRAIN_BG_ID, type: 'background', paint: { 'background-color': t.ocean } },
    { id: TERRAIN_RELIEF_ID, type: 'color-relief', source: TERRAIN_SOURCE_ID, layout, paint: { 'color-relief-color': t.relief, 'color-relief-opacity': 1 } },
    {
      id: TERRAIN_HILLSHADE_BASE_ID,
      type: 'hillshade',
      source: TERRAIN_SOURCE_ID,
      layout,
      paint: {
        ...HILLSHADE,
        'hillshade-shadow-color': [t.baseShadow, t.baseShadow, t.baseShadow, t.baseShadow],
        'hillshade-highlight-color': [t.baseHighlight, t.baseHighlight, t.baseHighlight, t.baseHighlight],
        'hillshade-accent-color': t.baseAccent,
        'hillshade-exaggeration': t.baseExaggeration
      }
    },
    {
      id: WATER_FILL_ID,
      type: 'fill',
      source: VECTOR_SOURCE_ID,
      'source-layer': 'water',
      filter: ['all', ['!=', ['get', 'intermittent'], 1], NOT_TUNNEL],
      paint: { 'fill-color': t.ocean }
    },
    {
      id: WEATHER_CEILING_ID,
      type: 'hillshade',
      source: TERRAIN_SOURCE_ID,
      layout,
      paint: {
        ...HILLSHADE,
        'hillshade-illumination-anchor': 'map',
        'hillshade-shadow-color': multidirectionalColorRamp(t.topShadow),
        'hillshade-highlight-color': multidirectionalColorRamp(t.topHighlight),
        'hillshade-accent-color': t.topAccent,
        'hillshade-exaggeration': hillshadeRamp(...t.topExaggeration)
      }
    },
    ...buildOverlayLayers(t)
  ];
}

function buildOverlayLayers(t: BasemapTokens): LayerSpecification[] {
  const majorWidth = expWidth(1.4, 6, 0.5, 20, 13);
  const majorCaseWidth = expWidth(1.4, 6, 1, 20, 15);
  return [
    lineLayer('waterway', 'waterway', ['all', LINE_GEOM, NOT_BRUNNEL], {
      'line-color': t.waterway,
      'line-width': expWidth(1.3, 9, 0.6, 20, 6)
    }),
    lineLayer('tunnel_major_case', 'transportation', ['all', LINE_GEOM, ['==', ['get', 'brunnel'], 'tunnel'], MAJOR_ROAD_CLASS], {
      'line-color': t.roadCase,
      'line-dasharray': [0.3, 0.15],
      'line-width': expWidth(1.4, 6, 1.2, 20, 15)
    }, { cap: 'butt', join: 'miter' }),
    lineLayer('road_minor-case', 'transportation', ['all', LINE_GEOM, NOT_BRUNNEL, ['==', ['get', 'class'], 'minor']], {
      'line-color': t.roadCase,
      'line-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0, 12.5, 1],
      'line-width': expWidth(1.4, 10, 1, 20, 15)
    }),
    lineLayer('road_secondary_tertiary-case', 'transportation', ['all', LINE_GEOM, NOT_BRUNNEL, SECONDARY_TERTIARY_CLASS], {
      'line-color': t.roadCase,
      'line-width': expWidth(1.4, 8, 1.5, 20, 17)
    }),
    lineLayer('road_trunk_primary-case', 'transportation', ['all', LINE_GEOM, NOT_BRUNNEL, TRUNK_PRIMARY_CLASS], {
      'line-color': t.roadCase,
      'line-width': majorCaseWidth
    }),
    lineLayer('road_major_motorway-case', 'transportation', ['all', LINE_GEOM, NOT_BRUNNEL, ['==', ['get', 'class'], 'motorway']], {
      'line-color': t.roadCase,
      'line-width': majorCaseWidth
    }),
    lineLayer('tunnel_major', 'transportation', ['all', LINE_GEOM, ['==', ['get', 'brunnel'], 'tunnel'], MAJOR_ROAD_CLASS], {
      'line-color': t.roadMajor,
      'line-width': majorWidth
    }, { join: 'miter' }),
    lineLayer('road_minor', 'transportation', ['all', LINE_GEOM, NOT_BRUNNEL, ['==', ['get', 'class'], 'minor']], {
      'line-color': t.roadMinor,
      'line-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0, 12.5, 1],
      'line-width': expWidth(1.4, 13, 0.5, 20, 13)
    }),
    lineLayer('road_secondary_tertiary', 'transportation', ['all', LINE_GEOM, NOT_BRUNNEL, SECONDARY_TERTIARY_CLASS], {
      'line-color': t.roadMajor,
      'line-width': expWidth(1.4, 8, 0.5, 20, 13)
    }),
    lineLayer('road_trunk_primary', 'transportation', ['all', LINE_GEOM, NOT_BRUNNEL, TRUNK_PRIMARY_CLASS], {
      'line-color': t.roadMajor,
      'line-width': majorWidth
    }),
    lineLayer('road_major_motorway', 'transportation', ['all', LINE_GEOM, NOT_BRUNNEL, ['==', ['get', 'class'], 'motorway']], {
      'line-color': t.roadMajor,
      'line-width': majorWidth
    }),
    lineLayer('railway', 'transportation', ['all', LINE_GEOM, ['==', ['get', 'class'], 'rail'], NOT_TUNNEL], {
      'line-color': t.railway,
      'line-width': expWidth(1.4, 14, 0.4, 15, 0.75, 20, 2)
    }, { minzoom: 11 }),
    lineLayer('bridge_major_case', 'transportation', ['all', LINE_GEOM, ['==', ['get', 'brunnel'], 'bridge'], MAJOR_ROAD_CLASS], {
      'line-color': t.roadCase,
      'line-width': majorCaseWidth
    }, { cap: 'butt', join: 'miter' }),
    lineLayer('bridge_major', 'transportation', ['all', LINE_GEOM, ['==', ['get', 'brunnel'], 'bridge'], MAJOR_ROAD_CLASS], {
      'line-color': t.roadMajor,
      'line-width': majorWidth
    }, { join: 'miter' }),
    lineLayer('admin_sub', 'boundary', ['all', ['>=', ['get', 'admin_level'], 3], ['<=', ['get', 'admin_level'], 6], ['!=', ['get', 'maritime'], 1]], {
      'line-color': t.borderMinor,
      'line-dasharray': [3, 1, 1, 1],
      'line-width': expWidth(1.4, 4, 0.4, 5, 1, 12, 1.8)
    }, { minzoom: 4 }),
    lineLayer('admin_disputed', 'boundary', ['all', ['==', ['get', 'admin_level'], 2], ['==', ['get', 'disputed'], 1], ['!=', ['get', 'maritime'], 1]], {
      'line-color': t.borderMajor,
      'line-dasharray': [1.5, 1.5],
      'line-width': expWidth(1.1, 3, 0.5, 10, 2)
    }),
    lineLayer('admin_country', 'boundary', ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'disputed'], 1], ['!=', ['get', 'maritime'], 1]], {
      'line-color': t.borderMajor,
      'line-width': expWidth(1.1, 3, 0.5, 10, 2)
    }),
    aeroLayer('aero-strip', 10, ['all', ['!', ['has', 'icao']], ['!', ['has', 'iata']]], 'airfield_11', NAME_EXPR, t),
    aeroLayer('aero-minor', 9, ['all', ['has', 'icao'], ['!', ['has', 'iata']]], 'airfield_11', ['coalesce', ['get', 'icao'], NAME_EXPR], t, 14),
    aeroLayer('aero-major', 8, ['any', ['has', 'iata'], ['has', 'icao']], 'airport_11', ['coalesce', ['get', 'iata'], ['get', 'icao'], NAME_EXPR], t),
    {
      id: 'peak-minor',
      type: 'symbol',
      source: VECTOR_SOURCE_ID,
      'source-layer': 'mountain_peak',
      minzoom: 11,
      filter: PEAK_CLASS,
      layout: {
        'text-font': ['Noto Sans Regular'],
        'text-size': 11,
        'text-field': PEAK_LABEL_EXPR,
        'text-max-width': 6,
        'text-offset': [0, 0.5],
        'text-anchor': 'top'
      },
      paint: { 'text-color': t.peakText, 'text-halo-color': t.textHalo, 'text-halo-width': 2 }
    },
    {
      id: 'peak-main',
      type: 'symbol',
      source: VECTOR_SOURCE_ID,
      'source-layer': 'mountain_peak',
      minzoom: 9,
      maxzoom: 11,
      filter: ['all', PEAK_CLASS, ['<=', ['coalesce', ['get', 'rank'], 1], 2]],
      layout: {
        'text-font': ['Noto Sans Regular'],
        'text-size': 11,
        'text-field': PEAK_LABEL_EXPR,
        'text-max-width': 6,
        'text-offset': [0, 0.5],
        'text-anchor': 'top'
      },
      paint: { 'text-color': t.peakText, 'text-halo-color': t.textHalo, 'text-halo-width': 2 }
    },
    {
      id: 'waterway-name',
      type: 'symbol',
      source: VECTOR_SOURCE_ID,
      'source-layer': 'waterway',
      minzoom: 11,
      filter: ['all', LINE_GEOM, ['has', 'name']],
      layout: {
        'text-font': ['Noto Sans Italic'],
        'text-size': 12,
        'text-field': NAME_EXPR,
        'text-max-width': 5,
        'text-rotation-alignment': 'map',
        'symbol-placement': 'line',
        'symbol-spacing': 350
      },
      paint: { 'text-color': t.waterText, 'text-halo-color': t.waterHalo, 'text-halo-width': 1.5 }
    },
    {
      id: 'lake-label',
      type: 'symbol',
      source: VECTOR_SOURCE_ID,
      'source-layer': 'water_name',
      minzoom: 9,
      filter: ['all', ['==', ['get', 'class'], 'lake'], ['has', 'name']],
      layout: {
        'text-font': ['Noto Sans Italic'],
        'text-size': 12,
        'text-field': NAME_EXPR,
        'text-max-width': 5,
        'text-rotation-alignment': 'map'
      },
      paint: { 'text-color': t.waterText, 'text-halo-color': t.waterHalo, 'text-halo-width': 1.5 }
    },
    {
      id: 'sea-ocean',
      type: 'symbol',
      source: VECTOR_SOURCE_ID,
      'source-layer': 'water_name',
      minzoom: 3,
      filter: ['all', ['match', ['get', 'class'], ['ocean', 'sea', 'bay', 'gulf'], true, false], ['has', 'name']],
      layout: {
        'text-font': ['Noto Sans Italic'],
        'text-size': 13,
        'text-field': NAME_EXPR,
        'text-max-width': 6,
        'text-letter-spacing': 0.15,
        'text-rotation-alignment': 'map'
      },
      paint: { 'text-color': t.waterText, 'text-halo-color': t.waterHalo, 'text-halo-width': 1.5 }
    },
    {
      id: 'park-label',
      type: 'symbol',
      source: VECTOR_SOURCE_ID,
      'source-layer': 'park',
      minzoom: 8,
      filter: ['all', POINT_GEOM, ['has', 'name']],
      layout: {
        'text-font': ['Noto Sans Regular'],
        'text-size': 11,
        'text-max-width': 6,
        'text-field': NAME_EXPR,
        'text-anchor': 'center'
      },
      paint: { 'text-color': t.poiText, 'text-halo-color': t.textHalo, 'text-halo-width': 1.5, 'text-halo-blur': 1 }
    },
    {
      id: 'poi-level-1',
      type: 'symbol',
      source: VECTOR_SOURCE_ID,
      'source-layer': 'poi',
      minzoom: 14,
      filter: ['all', POINT_GEOM, ['has', 'name'], ['<=', ['coalesce', ['get', 'rank'], 20], 14]],
      layout: {
        'text-padding': 2,
        'text-font': ['Noto Sans Regular'],
        'text-anchor': 'top',
        'text-field': NAME_EXPR,
        'text-offset': [0, 0.6],
        'text-size': 11,
        'text-max-width': 9
      },
      paint: { 'text-color': t.poiText, 'text-halo-color': t.textHalo, 'text-halo-width': 1, 'text-halo-blur': 0.5 }
    },
    {
      id: 'road_major_label',
      type: 'symbol',
      source: VECTOR_SOURCE_ID,
      'source-layer': 'transportation_name',
      minzoom: 11,
      filter: ['all', LINE_GEOM, MAJOR_ROAD_CLASS, ['has', 'name']],
      layout: {
        'text-size': ['interpolate', ['linear'], ['zoom'], 11, 8, 14, 11],
        'text-max-angle': 30,
        'text-transform': 'uppercase',
        'symbol-spacing': 320,
        'text-font': ['Noto Sans Regular'],
        'symbol-placement': 'line',
        'text-rotation-alignment': 'map',
        'text-letter-spacing': 0.05,
        'text-field': NAME_EXPR
      },
      paint: { 'text-color': t.poiText, 'text-halo-color': t.textHalo, 'text-halo-width': 1 }
    },
    {
      id: 'highway-shield',
      type: 'symbol',
      source: VECTOR_SOURCE_ID,
      'source-layer': 'transportation_name',
      minzoom: 8,
      filter: ['all', LINE_GEOM, ['has', 'ref'], ['<=', ['get', 'ref_length'], 6], ['match', ['get', 'network'], ['us-interstate', 'us-highway', 'us-state'], false, true]],
      layout: {
        'text-size': 9,
        'icon-image': ['concat', 'road_', ['to-string', ['get', 'ref_length']]],
        'icon-rotation-alignment': 'viewport',
        'symbol-spacing': 200,
        'text-font': ['Noto Sans Regular'],
        'symbol-placement': ['step', ['zoom'], 'point', 11, 'line'],
        'text-rotation-alignment': 'viewport',
        'icon-size': 1,
        'text-field': ['to-string', ['get', 'ref']]
      },
      paint: { 'text-color': '#0d0d0d' }
    },
    {
      id: 'highway-shield-us-interstate',
      type: 'symbol',
      source: VECTOR_SOURCE_ID,
      'source-layer': 'transportation_name',
      minzoom: 7,
      filter: ['all', LINE_GEOM, ['has', 'ref'], ['<=', ['get', 'ref_length'], 6], ['match', ['get', 'network'], ['us-interstate', 'us-highway', 'us-state'], true, false]],
      layout: {
        'text-size': 9,
        'icon-image': [
          'concat',
          ['get', 'network'],
          '_',
          ['to-string', ['case', ['==', ['get', 'network'], 'us-state'], ['get', 'ref_length'], ['min', ['get', 'ref_length'], 3]]]
        ],
        'icon-rotation-alignment': 'viewport',
        'symbol-spacing': 220,
        'text-font': ['Noto Sans Regular'],
        'symbol-placement': ['step', ['zoom'], 'point', 8, 'line'],
        'text-rotation-alignment': 'viewport',
        'icon-size': 1,
        'text-field': ['to-string', ['get', 'ref']]
      },
      paint: { 'text-color': '#0d0d0d' }
    },
    placeLayer('place-village', 10, ['match', ['get', 'class'], ['village', 'hamlet', 'suburb', 'Water'], true, false], {
      'text-font': ['Noto Sans Regular'],
      'text-size': ['interpolate', ['exponential', 1.2], ['zoom'], 10, 11, 15, 16],
      'text-max-width': 7
    }, t),
    placeLayer('place-town', 7, ['==', ['get', 'class'], 'town'], {
      'text-font': ['Noto Sans Regular'],
      'text-size': ['interpolate', ['exponential', 1.2], ['zoom'], 7, 11, 14, 18],
      'text-max-width': 8
    }, t, 15),
    placeLayer('place-city', 4, ['all', ['==', ['get', 'class'], 'city'], ['!=', ['get', 'capital'], 2]], {
      'text-font': ['Noto Sans Bold'],
      'text-size': ['interpolate', ['exponential', 1.2], ['zoom'], 4, 11, 10, 16, 14, 21],
      'text-max-width': 8
    }, t, 14),
    placeLayer('place-capital', 4, ['all', ['==', ['get', 'class'], 'city'], ['==', ['get', 'capital'], 2]], {
      'text-font': ['Noto Sans Bold'],
      'text-size': ['interpolate', ['exponential', 1.2], ['zoom'], 4, 12, 10, 17, 14, 22],
      'text-max-width': 8
    }, t, 14),
    placeLayer('place-state', 4, ['==', ['get', 'class'], 'state'], {
      'text-font': ['Noto Sans Italic'],
      'text-transform': 'uppercase',
      'text-letter-spacing': 0.15,
      'text-size': ['interpolate', ['linear'], ['zoom'], 4, 10, 8, 13],
      'text-max-width': 9
    }, t, 9),
    placeLayer('place-country', 2, ['==', ['get', 'class'], 'country'], {
      'text-font': ['Noto Sans Bold'],
      'text-transform': 'uppercase',
      'text-size': ['interpolate', ['cubic-bezier', 0.2, 0, 0.7, 1], ['zoom'], 1, ['step', ['get', 'rank'], 11, 1, 12, 2, 11], 6, ['step', ['get', 'rank'], 15, 1, 19, 2, 16]],
      'text-max-width': 6.25
    }, t, 8),
    placeLayer('place-continent', 0, ['==', ['get', 'class'], 'continent'], {
      'text-font': ['Noto Sans Bold'],
      'text-transform': 'uppercase',
      'text-size': ['interpolate', ['linear'], ['zoom'], 0, 12, 2, 15],
      'text-max-width': 6.25
    }, t, 2)
  ];
}

/** The basemap's sources, which `map.refreshTiles` reloads once the network returns. */
const CORE_BASEMAP_SOURCES: readonly string[] = [TERRAIN_SOURCE_ID, VECTOR_SOURCE_ID];
const RECONNECT_SOURCES: readonly string[] = [TERRAIN_SOURCE_ID, VECTOR_SOURCE_ID, SATELLITE_SOURCE_ID];
let basemapHost = '';
/** A map `error` or `sourcedata` event from the basemap: its terrain or vector source, sprite or glyphs. */
export function basemapEvent(event: { sourceId?: string; error?: unknown }): boolean {
  if (event.sourceId !== undefined) return CORE_BASEMAP_SOURCES.includes(event.sourceId);
  const { url, status } = (event.error ?? {}) as { url?: unknown; status?: unknown };
  return status !== 404 && typeof url === 'string' && url.startsWith(basemapHost ||= new URL(VECTOR_TILEJSON_URL).origin);
}

/** Basemap health: down after `threshold` failures within `windowMs` with no tile loaded in that window. */
type ReconnectMap = {
  getSource(id: string): { loaded(): boolean; setUrl?(url: string): unknown } | undefined;
  refreshTiles(id: string): void;
};
/**
 * MapLibre retries a failed tile only when the camera moves, so the network's return reloads the basemap: tiles that failed
 * offline as well as online, and the vector TileJSON when it never arrived. Call with each online reading.
 */
export function basemapReconnect(map: ReconnectMap, online: boolean): (online: boolean) => void {
  let was = online;
  return (up) => {
    const back = up && !was;
    was = up;
    if (!back) return;
    for (const id of RECONNECT_SOURCES) {
      const source = map.getSource(id);
      if (!source) continue;
      if (!source.loaded() && id === VECTOR_SOURCE_ID && source.setUrl) source.setUrl(VECTOR_TILEJSON_URL);
      else map.refreshTiles(id);
    }
  };
}

export function basemapHealth(windowMs = 30_000, threshold = 3): { fail(at: number): boolean; ok(at: number): void } {
  let fails: number[] = [], okAt = -Infinity;
  return {
    fail(at) { fails = [...fails.filter(t => at - t < windowMs), at]; return fails.length >= threshold && at - okAt >= windowMs; },
    ok(at) { okAt = at; fails = []; }
  };
}

/**
 * Builds the MapLibre style specification for a soaring theme over DEM terrain and OpenFreeMap vectors.
 * `terrainHidden` leaves the DEM layers hidden, so no DEM tile loads until `showTerrain`.
 */
export function compositeBasemapStyle(theme: MapTheme = DEFAULT_THEME, terrainHidden = false): StyleSpecification {
  return {
    version: 8,
    glyphs: GLYPHS_URL,
    sprite: SPRITE_URL,
    sources: {
      [TERRAIN_SOURCE_ID]: {
        type: 'raster-dem',
        tiles: DEM_TILES,
        tileSize: DEM_TILE_SIZE,
        maxzoom: DEM_BASE_ZOOM,
        encoding: 'terrarium',
        attribution: '<a href="https://mapterhorn.com/attribution">© Mapterhorn</a>'
      },
      [VECTOR_SOURCE_ID]: {
        type: 'vector',
        url: VECTOR_TILEJSON_URL
      }
    },
    layers: basemapLayers(theme, terrainHidden)
  };
}

let terrainRevealed: WeakSet<object> | undefined;
let satelliteMountedVisible: WeakSet<object> | undefined;

/** Shows the DEM layers `compositeBasemapStyle` hid; keeps `av-hillshade-top` hidden while Satellite is visible over DEM relief. */
export function showTerrain(map: { getLayer(id: string): unknown; setLayoutProperty(layerId: string, name: string, value: unknown): void }): boolean {
  if (!map.getLayer(TERRAIN_RELIEF_ID)) return false;
  (terrainRevealed ??= new WeakSet()).add(map);
  for (const id of [TERRAIN_RELIEF_ID, TERRAIN_HILLSHADE_BASE_ID]) map.setLayoutProperty(id, 'visibility', 'visible');
  if (!satelliteMountedVisible?.has(map)) map.setLayoutProperty(WEATHER_CEILING_ID, 'visibility', 'visible');
  return true;
}

/** Updates terrain, hillshade, water, road, border, and label paint properties in place for `theme`. */
export function applyBasemapTheme(
  map: {
    getLayer(id: string): unknown;
    setPaintProperty?(layerId: string, name: string, value: unknown): void;
  } | null | undefined,
  theme: MapTheme,
  satellite = false
): void {
  if (!map?.setPaintProperty) return;
  if (map.getLayer(TERRAIN_BACKDROP_ID)) map.setPaintProperty(TERRAIN_BACKDROP_ID, 'color-relief-color', themeOption(effectiveMapTheme(theme, satellite)).basemap.relief);
  for (const layer of basemapLayers(theme, false, satellite)) {
    if (!map.getLayer(layer.id) || !('paint' in layer) || !layer.paint) continue;
    const paint = layer.paint as Record<string, unknown>;
    for (const key in paint) {
      if (key.endsWith('-color') || key === 'hillshade-exaggeration') map.setPaintProperty(layer.id, key, paint[key]);
    }
  }
}

type SatelliteMap = {
  getLayer(id: string): unknown;
  getSource?(id: string): unknown;
  addSource?(id: string, source: unknown): void;
  removeSource?(id: string): void;
  addLayer?(layer: unknown, beforeId?: string): void;
  removeLayer?(id: string): void;
  setLayoutProperty?(layerId: string, name: string, value: unknown): void;
  setPaintProperty(layerId: string, name: string, value: unknown): void;
  _update?(): void;
  on?(type: 'style.load', listener: () => void): void;
  off?(type: 'style.load', listener: () => void): void;
} | null | undefined;

/** The basemap as a map channel: mounts satellite imagery lazily over DEM relief and repaints vector layers. */
export class BasemapChannel implements MapChannel {
  private sat = false;
  private choice: SatelliteChoice = 'base';
  private mode: SatelliteTileMode = 'base';
  private mountedUrl = '';
  private mountedTileSize: 256 | 512 = 256;
  private mountedMaxZoom = DEFAULT_SATELLITE_MAX_ZOOM;
  private readonly tiles: string;
  private readonly explicitSeasons: boolean | undefined;
  private readonly isOnline: () => boolean;
  private readonly validTime: () => string | null | undefined;
  private readonly explicitTileSize: 256 | 512 | undefined;
  private readonly explicitMaxZoom: number | undefined;

  constructor(
    private readonly map: SatelliteMap,
    private theme: MapTheme,
    options: {
      tiles?: string;
      seasons?: boolean;
      online?: () => boolean;
      validTime?: () => string | null | undefined;
      tileSize?: 256 | 512;
      maxZoom?: number;
    } = {}
  ) {
    this.tiles = options.tiles ?? SATELLITE_TILES;
    this.explicitSeasons = options.seasons;
    this.isOnline = options.online ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false);
    this.validTime = options.validTime ?? (() => null);
    this.explicitTileSize = options.tileSize;
    this.explicitMaxZoom = options.maxZoom;
    this.map?.on?.('style.load', this.reinstall);
    metaStore().listeners.add(this.onMeta);
  }

  update(view: ChannelView): void {
    const sat = view.satelliteActive ?? satelliteActive(view, this.isOnline(), this.tiles);
    this.choice = view.satelliteSeason ?? this.choice;
    const nextMode = sat ? (view.satelliteMode ?? resolveSatelliteMode(this.choice, this.validTime(), this.explicitSeasons, this.tiles)) : this.mode;
    const nextTheme = effectiveMapTheme(view.theme, sat);
    const themeChanged = nextTheme !== this.theme, satChanged = sat !== this.sat, modeChanged = sat && nextMode !== this.mode;
    if (!themeChanged && !satChanged && !modeChanged) return;
    this.theme = nextTheme;
    this.sat = sat;
    this.mode = nextMode;
    if (sat) ensureSatelliteMeta(undefined, this.tiles);
    if (satChanged || modeChanged) this.syncSatellite();
    if (themeChanged || satChanged) applyBasemapTheme(this.map, nextTheme, sat);
  }

  clear(): void {}
  destroy(): void {
    this.map?.off?.('style.load', this.reinstall);
    metaState?.listeners.delete(this.onMeta);
  }

  private readonly onMeta = (): void => {
    if (!this.sat) return;
    this.mode = resolveSatelliteMode(this.choice, this.validTime(), this.explicitSeasons, this.tiles);
    this.syncSatellite();
  };

  private readonly reinstall = (): void => {
    this.mountedUrl = '';
    if (this.sat) this.syncSatellite();
    applyBasemapTheme(this.map, effectiveMapTheme(this.theme, this.sat), this.sat);
  };

  private targetDimensions(): { tileSize: 256 | 512; maxZoom: number } {
    const meta = getMeta(this.tiles);
    const tileSize = this.explicitTileSize ?? meta?.tileSize ?? 256;
    const baseMax = this.explicitMaxZoom ?? meta?.maxZoom ?? DEFAULT_SATELLITE_MAX_ZOOM;
    const seasonalMax = this.explicitMaxZoom ?? meta?.seasonalMaxZoom ?? Math.min(baseMax, DEFAULT_SEASONAL_MAX_ZOOM);
    return { tileSize, maxZoom: this.mode === 'base' ? baseMax : seasonalMax };
  }

  private syncSatellite(): void {
    const map = this.map;
    if (!map || !map.getLayer(TERRAIN_RELIEF_ID)) return;
    if (this.sat && this.tiles) {
      (satelliteMountedVisible ??= new WeakSet()).add(map);
      const tileUrl = satelliteTileUrl(this.tiles, this.mode);
      const { tileSize, maxZoom } = this.targetDimensions();
      let existing = map.getSource?.(SATELLITE_SOURCE_ID) as {
        maxzoom?: number;
        _options?: { maxzoom?: number };
        setTiles?(tiles: string[]): void;
      } | undefined;
      if (existing && tileSize !== this.mountedTileSize && map.removeLayer && map.removeSource) {
        if (map.getLayer(SATELLITE_LAYER_ID)) map.removeLayer(SATELLITE_LAYER_ID);
        map.removeSource(SATELLITE_SOURCE_ID);
        existing = undefined;
      }
      if (!existing) {
        map.addSource?.(SATELLITE_SOURCE_ID, {
          type: 'raster',
          tiles: [tileUrl],
          tileSize,
          maxzoom: maxZoom
        });
        this.mountedUrl = tileUrl;
        this.mountedTileSize = tileSize;
        this.mountedMaxZoom = maxZoom;
      } else {
        const zoomChanged = this.mountedMaxZoom !== maxZoom;
        if (zoomChanged) {
          existing.maxzoom = maxZoom;
          if (existing._options) existing._options.maxzoom = maxZoom;
          this.mountedMaxZoom = maxZoom;
        }
        if (this.mountedUrl !== tileUrl || zoomChanged) {
          if (existing.setTiles) existing.setTiles([tileUrl]);
          else map._update?.();
          this.mountedUrl = tileUrl;
        }
      }
      if (!map.getLayer(SATELLITE_LAYER_ID)) {
        // Insert above DEM relief/base-hillshade and below water/top-hillshade so cached terrain shows beneath loading or stalled satellite tiles.
        map.addLayer?.({
          id: SATELLITE_LAYER_ID,
          type: 'raster',
          source: SATELLITE_SOURCE_ID,
          paint: { 'raster-fade-duration': 150 }
        }, WATER_FILL_ID);
      }
      map.setLayoutProperty?.(SATELLITE_LAYER_ID, 'visibility', 'visible');
      for (const id of [WATER_FILL_ID, WEATHER_CEILING_ID]) {
        if (map.getLayer(id)) map.setLayoutProperty?.(id, 'visibility', 'none');
      }
      return;
    }
    satelliteMountedVisible?.delete(map);
    if (map.getLayer(SATELLITE_LAYER_ID)) map.setLayoutProperty?.(SATELLITE_LAYER_ID, 'visibility', 'none');
    if (map.getLayer(WATER_FILL_ID)) map.setLayoutProperty?.(WATER_FILL_ID, 'visibility', 'visible');
    if (terrainRevealed?.has(map) && map.getLayer(WEATHER_CEILING_ID)) {
      map.setLayoutProperty?.(WEATHER_CEILING_ID, 'visibility', 'visible');
    }
  }
}

/** Maximum published satellite zoom for `mode` from `/v1/satellite/meta` (single owner with `BasemapChannel`). */
export function satelliteMaxZoom(mode: string, tilesUrl = SATELLITE_TILES): number {
  const meta = getMeta(tilesUrl);
  const baseMax = meta?.maxZoom ?? DEFAULT_SATELLITE_MAX_ZOOM;
  const seasonalMax = meta?.seasonalMaxZoom ?? Math.min(baseMax, DEFAULT_SEASONAL_MAX_ZOOM);
  return mode === 'base' ? baseMax : seasonalMax;
}
