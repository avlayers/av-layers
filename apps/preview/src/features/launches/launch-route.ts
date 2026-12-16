import { AUTO_MODEL_ID, type GeoPoint, type UnitSystem } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import type { PointViewMode, WindgramTheme } from '@av/windgram';
import { parseMapTheme, type MapTheme } from '../../themes/registry';
import { parseChartTheme } from '../../themes/windgram';
import type { AltitudeReference } from '../../layers/registry';
import { previewUrl } from '../navigation/url-state';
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
  readonly query: string;
  readonly model: ModelId | null;
  /** Immutable run id from `?run=` when `model` is a concrete model, else null. */
  readonly run: string | null;
  readonly reference: AltitudeReference;
  readonly validTime: string | null;
  readonly span: PointViewMode | null;
  readonly theme: MapTheme | null;
  readonly wgTheme: WindgramTheme | null;
  readonly units: UnitSystem | null;
}

const LAUNCHES_PREFIX = /^\/launches(?:\/(.+?))?\/?$/;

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
  const model = queryModel(params, offline);
  const run = model && model !== AUTO_MODEL_ID ? queryRun(params) : null;
  return {
    kind: slug ? 'launch' : 'directory',
    slug,
    spot,
    country,
    query: params.get('q')?.trim() ?? '',
    model,
    run,
    reference: params.get('ref') === 'msl' ? 'msl' : 'agl',
    validTime: normalizeValidTime(params.get('t')),
    span: rawSpan === '1d' || rawSpan === '3d' ? rawSpan : null,
    theme: parseMapTheme(params.get('theme')),
    wgTheme: parseChartTheme(params.get('wg')),
    units: rawUnits === 'metric' || rawUnits === 'imperial' ? rawUnits : null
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
  appendLaunchParams(params, options);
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
  readonly units?: UnitSystem | null;
}): string {
  const run = options.model !== AUTO_MODEL_ID ? normalizeRunId(options.run) : null;
  const validTime = normalizeValidTime(options.validTime) ?? undefined;
  return previewUrl('/', {
    model: options.model,
    run,
    reference: options.reference,
    lat: point.lat,
    lon: point.lon,
    zoom: 12,
    validTime,
    theme: options.theme,
    units: options.units ?? undefined,
    site: { lat: point.lat, lon: point.lon }
  });
}

/** Preserve native tab and window shortcuts on internal launch links. */
export function launchLink(href: string, navigate: (url: string) => void) {
  return {
    href,
    onClick(event: MouseEvent) {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
      navigate(href);
    }
  };
}
