import { AUTO_MODEL_ID, type GeoPoint, type UnitSystem } from '@av/client';
import { appendLinkedUnits, parseLinkedUnits, type LinkedUnits } from '../../platform/units';
import type { ModelId } from '@av/contracts/publication';
import type { PointViewMode, WindgramTheme } from '@av/windgram';
import { DEFAULT_THEME, parseMapTheme, type MapTheme } from '../../themes/registry';
import { parseChartTheme } from '../../themes/windgram';
import type { AltitudeReference } from '../../layers/registry';
import { queryModel, queryRun } from '../navigation/query-model';
import { formatSpotSlug, parseSpotSlug } from '../sites/site-slug';
import { appendLaunchParams, normalizeRunId, normalizeValidTime, type LaunchLinkOptions } from './launch-link';

export interface LaunchRoute {
  readonly kind: 'directory' | 'launch';
  /** Raw slug from `/launches/<slug>`, decoded; null on the directory route. */
  readonly slug: string | null;
  /** Parsed coordinates when `slug` is `@lat,lon`, else null. */
  readonly spot: GeoPoint | null;
  readonly country: string | null;
  readonly region: string | null;
  readonly query: string;
  readonly model: ModelId | null;
  /** Immutable run id from `?run=` when `model` is a concrete model, else null. */
  readonly run: string | null;
  readonly reference: AltitudeReference;
  readonly validTime: string | null;
  /** The directory has no forecast manifest to check this hour against. */
  readonly mapUnavailable?: boolean;
  readonly span: PointViewMode | null;
  readonly theme: MapTheme | null;
  readonly wgTheme: WindgramTheme | null;
  readonly units: LinkedUnits | null;
}

const LAUNCHES_PREFIX = /^\/launches(?:\/(.+?))?\/?$/;

export function syncBrowserPath(nextUrl: string): void {
  if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
    try { window.history.replaceState(window.history.state, '', nextUrl); } catch { /* Safari rate limit */ }
  }
}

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
  const region = params.get('region')?.trim() || null;
  const rawSpan = params.get('span');
  const units = parseLinkedUnits(params);
  const model = queryModel(params, offline);
  const run = model && model !== AUTO_MODEL_ID ? queryRun(params) : null;
  const validTime = normalizeValidTime(params.get('t'));
  return {
    kind: slug ? 'launch' : 'directory',
    slug,
    spot,
    country,
    region,
    query: params.get('q')?.trim() ?? '',
    model,
    run,
    reference: params.get('ref') === 'msl' ? 'msl' : 'agl',
    validTime,
    mapUnavailable: !slug && !!validTime && params.get('map') === 'off',
    span: rawSpan === '1d' || rawSpan === '3d' ? rawSpan : null,
    theme: parseMapTheme(params.get('theme')),
    wgTheme: parseChartTheme(params.get('wg')),
    units
  };
}

/** Builds `/launches/<slug>` (or `/launches/@lat,lon`) with optional forecast/display parameters. */
export function launchPageUrl(slugOrPoint: string | GeoPoint, options: LaunchLinkOptions = {}): string {
  const slug = typeof slugOrPoint === 'string' ? slugOrPoint : formatSpotSlug(slugOrPoint);
  const params = new URLSearchParams();
  appendLaunchParams(params, options);
  const query = params.toString();
  const safeSlug = /^[a-z0-9@.,-]+$/i.test(slug) ? slug : encodeURIComponent(slug);
  return `/launches/${safeSlug}${query ? `?${query}` : ''}`;
}

/** Builds `/launches` with filters and the forecast being compared. */
export function launchDirectoryUrl(options: LaunchLinkOptions & {
  readonly country?: string | null;
  readonly region?: string | null;
  readonly query?: string;
  readonly mapUnavailable?: boolean;
} = {}): string {
  const params = new URLSearchParams();
  if (options.country) params.set('country', options.country.toUpperCase());
  if (options.region?.trim()) params.set('region', options.region.trim());
  if (options.query?.trim()) params.set('q', options.query.trim());
  appendLaunchParams(params, options);
  if (options.mapUnavailable && params.has('t')) params.set('map', 'off');
  const query = params.toString();
  return `/launches${query ? `?${query}` : ''}`;
}

/** Builds the canonical full-map URL on `/` centered on `point` with its point card open. */
export function mapUrlForLaunch(point: GeoPoint, options: {
  readonly model: ModelId;
  readonly run?: string | null;
  readonly reference: AltitudeReference;
  readonly validTime?: string | null;
  readonly theme: MapTheme;
  readonly units?: LinkedUnits | UnitSystem | null;
}): string {
  const run = options.model !== AUTO_MODEL_ID ? normalizeRunId(options.run) : null;
  const validTime = normalizeValidTime(options.validTime);
  const params = new URLSearchParams({
    model: options.model,
    ref: options.reference,
    lat: point.lat.toFixed(4),
    lon: point.lon.toFixed(4),
    z: '12'
  });
  if (run) params.set('run', run);
  if (validTime) params.set('t', validTime);
  if (options.theme !== DEFAULT_THEME) params.set('theme', options.theme);
  appendLinkedUnits(params, options.units);
  return `/?${params}&site=${point.lat.toFixed(5)},${point.lon.toFixed(5)}`;
}
