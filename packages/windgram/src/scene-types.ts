import type { ChartAirspace } from './airspace-limit.ts';
import type { DisplayUnits } from './windgram-format.ts';

export interface WindgramHour {
  readonly validAt: string;
  readonly label: string;
  readonly x: number;
  /** Published lift ceiling, metres MSL. */
  readonly usableLiftTopM: number | null;
  readonly thermalVelocityMps: number | null;
}
export interface WindgramLayout {
  readonly unitSystem: DisplayUnits;
  readonly timeZone: string;
  readonly isUtcFallback?: boolean;
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly top: number;
  readonly plotWidth: number;
  readonly plotHeight: number;
  readonly bottom: number;
  readonly columnWidth: number;
  readonly floorM: number;
  readonly topM: number;
  /** The launch's catalog elevation, m MSL, ticked on the height axis. */
  readonly launchM?: number | null;
  /** Airspace over the point, drawn while the map's airspace switch is on. */
  readonly airspace?: readonly ChartAirspace[];
  /** Selected hour from which keyboard inspection begins. */
  selectedHourIndex: number;
}
export interface WindgramHourFilterOptions {
  timeZone: string;
  hours?: readonly { validAt: string }[] | { timeZone: string; dateKey: string };
}
export interface WindgramOptions extends WindgramHourFilterOptions {
  unitSystem: DisplayUnits;
  widthPx?: number;
  /** Maximum rendered chart height, including the axes. */
  heightPx?: number;
  /** Vertical extent; single-day charts retain sunrise through sunset. */
  heightRange?: 'soaring' | 'full';
  /** The launch's catalog elevation, m MSL, when the point is a launch. */
  launchM?: number | null;
  airspace?: readonly ChartAirspace[];
}
export type SkyCoverageCode = 'CLR' | 'FEW' | 'SCT' | 'BKN' | 'OVC';

export interface WindgramCloudLayerSummary {
  readonly kind: 'stratiform' | 'cumulus' | 'overdeveloped';
  readonly altitudeBand: 'low' | 'mid' | 'high';
  readonly baseM: number;
  readonly topM: number;
  readonly depthM: number;
  readonly coverageCode: SkyCoverageCode;
  readonly coverPercent: number;
  readonly maxRhPercent: number | null;
  readonly saturated: boolean;
  readonly topTempC?: number | null;
  readonly glaciated?: boolean;
}

/** Weather and height inputs shared by the point and route hover tiles. */
export interface TileReading {
  heightM: number;
  heightAglM: number | null;
  temperatureF: number | null;
  speedKt: number | null;
  directionDeg: number | null;
  gustKt: number | null;
  cloud: 'humidity' | 'potential' | null;
  /** Moisture at the inspected height. */
  dewPointC: number | null;
  relativeHumidityPercent: number | null;
  cloudHumidityPercent?: number | null;
  /** Vector wind change between surrounding native nodes. Bounds: metres MSL;
   * gradient: m/s per km. Missing or duplicate nodes yield null. */
  windShear: { lowerM: number; upperM: number; vectorChangeMps: number; perKmMps: number } | null;
  /** Surface weather is available independently of lift. */
  surfaceWindSpeedMps: number | null;
  precipitationMmHr: number | null;
  /** Precipitation time support in hours: interval span for interval-mean (e.g. 1 or 3), 0 for valid-time, null/absent when unknown. */
  precipWindowH?: number | null;
  capeJkg: number | null;
  /** Multiplies source CAPE before comparing against instability thresholds (1.5 for mixed-layer CAPE, 1 otherwise). */
  capeFactor?: number;
  cloudCoverTotalPercent: number | null;
  estimatedClimbMps: number | null;
  peakClimbMps: number | null;
  /** The hour is an outlook hour: climb rounds to 0.5 m/s and spans to 250 m. */
  outlook?: boolean;
  /** Local environmental temperature gradient (°C per 1,000 ft; > 0 indicates a temperature inversion). */
  lapseCPer1000Ft?: number | null;
  /** Hydrostatic vertical air velocity w (m/s, positive upward) converted from omegaPaS. */
  waveVelocityMps?: number | null;
  /** True when a resolved above-freezing layer (>+0.5 °C) sits above sub-freezing air in this column. */
  warmLayerAloft?: boolean;
  /** Rapid 1-hour surface vector wind jump + >=45° directional shift (convective outflow / frontal gust line). */
  surfaceWindShift?: { readonly deltaKt: number; readonly shiftDeg: number } | null;
  /** Dimensionless w* / BL vector wind shear ratio from @av/soaring (RASP B/S = 10x this value). */
  buoyancyShearRatio?: number | null;
  /** Discrete vertical cloud layers resolved in this column (ordered lowest to highest). */
  cloudLayers?: readonly WindgramCloudLayerSummary[];
  /** Separate spans of cloud, counting overlapping or touching layers once. */
  cloudSpanCount?: number;
  /** A sampled opening between resolved layers, in metres MSL. */
  cloudGap?: { readonly baseM: number; readonly topM: number } | null;
  /** Moisture without supporting cloud cover at the inspected height. */
  moisture?: { readonly baseM: number; readonly topM: number } | undefined;
  activeCloudLayer?: WindgramCloudLayerSummary | null;
  /** Lowest cloud base strictly above `heightM` (metres MSL), if any. */
  nearestCloudBaseAboveM?: number | null;
  /** Highest cloud top strictly below `heightM` (metres MSL), if any. */
  nearestCloudTopBelowM?: number | null;
  /** True when sky cover >= 50% comes solely from high cirrus above the soaring chart domain. */
  highCloudOnly?: boolean;
  cloudBaseM: number | null;
  overdeveloped?: boolean | null;
  cloudCapped?: boolean | null;
  modelTerrainM: number | null;
  nativeThermalTopM: number | null;
}

/** The point inspector also carries time, provenance and layer diagnostics. */
export interface WindgramReading extends TileReading {
  hourIndex: number;
  validAt: string;
  heightAglReference: 'terrain' | 'model' | null;
  /** Omega at the inspected height. Negative values mean ascent. */
  verticalVelocityPaS: number | null;
  windSource: 'surface-10m' | 'model-level' | 'interpolated' | null;
  verticalVelocitySource: 'model-level' | 'interpolated' | null;
  verticalVelocityUnavailableReason: string | null;
  surfaceWindDirectionDeg: number | null;
  cloudCoverLowPercent: number | null;
  fineTerrainM?: number | null;
  terrainDeltaM?: number | null;
  belowGroundBridgeExceeded?: boolean;
  modelPblTopM: number | null;
  /** Published V2 layer diagnostics, independent of inspected height.
   * Speeds and surface-to-layer-top vector shear are m/s; bearings are wind-from
   * degrees clockwise from true north. */
  publishedLayerWind: {
    meanSpeedMps: number | null; meanDirectionDeg: number | null;
    topSpeedMps: number | null; topDirectionDeg: number | null;
    surfaceToTopShearMps: number | null;
    maxDepartureFromSurfaceMps?: number | null;
  } | null;
}
