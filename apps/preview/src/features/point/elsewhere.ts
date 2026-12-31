import { SURFACE_WIND_AGL_M } from '@av/soaring/parameters';
import { HOUR_MS } from '@av/contracts/time';
import { linkAltitudeM } from '@av/versions';
import type { LayerId } from '@av/contracts/layers';
import type { WindHeight } from '../wind/wind-model';

/** An external forecast link and the compact target echoed from its URL tokens (e.g. `800 hPa · 12Z`, `10 m`). */
export interface ElsewhereLink {
  readonly url: string;
  readonly target?: string;
}

/** The view a link carries to another forecast site. */
export interface ElsewhereView {
  readonly lat: number;
  readonly lon: number;
  /** MapLibre zoom (512 px tiles). */
  readonly zoom: number;
  /** The selected hour, or null while it loads. */
  readonly validMs: number | null;
  readonly nowMs: number;
  /** Model drawn; under Auto, the build's model. */
  readonly model: string;
  /** The Field: a field layer, or null for Lift. */
  readonly layer: LayerId | null;
  /** Wind height while wind is shown, else null. */
  readonly wind: WindHeight | null;
  /** Altitude reference of numeric `wind` ('agl' or 'msl'). */
  readonly reference?: 'agl' | 'msl';
  /** Ground at the point, m MSL, or null while it loads. */
  readonly groundM: number | null;
  /** The card's lift top, m MSL ('lift' wind height). */
  readonly liftMslM: number | null;
  readonly isobars: boolean;
}


/** The pressure level nearest `mslM` that is not below the ground, from `levels` (hPa, falling). */
function nearestLevel(levels: readonly number[], mslM: number, groundM: number): number {
  const above = levels.filter(hPa => linkAltitudeM(hPa) >= groundM);
  return (above.length ? above : levels.slice(-1)).reduce((best, hPa) => Math.abs(linkAltitudeM(hPa) - mslM) < Math.abs(linkAltitudeM(best) - mslM) ? hPa : best);
}

/** Wind height as m MSL, 'ground' near the surface, or null when it can't be placed. */
function windMsl(view: ElsewhereView): number | 'ground' | null {
  const { wind, groundM, reference = 'agl' } = view;
  if (wind === null || wind === 'surface') return 'ground';
  if (wind === 'lift') return view.liftMslM;
  if (reference === 'msl') return groundM !== null && wind - groundM < 100 ? 'ground' : wind;
  if (wind < 100) return 'ground';
  return groundM === null ? null : groundM + wind;
}

const WINDY_PRODUCTS: Record<string, string> = { gfs: 'gfs', icon: 'icon', 'icon-eu': 'iconEu', hrdps: 'canHrdps' };
const WINDY_OVERLAYS: Partial<Record<LayerId, string>> = {
  'precip-rate': 'rain', 'cloud-cover-total': 'clouds', 'cloud-cover-low': 'lclouds', 'sfc-temp-c': 'temp', 'sfc-dewpoint-c': 'dewpoint',
  'mslp-hpa': 'pressure', 'cape-jkg': 'cape', 'surface-lcl-msl': 'cbase', 'wind-gust-10m': 'gust'
};
/** Windy's pressure levels (`rootScope.levels`). */
const WINDY_LEVELS = [975, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300, 250, 200, 150];

/** Windy at the point: model, overlay, wind level, hour (UTC), zoom and a picker. */
export function windyLink(view: ElsewhereView): ElsewhereLink {
  const overlay = view.layer && WINDY_OVERLAYS[view.layer] || 'wind';
  const tokens: (string | undefined)[] = [WINDY_PRODUCTS[view.model], overlay];
  let level: string | undefined;
  if (overlay === 'wind') {
    const msl = windMsl(view);
    if (msl === 'ground') {
      tokens.push('surface');
      level = '10 m';
    } else if (view.wind === 100 && (view.reference ?? 'agl') !== 'msl') {
      tokens.push('100m');
      level = '100 m';
    } else if (msl !== null) {
      const hPa = nearestLevel(WINDY_LEVELS, msl, view.groundM ?? -Infinity);
      tokens.push(`${hPa}h`);
      level = `${hPa} hPa`;
    }
  }
  // Windy serves past hours only to subscribers.
  let hour: string | undefined;
  if (view.validMs !== null && view.validMs > view.nowMs - HOUR_MS) {
    const iso = new Date(view.validMs).toISOString();
    tokens.push(iso.slice(0, 13).replace('T', '-'));
    hour = `${iso.slice(11, 13)}Z`;
  }
  // Windy's Leaflet tiles are 256 px: one zoom step past MapLibre's.
  tokens.push(view.lat.toFixed(3), view.lon.toFixed(3), String(Math.min(18, Math.round(view.zoom) + 1)), 'd:picker');
  if (view.isobars) tokens.push('i:pressure');
  return { url: `https://www.windy.com/?${tokens.filter(Boolean).join(',')}`, target: level && hour ? `${level} · ${hour}` : level ?? hour };
}

const CLOUD_FIELDS: readonly (LayerId | null)[] = ['precip-rate', 'cloud-cover-total', 'cloud-cover-low'];

/** Meteoblue's wind level nearest `msl`: its 10 m wind, or a pressure level not below the ground. */
function meteoblueLevel(msl: number | 'ground', groundM: number | null): readonly [string, string] {
  if (msl === 'ground') return ['10 m above gnd', '10 m'];
  const hPa = nearestLevel([850, 700, 500, 250], msl, groundM ?? -Infinity);
  return groundM !== null && msl - groundM - SURFACE_WIND_AGL_M < Math.abs(linkAltitudeM(hPa) - msl) ? ['10 m above gnd', '10 m'] : [`${hPa} mb`, `${hPa} hPa`];
}

/** Meteoblue's map at the point: wind at the nearest of its levels, or clouds and rain; its own default where the height can't be placed. */
export function meteoblueLink(view: ElsewhereView): ElsewhereLink {
  const msl = windMsl(view);
  const clouds = CLOUD_FIELDS.includes(view.layer);
  const level = clouds || msl === null ? null : meteoblueLevel(msl, view.groundM);
  const map = clouds ? 'cloudsAndPrecipitation~hourly~auto~sfc~pressure2mOverlay'
    : level ? `windAnimation~rainbow~auto~${level[0]}~none` : null;
  return { url: `https://www.meteoblue.com/en/weather/maps/${view.lat.toFixed(3)}N${view.lon.toFixed(3)}E${map ? `#map=${encodeURI(map)}` : ''}`, target: level?.[1] };
}

/** Google Maps with a pin on the point (its documented search action; terrain is the pilot's own layer choice there). */
export const googleMapsLink = (view: Pick<ElsewhereView, 'lat' | 'lon'>): ElsewhereLink => ({
  url: `https://www.google.com/maps/search/?api=1&query=${view.lat.toFixed(5)}%2C${view.lon.toFixed(5)}`
});
