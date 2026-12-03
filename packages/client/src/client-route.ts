import { SUPPORT_CLOUD_CAPPED, SUPPORT_CUMULUS, SUPPORT_OVERDEVELOPED, type LayerId } from '@av/contracts/layers';
import { decodeStarReason, LENSCHOW_F_MAX, SINK_RATE_MPS, windFromComponents, type StarFactor } from '@av/soaring';
import type { FrameSample } from './client-types.ts';

// Kept apart from client-view.ts so the route planner's reader loads with the planner, not at startup.

/** One route sample at its hour; null where the hour lacks a value. */
export interface RouteSampleValues {
  /** False when the lift top is unavailable or outside the domain: no data, drawn grey. */
  readonly covered: boolean;
  readonly noLift: boolean;
  readonly liftMslM: number | null;
  readonly liftAglM: number | null;
  /** Convective velocity w*, as the Windgram reads it. */
  readonly wStarMps: number | null;
  /** Peak net paraglider climb of the Windgram's dome: Lenschow peak of w* less the 1.2 m/s sink; null at or below zero. */
  readonly climbMps: number | null;
  /** Cloud base where the column forms cumulus, is capped by cloud or spreads out, else null. */
  readonly cloudBaseM: number | null;
  /** The sky spreads out (stratocumulus under the inversion), shading the ground and weakening thermals. */
  readonly overdeveloped: boolean;
  /** Parcel thermal top and surface condensation level, m MSL: the dome's depth and cap, as the Windgram reads them. */
  readonly thermalTopM: number | null;
  readonly lclM: number | null;
  /** Boundary-layer mean wind. */
  readonly windFromDeg: number | null;
  readonly windMps: number | null;
  /** The star rating's hazard at this hour, or null. */
  readonly hazard: StarFactor | null;
  /** Surface temperature and dew point, °C; total and low cloud cover, %; rain, mm/h. */
  readonly surfaceTempC: number | null;
  readonly dewPointC: number | null;
  readonly cloudCoverPercent: number | null;
  readonly lowCloudPercent: number | null;
  readonly precipMmHr: number | null;
}

export const ROUTE_SAMPLE_LAYERS = [
  'usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'thermal-top-msl', 'surface-lcl-msl', 'bl-mean-wind-u', 'bl-mean-wind-v', 'star-rating', 'star-rating-reason',
  'sfc-temp-c', 'sfc-dewpoint-c', 'cloud-cover-total', 'cloud-cover-low', 'precip-rate'
] as const satisfies readonly LayerId[];

export function routeSampleValues(frame: FrameSample): RouteSampleValues {
  const read = (layer: LayerId) => frame.layers[layer]?.status === 'valid' ? frame.layers[layer].value : null;
  const msl = frame.layers['usable-lift-msl'], wStar = read('thermal-velocity'), thermal = frame.layers['thermal-velocity'];
  const support = thermal?.status === 'valid' || thermal?.status === 'no-usable-lift' ? thermal.support : 0;
  const noLift = msl?.status === 'no-usable-lift' || frame.layers['usable-lift-agl']?.status === 'no-usable-lift';
  const peak = wStar === null ? null : wStar * LENSCHOW_F_MAX - SINK_RATE_MPS;
  const wind = windFromComponents(read('bl-mean-wind-u'), read('bl-mean-wind-v'));
  const star = frame.layers['star-rating'], reason = frame.layers['star-rating-reason'];
  const hazard = star?.status === 'hazard' ? (reason?.status === 'valid' && reason.value !== null ? decodeStarReason(reason.value).factor : null) ?? 'storm' : null;
  return {
    covered: msl?.status === 'valid' || noLift, noLift,
    liftMslM: noLift ? null : read('usable-lift-msl'), liftAglM: noLift ? null : read('usable-lift-agl'),
    wStarMps: noLift ? null : wStar,
    climbMps: peak !== null && peak > 0 && !noLift ? peak : null,
    cloudBaseM: support & (SUPPORT_CUMULUS | SUPPORT_OVERDEVELOPED | SUPPORT_CLOUD_CAPPED) ? read('surface-lcl-msl') : null,
    overdeveloped: (support & SUPPORT_OVERDEVELOPED) !== 0,
    thermalTopM: noLift ? null : read('thermal-top-msl'), lclM: read('surface-lcl-msl'),
    windFromDeg: wind.directionDeg, windMps: wind.speedMps, hazard,
    surfaceTempC: read('sfc-temp-c'), dewPointC: read('sfc-dewpoint-c'), cloudCoverPercent: read('cloud-cover-total'),
    lowCloudPercent: read('cloud-cover-low'), precipMmHr: read('precip-rate')
  };
}
