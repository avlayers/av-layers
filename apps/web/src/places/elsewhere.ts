/** Links to other sites: directions, the place in a maps app, and the same place in other forecasts. */
import { linkAltitudeM } from '@av/versions';
import { latLon, type LatLon, type Pos, type Spot } from '@av/pilot';
import type { Device } from '../dom/device.ts';
import { HOUR_MS, minBy } from '@av/air/math';

/** Directions in the maps app of the device. */
export function directions(at: Pos): string {
  const { lat, lon } = latLon(at);
  return `https://www.google.com/maps/dir/?api=1&destination=${lat.toFixed(5)}%2C${lon.toFixed(5)}`;
}

interface MapsApp {
  /** `Apple Maps`, or '' for the app that the device picks. */
  readonly app: string;
  readonly href: string;
}
/**
 * A place in the maps apps that the device can open. Android gives a `geo:` link to the default maps app or asks which
 * (RFC 5870; the label in brackets is Android's addition, so brackets in a name would end it). iOS opens no `geo:`
 * link, so it gets Apple Maps and Google Maps, whose link opens the app if installed. A computer gets Google Maps.
 * 5 decimals are about 1 m.
 */
export function mapsApps({ lat, lon }: LatLon, name: string, device: Device): readonly MapsApp[] {
  const at = `${lat.toFixed(5)},${lon.toFixed(5)}`;
  const label = name.replace(/[()]/g, '').trim();
  const google = {
    app: 'Google Maps',
    href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(at)}`
  };
  if (device === 'android') return [{ app: '', href: `geo:${at}?q=${at}${label && `(${encodeURIComponent(label)})`}` }];
  if (device === 'other') return [google];
  /* `ll` puts the pin on the point and `q` names it: https://developer.apple.com/library/archive/featuredarticles/iPhoneURLScheme_Reference/MapLinks/MapLinks.html */
  return [{ app: 'Apple Maps', href: `https://maps.apple.com/?ll=${at}&q=${encodeURIComponent(label || at)}` }, google];
}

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
