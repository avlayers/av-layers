import type { CloudBandTops } from '@av/contracts/layers';
import { isUtcZone, zoneDateKey, type PointFrame, type pointMapLift } from '@av/client';
import { timeZoneOffsetMinutesAt } from '@av/client/timezone';
import type { WindgramReading } from './scene-types.ts';
import { METRES_PER_THOUSAND_FEET } from './windgram-format.ts';

export interface FieldNode {
  readonly altitudeM: number;
  readonly value: number;
}

export interface HourSampling {
  readonly validAt: string;
  readonly temperatureC: readonly FieldNode[];
  readonly dewPointC: readonly FieldNode[];
  readonly lapseCPer1000Ft: readonly FieldNode[];
  readonly relativeHumidityPercent: readonly FieldNode[];
  readonly cloudHumidityPercent?: readonly FieldNode[];
  readonly windU: readonly FieldNode[];
  readonly windV: readonly FieldNode[];
  readonly verticalVelocityPaS: readonly FieldNode[];
}

export interface PublishedForecastHour {
  readonly validAt: string;
  readonly modelTerrainM: number | null;
  readonly fineTerrainM?: number | null;
  /** Model surface pressure, hPa. */
  readonly surfacePressureHpa?: number | null;
  readonly mapLift: ReturnType<typeof pointMapLift>;
  readonly surface: {
    readonly temperatureC: number | null;
    readonly dewPointC: number | null;
    readonly windSpeedMps: number | null;
    readonly windDirectionDeg: number | null;
    readonly windU: number | null;
    readonly windV: number | null;
    readonly windGustMps: number | null;
    readonly precipitationMmHr: number | null;
    readonly capeJkg: number | null;
    readonly pblHeightM: number | null;
    readonly cloudCoverTotalPercent: number | null;
    readonly cloudCoverLowPercent: number | null;
    /** The model's own middle and high cloud layer cover, %; null or absent where the build has none (unknown, not clear). */
    readonly cloudCoverMidPercent?: number | null;
    readonly cloudCoverHighPercent?: number | null;
  };
  /** Pressure tops of the model's low and middle cloud layers, hPa or (`ofSurface`) fractions of surface pressure; null without them. */
  readonly cloudBandTops?: CloudBandTops | null;
  readonly levels: Readonly<NonNullable<PointFrame['profile']>['levels']>;
  readonly thermalTopM: number | null;
  readonly nativeUsableLiftTopM?: number | null;
  readonly thermalVelocityMps: number | null;
  readonly surfaceLclM: number | null;
  readonly mixedLayerLclM?: number | null;
  readonly effectiveCloudLimitM: number | null;
  readonly cuPotentialM?: number | null;
  readonly buoyancyShearRatio?: number | null;
  readonly overdeveloped?: boolean | null;
  readonly cloudCapped?: boolean | null;
  /** Native thermal-velocity `CLOUD_SUPPORT_MASK` bits from the point frame, when present. */
  readonly cloudSupport?: number;
  readonly layerWind: WindgramReading['publishedLayerWind'];
  /** A point-only frame past the build's map (GFS 7-day outlook): the hover tile rounds, and lift chips hide. */
  readonly outlook?: boolean;
  /** Precipitation time support in hours: interval span for interval-mean (e.g. 1 or 3), 0 for valid-time, null/absent when unknown. */
  readonly precipWindowH?: number | null;
  /** True when the fine DEM lies >1,000 m below donor terrain and lift reverts to donor clearance. */
  readonly belowGroundBridgeExceeded?: boolean;
  /** The map's bolt at the point (`boltLevel`: 2 or 3); null or absent without one. */
  readonly stormLevel?: number | null;
}

export interface SiteForecast {
  readonly model: string;
  readonly site: {
    readonly latitude: number;
    readonly longitude: number;
    readonly timeZone: string;
    readonly isUtcFallback?: boolean;
  };
  readonly semantics: {
    readonly capeLabel?: string;
    /** Multiplies source CAPE before comparing against surface-based instability thresholds (1.5 for mixed-layer CAPE, 1 otherwise). */
    readonly capeFactor?: number;
    readonly gust: 'hourMax' | 'instant' | null;
    readonly precipitation: 'instantRate' | 'windowMeanRate' | null;
  };
  readonly hours: readonly PublishedForecastHour[];
}

/** Environmental temperature gradient in °C per 1,000 ft between two level samples. */
export function lapseRateCPer1000Ft(
  lower: { readonly heightM: number; readonly temperatureC: number },
  upper: { readonly heightM: number; readonly temperatureC: number }
): number | null {
  const dz = upper.heightM - lower.heightM;
  if (!(dz > 0) || !Number.isFinite(lower.temperatureC) || !Number.isFinite(upper.temperatureC)) return null;
  return ((upper.temperatureC - lower.temperatureC) / dz) * METRES_PER_THOUSAND_FEET;
}

/** Format an ISO timestamp as YYYY-MM-DD in the given IANA timeZone. */
export function localDateKey(iso: string, timeZone: string): string {
  return zoneDateKey(Date.parse(iso), timeZone);
}

/** Convert a local clock time to UTC milliseconds. */
export function localInstantMs(dateKey: string, hour: number, timeZone: string): number {
  const [y, m, d] = dateKey.split('-').map(Number);
  const targetUtc = Date.UTC(y!, m! - 1, d!, 0, 0, 0) + hour * 3_600_000;
  if (isUtcZone(timeZone)) return targetUtc;
  let guess = targetUtc;
  for (let i = 0; i < 3; i++) {
    const diff = targetUtc - (guess + timeZoneOffsetMinutesAt(guess, timeZone) * 60_000);
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}
