import type { LayerId } from '@av/contracts/layers';
import type { WindHeight } from '../wind/wind-model';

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
  /** Ground at the point, m MSL, or null while it loads. */
  readonly groundM: number | null;
  /** The card's lift top, m MSL ('lift' wind height). */
  readonly liftMslM: number | null;
  readonly isobars: boolean;
}

/** ISA altitude, m, of a pressure level in hPa. */
const isaM = (hPa: number): number => 44_330.8 * (1 - (hPa / 1013.25) ** 0.190263);

/** The pressure level nearest `mslM` that is not below the ground, from `levels` (hPa, falling). */
function nearestLevel(levels: readonly number[], mslM: number, groundM: number): number {
  const above = levels.filter(hPa => isaM(hPa) >= groundM);
  return (above.length ? above : levels.slice(-1)).reduce((best, hPa) => Math.abs(isaM(hPa) - mslM) < Math.abs(isaM(best) - mslM) ? hPa : best);
}

/** Wind height as m MSL, 'ground' near the surface, or null when it can't be placed. */
function windMsl(view: ElsewhereView): number | 'ground' | null {
  const { wind, groundM } = view;
  if (wind === null || wind === 'surface' || (typeof wind === 'number' && wind < 100)) return 'ground';
  if (wind === 'lift') return view.liftMslM;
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
export function windyUrl(view: ElsewhereView): string {
  const overlay = view.layer && WINDY_OVERLAYS[view.layer] || 'wind';
  const tokens: (string | undefined)[] = [WINDY_PRODUCTS[view.model], overlay];
  if (overlay === 'wind') {
    const msl = windMsl(view);
    tokens.push(msl === 'ground' ? 'surface' : view.wind === 100 ? '100m' : msl === null ? undefined : `${nearestLevel(WINDY_LEVELS, msl, view.groundM ?? -Infinity)}h`);
  }
  // Windy serves past hours only to subscribers.
  if (view.validMs !== null && view.validMs > view.nowMs - 3_600_000) tokens.push(new Date(view.validMs).toISOString().slice(0, 13).replace('T', '-'));
  // Windy's Leaflet tiles are 256 px: one zoom step past MapLibre's.
  tokens.push(view.lat.toFixed(3), view.lon.toFixed(3), String(Math.min(18, Math.round(view.zoom) + 1)), 'd:picker');
  if (view.isobars) tokens.push('i:pressure');
  return `https://www.windy.com/?${tokens.filter(Boolean).join(',')}`;
}

const CLOUD_FIELDS: readonly (LayerId | null)[] = ['precip-rate', 'cloud-cover-total', 'cloud-cover-low'];

/** Meteoblue's wind level nearest `msl`: its 10 m wind, or a pressure level not below the ground. */
function meteoblueLevel(msl: number | 'ground', groundM: number | null): string {
  if (msl === 'ground') return '10 m above gnd';
  const hPa = nearestLevel([850, 700, 500, 250], msl, groundM ?? -Infinity);
  return groundM !== null && msl - groundM - 10 < Math.abs(isaM(hPa) - msl) ? '10 m above gnd' : `${hPa} mb`;
}

/** Meteoblue's map at the point: wind at the nearest of its levels, or clouds and rain; its own default where the height can't be placed. */
export function meteoblueUrl(view: ElsewhereView): string {
  const msl = windMsl(view);
  const map = CLOUD_FIELDS.includes(view.layer) ? 'cloudsAndPrecipitation~hourly~auto~sfc~pressure2mOverlay'
    : msl === null ? null : `windAnimation~rainbow~auto~${meteoblueLevel(msl, view.groundM)}~none`;
  return `https://www.meteoblue.com/en/weather/maps/${view.lat.toFixed(3)}N${view.lon.toFixed(3)}E${map ? `#map=${encodeURI(map)}` : ''}`;
}

/** Google Maps' terrain map centred on the point (its documented map action, which draws no pin). Its 256 px tiles sit one zoom step past MapLibre's; terrain stops at zoom 15. */
export const googleMapsUrl = (view: ElsewhereView): string =>
  `https://www.google.com/maps/@?api=1&map_action=map&center=${view.lat.toFixed(5)}%2C${view.lon.toFixed(5)}&zoom=${Math.min(15, Math.round(view.zoom) + 1)}&basemap=terrain`;
