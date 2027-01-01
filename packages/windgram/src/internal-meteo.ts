import type { CloudBandTops } from '@av/contracts/layers';
import { localMs, zoneDateKey, type PointFrame, type pointMapLift } from '@av/client';

export interface FieldNode {
  readonly altitudeM: number;
  readonly value: number;
}

/** An hour's column, lowest first; a NaN value marks a gap. */
export interface HourSampling {
  readonly temperatureC: readonly FieldNode[];
  /** Over ice where the air is cold enough, %. */
  readonly cloudHumidityPercent: readonly FieldNode[];
}

export interface PublishedForecastHour {
  readonly validAt: string;
  /** Scheduled placeholder retaining its position until a point frame arrives. */
  readonly unsampled?: boolean;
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
  readonly overdeveloped?: boolean | null;
  readonly cloudCapped?: boolean | null;
  /** Native thermal-velocity `CLOUD_SUPPORT_MASK` bits from the point frame, when present. */
  readonly cloudSupport?: number;
  /** A point-only frame past the build's map (GFS 7-day outlook): its values are rounded. */
  readonly outlook?: boolean;
  /** Precipitation time support in hours: interval span for interval-mean (e.g. 1 or 3), 0 for valid-time, null/absent when unknown. */
  readonly precipWindowH?: number | null;
  /** The map's bolt at the point (`boltLevel`: 1, 2 or 3); null or absent without one. */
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
    /** Multiplies source CAPE before comparing against surface-based instability thresholds (1.5 for mixed-layer CAPE, 1 otherwise). */
    readonly capeFactor?: number;
    readonly gust: 'hourMax' | 'instant' | null;
    readonly precipitation: 'instantRate' | 'windowMeanRate' | null;
  };
  readonly hours: readonly PublishedForecastHour[];
}

/** Format an ISO timestamp as YYYY-MM-DD in the given IANA timeZone. */
export function localDateKey(iso: string, timeZone: string): string {
  return zoneDateKey(Date.parse(iso), timeZone);
}

/** Convert a local clock time to UTC milliseconds. */
export function localInstantMs(dateKey: string, hour: number, timeZone: string): number {
  return localMs(dateKey, hour * 60, timeZone);
}

// Compare and the launch page can name a day before they load the point chart.
const SHORT_WEEKDAY = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short' });

/** Formats 'YYYY-MM-DD' into 'Sat 21'. */
export function formatShortDayLabel(dateKey: string): string {
  const ms = Date.parse(`${dateKey}T00:00:00Z`);
  if (!Number.isFinite(ms)) return dateKey;
  const weekday = SHORT_WEEKDAY.format(new Date(ms));
  const dayNum = Number(dateKey.slice(8, 10));
  return Number.isFinite(dayNum) && dayNum > 0 ? `${weekday} ${dayNum}` : weekday;
}
