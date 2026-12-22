import { AUTO_MODEL_ID, type GeoPoint, type UnitSystem } from '@av/client';
import { appendLinkedUnits, type LinkedUnits } from '../../platform/units';
import type { ModelId } from '@av/contracts/publication';
import type { PointViewMode, WindgramTheme } from '@av/windgram';
import type { AltitudeReference } from '../../layers/registry';
import { DEFAULT_THEME, type MapTheme } from '../../themes/registry';
import { DEFAULT_CHART_THEME } from '../../themes/windgram';

const RUN_ID = /^[a-zA-Z0-9_-]{1,128}$/;

export interface LaunchLinkOptions {
  readonly model?: ModelId | null;
  /** Immutable build id for a pinned briefing link; omitted on latest links and ignored for `auto`. */
  readonly run?: string | null;
  readonly reference?: AltitudeReference;
  /** UTC ISO-8601 timestamp (`?t=`). */
  readonly validTime?: string | null;
  readonly span?: PointViewMode | null;
  readonly theme?: MapTheme | null;
  readonly wgTheme?: WindgramTheme | null;
  readonly units?: LinkedUnits | UnitSystem | null;
}

/** Normalizes a valid timestamp string to canonical UTC ISO-8601, or null when absent or invalid. */
export function normalizeValidTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Validates an immutable run id, or returns null when absent or malformed. */
export function normalizeRunId(value: string | null | undefined): string | null {
  return value && RUN_ID.test(value) ? value : null;
}

/** Appends canonical launch URL query parameters using shared defaults. */
export function appendLaunchParams(params: URLSearchParams, options: LaunchLinkOptions): void {
  const concreteModel = options.model && options.model !== AUTO_MODEL_ID ? options.model : null;
  if (concreteModel) {
    params.set('model', concreteModel);
    const run = normalizeRunId(options.run);
    if (run) params.set('run', run);
  }
  if (options.reference === 'msl') params.set('ref', 'msl');
  const validTime = normalizeValidTime(options.validTime);
  if (validTime) params.set('t', validTime);
  if (options.span && options.span !== '3d') params.set('span', options.span);
  if (options.theme && options.theme !== DEFAULT_THEME) params.set('theme', options.theme);
  if (options.wgTheme && options.wgTheme !== DEFAULT_CHART_THEME) params.set('wg', options.wgTheme);
  appendLinkedUnits(params, options.units);
}

/** Builds `/launches/@lat,lon?...` for a point on the map without pulling the launch-page bundle into `index.html`. */
export function launchSpotUrl(point: GeoPoint, options: LaunchLinkOptions = {}): string {
  const params = new URLSearchParams();
  appendLaunchParams(params, options);
  const query = params.toString();
  const lon = ((point.lon + 180) % 360 + 360) % 360 - 180;
  return `/launches/@${point.lat.toFixed(5)},${lon.toFixed(5)}${query ? `?${query}` : ''}`;
}
