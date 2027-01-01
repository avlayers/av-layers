/** Links to other sites: directions, the place in a maps app, and the same place in other forecasts. */
import { linkAltitudeM } from '@av/versions';
import { latLon, type LatLon, type Pos, type Spot } from '@av/pilot';
import type { Device } from '../dom/device.ts';
import { HOUR_MS, minBy } from '@av/air/math';

interface MapsApp {
  /** `Apple Maps`, or '' for the app that the device picks. */
  readonly app: string;
  readonly href: string;
}
/**
 * A place, or with `isDrive` driving directions to it, in the maps apps that the device can open. Android gives a `geo:`
 * link to the default maps app or asks which (RFC 5870; the label in brackets is Android's addition, so brackets in a
 * name would end it); it shows the place, with the app's own Directions. iOS opens no `geo:` link, so it gets Apple Maps
 * and Google Maps, whose link opens the app if installed. A computer gets Google Maps. 5 decimals are about 1 m.
 */
export function mapsApps({ lat, lon }: LatLon, name: string, device: Device, isDrive = false): readonly MapsApp[] {
  const at = `${lat.toFixed(5)},${lon.toFixed(5)}`;
  const label = name.replace(/[()]/g, '').trim();
  const query = encodeURIComponent(at);
  const google = {
    app: 'Google Maps',
    href: isDrive
      ? `https://www.google.com/maps/dir/?api=1&destination=${query}`
      : `https://www.google.com/maps/search/?api=1&query=${query}`
  };
  if (device === 'android') return [{ app: '', href: `geo:${at}?q=${at}${label && `(${encodeURIComponent(label)})`}` }];
  if (device === 'other') return [google];
  /*
   * `ll` puts the pin on the point and `q` names it: https://developer.apple.com/library/archive/featuredarticles/iPhoneURLScheme_Reference/MapLinks/MapLinks.html
   * The old `daddr` stopped routing on iOS 18.4+, which has `/directions`: https://developer.apple.com/documentation/mapkit/unified-map-urls
   */
  const apple = isDrive
    ? `https://maps.apple.com/directions?destination=${at}&mode=driving`
    : `https://maps.apple.com/?ll=${at}&q=${encodeURIComponent(label || at)}`;
  return [{ app: 'Apple Maps', href: apple }, google];
}

/** Driving directions in Google Maps, for a page with room for one link. */
export const directions = (at: Pos): string => mapsApps(latLon(at), '', 'other', true)[0]!.href;

/** The pressure level nearest to a height. */
const levelAt = (levels: readonly number[], z: number): number =>
  minBy(levels, hPa => Math.abs(linkAltitudeM(hPa) - z))!;

const WINDY_LEVELS = [975, 950, 925, 900, 850, 800, 700, 600, 500];
const WINDY_MODELS: Readonly<Record<string, string>> = {
  gfs: 'gfs',
  icon: 'icon',
  'icon-eu': 'iconEu',
  hrdps: 'canHrdps'
};
const WINDY_ZOOM = 11;
/** Windy with the wind at launch, for a model and an hour. It has past hours only for subscribers. */
export function windy({ lat, lon, alt, flat }: Spot, model: string | null, ms: number, nowMs: number): string {
  const level = flat ? 'surface' : `${levelAt(WINDY_LEVELS, alt)}h`;
  const hour = ms > nowMs - HOUR_MS ? new Date(ms).toISOString().slice(0, 13).replace('T', '-') : null;
  const parts = [
    WINDY_MODELS[model ?? ''],
    'wind',
    level,
    hour,
    lat.toFixed(3),
    lon.toFixed(3),
    WINDY_ZOOM,
    'd:picker'
  ];
  return `https://www.windy.com/?${parts.filter(Boolean).join(',')}`;
}

const METEOBLUE_LEVELS = [850, 700, 500, 250];
/** Meteoblue with the wind at launch, or 10 m above flat ground. */
export function meteoblue({ lat, lon, alt, flat }: Spot): string {
  const level = flat ? '10 m above gnd' : `${levelAt(METEOBLUE_LEVELS, alt)} mb`;
  const map = encodeURI(`windAnimation~rainbow~auto~${level}~none`);
  return `https://www.meteoblue.com/en/weather/maps/${lat.toFixed(3)}N${lon.toFixed(3)}E#map=${map}`;
}
