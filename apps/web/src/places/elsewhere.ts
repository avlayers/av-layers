/** Links to other sites: directions, and the same place in other forecasts. */
import { latLon, type Pos, type Spot } from '@av/pilot';
import { HOUR_MS, minBy } from '@av/sky/math';

/** Directions in the maps app of the device. */
export function directions(at: Pos): string {
  const { lat, lon } = latLon(at);
  return `https://www.google.com/maps/dir/?api=1&destination=${lat.toFixed(5)}%2C${lon.toFixed(5)}`;
}

/** Height of a pressure in the standard atmosphere, m. */
const heightOf = (hPa: number): number => 44_330.8 * (1 - (hPa / 1013.25) ** 0.190263);
/** The pressure level nearest to a height. */
const levelAt = (levels: readonly number[], z: number): number => minBy(levels, hPa => Math.abs(heightOf(hPa) - z))!;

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
