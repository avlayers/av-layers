import { AUTO_MODEL_ID, type UnitSystem } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import type { PointViewMode, WindgramTheme } from '@av/windgram';
import { DEFAULT_THEME, parseMapTheme, type MapTheme } from '../../themes/registry';
import { DEFAULT_CHART_THEME, parseChartTheme } from '../../themes/windgram';
import type { AltitudeReference } from '../../layers/registry';
import { previewUrl } from '../navigation/url-state';
import { queryModel } from '../navigation/query-model';
import { formatSpotSlug, parseSpotSlug } from '../sites/site-slug';
import type { GeoPoint } from '@av/client';

export interface LaunchRoute {
  readonly kind: 'directory' | 'launch';
  /** Raw slug from `/launches/<slug>`, decoded; null on the directory route. */
  readonly slug: string | null;
  /** Parsed coordinates when `slug` is `@lat,lon`, else null. */
  readonly spot: GeoPoint | null;
  readonly country: string | null;
  readonly query: string;
  readonly model: ModelId | null;
  readonly reference: AltitudeReference;
  readonly validTime: string | null;
  readonly span: PointViewMode | null;
  readonly theme: MapTheme | null;
  readonly wgTheme: WindgramTheme | null;
  readonly units: UnitSystem | null;
}

const LAUNCHES_PREFIX = /^\/launches(?:\/([^/?#]+))?\/?$/;

export function parseLaunchRoute(pathname: string, search: string, offline = false): LaunchRoute {
  const params = new URLSearchParams(search);
  const match = LAUNCHES_PREFIX.exec(pathname);
  let slug: string | null = null;
  if (match?.[1]) {
    try { slug = decodeURIComponent(match[1]); } catch { slug = match[1]; }
  }
  const spot = slug ? parseSpotSlug(slug) : null;
  const rawCountry = params.get('country')?.trim().toUpperCase() ?? '';
  const country = /^[A-Z]{2}$/.test(rawCountry) ? rawCountry : null;
  const rawSpan = params.get('span');
  const rawUnits = params.get('units');
  return {
    kind: slug ? 'launch' : 'directory',
    slug,
    spot,
    country,
    query: params.get('q')?.trim() ?? '',
    model: queryModel(params, offline),
    reference: params.get('ref') === 'msl' ? 'msl' : 'agl',
    validTime: params.get('t'),
    span: rawSpan === '1d' || rawSpan === '3d' ? rawSpan : null,
    theme: parseMapTheme(params.get('theme')),
    wgTheme: parseChartTheme(params.get('wg')),
    units: rawUnits === 'metric' || rawUnits === 'imperial' ? rawUnits : null
  };
}

interface LaunchLinkOptions {
  readonly model?: ModelId | null;
  readonly reference?: AltitudeReference;
  readonly validTime?: string | null;
  readonly span?: PointViewMode | null;
  readonly theme?: MapTheme | null;
  readonly wgTheme?: WindgramTheme | null;
  readonly units?: UnitSystem | null;
}

function appendCommonParams(params: URLSearchParams, options: LaunchLinkOptions): void {
  if (options.model && options.model !== AUTO_MODEL_ID) params.set('model', options.model);
  if (options.reference === 'msl') params.set('ref', 'msl');
  if (options.validTime) params.set('t', options.validTime);
  if (options.span && options.span !== '3d') params.set('span', options.span);
  if (options.theme && options.theme !== DEFAULT_THEME) params.set('theme', options.theme);
  if (options.wgTheme && options.wgTheme !== DEFAULT_CHART_THEME) params.set('wg', options.wgTheme);
  if (options.units && options.units !== 'metric') params.set('units', options.units);
}

/** Builds `/launches/<slug>` (or `/launches/@lat,lon`) with optional forecast/display parameters. */
export function launchPageUrl(slugOrPoint: string | GeoPoint, options: LaunchLinkOptions = {}): string {
  const slug = typeof slugOrPoint === 'string' ? slugOrPoint : formatSpotSlug(slugOrPoint);
  const params = new URLSearchParams();
  appendCommonParams(params, options);
  const query = params.toString();
  const safeSlug = /^[a-z0-9@.,-]+$/i.test(slug) ? slug : encodeURIComponent(slug);
  return `/launches/${safeSlug}${query ? `?${query}` : ''}`;
}

/** Builds `/launches` with optional country, search query and display parameters. */
export function launchDirectoryUrl(options: {
  readonly country?: string | null;
  readonly query?: string;
  readonly theme?: MapTheme | null;
  readonly wgTheme?: WindgramTheme | null;
  readonly units?: UnitSystem | null;
} = {}): string {
  const params = new URLSearchParams();
  if (options.country) params.set('country', options.country.toUpperCase());
  if (options.query?.trim()) params.set('q', options.query.trim());
  appendCommonParams(params, options);
  const query = params.toString();
  return `/launches${query ? `?${query}` : ''}`;
}

/** Builds the canonical full-map URL on `/` centered on `point` with its point card open. */
export function mapUrlForLaunch(point: GeoPoint, options: {
  readonly model: ModelId;
  readonly reference: AltitudeReference;
  readonly validTime?: string;
  readonly theme: MapTheme;
  readonly units: UnitSystem;
}): string {
  return previewUrl('/', {
    model: options.model,
    reference: options.reference,
    lat: point.lat,
    lon: point.lon,
    zoom: 12,
    validTime: options.validTime,
    theme: options.theme,
    units: options.units,
    site: { lat: point.lat, lon: point.lon }
  });
}
