import type { GeoPoint, UnitSystem } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import type { WindgramTheme } from '@av/windgram';
import type { AltitudeReference } from '../../layers/registry';
import type { MapTheme } from '../../themes/registry';

/** Builds `/launches/@lat,lon?...` for a point on the map without pulling the launch-page bundle into `index.html`. */
export function launchSpotUrl(point: GeoPoint, options: {
  readonly model?: ModelId | null;
  readonly reference?: AltitudeReference;
  readonly theme?: MapTheme | null;
  readonly wgTheme?: WindgramTheme | null;
  readonly units?: UnitSystem | null;
}): string {
  const params = new URLSearchParams();
  if (options.model && options.model !== 'auto') params.set('model', options.model);
  if (options.reference === 'msl') params.set('ref', 'msl');
  if (options.theme && options.theme !== 'stone') params.set('theme', options.theme);
  if (options.wgTheme && options.wgTheme !== 'paper') params.set('wg', options.wgTheme);
  if (options.units && options.units !== 'metric') params.set('units', options.units);
  const query = params.toString();
  const lon = ((point.lon + 180) % 360 + 360) % 360 - 180;
  return `/launches/@${point.lat.toFixed(5)},${lon.toFixed(5)}${query ? `?${query}` : ''}`;
}
