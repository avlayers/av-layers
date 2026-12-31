// Format inspector readings; DOM interaction lives in windgram-interaction.ts.
import { MINUTE_MS } from '@av/contracts/time';
import { formatMapLiftCell, formatNumber, formatPlaceTime, formatPointMapLift, resolvedWindUnit } from '@av/client';
import { MPH_PER_MPS } from '@av/contracts/units';
import { shortTimeZoneNameAt, timeZoneOffsetMinutesAt } from '@av/client/timezone';
import { clamp, compassDegrees, fahrenheitToCelsius, formatClimbRate, formatGust, formatQuantity, knotsToMps, METRES_PER_THOUSAND_FEET, outlookHeightM, outlookStepM, precipIntervalDetail, surfaceGustMps, type DisplayUnits } from './windgram-format.ts';
import { visibleTolM } from './windgram-hit-test.ts';
import { readWindgram } from './windgram-inspector.ts';
import { CLOUD_RH_THRESHOLD_PERCENT } from './windgram-sampling.ts';
import type { WindgramView } from './windgram-view.ts';
import type { WindgramReading } from './scene-types.ts';

type MapLiftSummary = WindgramView['sourceHours'][number]['mapLift'];

const CU_SNAP_TOLERANCE_M = 2, CAP_DROP_M = 25, MIN_CAPPED_CLIMB_MPS = 0.08;
const CALM_KT = 0.1;
const SHORT_WEEKDAYS_UTC = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const barbSpeed = (knots: number, system: DisplayUnits) => formatQuantity(knotsToMps(knots), 'wind', undefined, system);
const windSources = {
  'surface-10m': 'Native 10 m wind',
  'model-level': 'Model level',
  interpolated: 'Interpolated',
};
const cloudLabels = {
  humidity: `Moisture · RH ≥${CLOUD_RH_THRESHOLD_PERCENT}%`,
  potential: 'Potential cloud base',
};

function hasAdjacentOffsetTransition(view: WindgramView, hourIndex: number, offsetMinutes: number): boolean {
  for (const neighborIdx of [hourIndex - 1, hourIndex + 1]) {
    const neighbor = view.hours[neighborIdx];
    if (!neighbor) continue;
    const neighborMs = Date.parse(neighbor.validAt);
    if (Number.isFinite(neighborMs) && timeZoneOffsetMinutesAt(neighborMs, view.timeZone) !== offsetMinutes) {
      return true;
    }
  }
  return false;
}

interface HourClockMeta {
  readonly validAt: string;
  readonly compactTime: string;
  readonly accessibleStamp: string;
}

const clockCacheByView = new WeakMap<WindgramView, (HourClockMeta | undefined)[]>();

function resolveHourClockMeta(view: WindgramView, hourIndex: number, validAt: string): HourClockMeta {
  let slots = clockCacheByView.get(view);
  if (!slots) {
    slots = new Array<HourClockMeta | undefined>(view.hours.length);
    clockCacheByView.set(view, slots);
  }
  const existing = slots[hourIndex];
  if (existing && existing.validAt === validAt) return existing;

  const validMs = Date.parse(validAt);
  const frameOffsetMinutes = Number.isFinite(validMs)
    ? timeZoneOffsetMinutesAt(validMs, view.timeZone)
    : view.offsetMinutes;
  const isTransitionHour = Number.isFinite(validMs) && hasAdjacentOffsetTransition(view, hourIndex, frameOffsetMinutes);
  const zoneTag = view.isUtcFallback
    ? 'UTC'
    : isTransitionHour
      ? shortTimeZoneNameAt(validMs, view.timeZone)
      : '';

  const stampRaw = formatPlaceTime(validMs, frameOffsetMinutes, 'stamp');
  const stampSplit = stampRaw.indexOf(' (');
  const accessibleStamp = zoneTag && stampSplit > 0
    ? `${stampRaw.slice(0, stampSplit)} ${zoneTag}${stampRaw.slice(stampSplit)}`
    : stampRaw;

  let compactTime = '';
  if (Number.isFinite(validMs)) {
    const shifted = new Date(validMs + frameOffsetMinutes * MINUTE_MS);
    const h24 = shifted.getUTCHours();
    const mins = shifted.getUTCMinutes();
    const hm = `${String(h24).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
    const tagged = zoneTag ? `${hm} ${zoneTag}` : hm;
    compactTime = view.dayPanels?.length ? `${SHORT_WEEKDAYS_UTC[shifted.getUTCDay()]!} ${tagged}` : tagged;
  }

  const meta: HourClockMeta = { validAt, compactTime, accessibleStamp };
  if (hourIndex >= 0 && hourIndex < slots.length) slots[hourIndex] = meta;
  return meta;
}

export function formatWindgramHourStamp(view: WindgramView, hourIndex: number, validAt: string): string {
  return resolveHourClockMeta(view, hourIndex, validAt).accessibleStamp;
}

/** The tile's short hour label, such as `15:00`, `01:00 EDT` or `Sat 15:00` on a stitched chart. */
export function formatWindgramHourTag(view: WindgramView, hourIndex: number, validAt: string): string {
  return resolveHourClockMeta(view, hourIndex, validAt).compactTime;
}

function isMapLiftDonorReference(
  lift: MapLiftSummary,
  reading: WindgramReading,
): boolean {
  if (lift.agl?.status !== 'valid' || lift.agl.value === null) return false;
  return reading.fineTerrainM != null && lift.mslM !== null && Math.abs((lift.mslM - lift.agl.value) - reading.fineTerrainM) >= 1;
}

export function formatSnappedMapLiftAgl(
  lift: MapLiftSummary,
  reading: WindgramReading,
  system: DisplayUnits,
  includeSiteClearance = false,
): string {
  const cappedDropM = lift.mslM !== null && reading.heightM < lift.mslM - 0.5 ? lift.mslM - reading.heightM : 0;
  const base = cappedDropM > 0 && lift.agl?.status === 'valid' && lift.agl.value !== null
    ? formatQuantity(Math.max(0, lift.agl.value - cappedDropM), 'elevation', undefined, system)
    : formatMapLiftCell(lift.agl, system);
  if (includeSiteClearance && reading.heightAglM !== null && isMapLiftDonorReference(lift, reading)) {
    const refLabel = reading.heightAglReference === 'model' ? 'model AGL' : 'site AGL';
    return `${base} AGL (${formatQuantity(reading.heightAglM, 'elevation', undefined, system)} ${refLabel})`;
  }
  return `${base} AGL`;
}

/** True when `reading` sits at the plotted/snapped cumulus base altitude. */
export function isAtCuBase(
  reading: Pick<WindgramReading, 'cloudCapped' | 'cloudBaseM' | 'heightM'>,
): boolean {
  return Boolean(reading.cloudCapped) &&
    reading.cloudBaseM !== null &&
    Math.abs(reading.heightM - reading.cloudBaseM) <= CU_SNAP_TOLERANCE_M;
}

interface SnappedTolClimbChoice {
  readonly climbMps: number;
  readonly tileCaption: '▲ Cu base' | '▲ At ceiling' | '▲ Peak lift';
}

/** Climb shown at a snapped Top of Lift: the climb at a capped ceiling, else the column's peak climb. */
export function resolveSnappedTolClimb(
  reading: Pick<WindgramReading, 'cloudCapped' | 'cloudBaseM' | 'nativeThermalTopM' | 'heightM' | 'estimatedClimbMps' | 'peakClimbMps'>,
): SnappedTolClimbChoice | null {
  const atCuBase = isAtCuBase(reading);
  const capped = atCuBase || (reading.nativeThermalTopM !== null && reading.heightM < reading.nativeThermalTopM - CAP_DROP_M);
  if (capped && reading.estimatedClimbMps !== null && reading.estimatedClimbMps >= MIN_CAPPED_CLIMB_MPS) {
    return { climbMps: reading.estimatedClimbMps, tileCaption: atCuBase ? '▲ Cu base' : '▲ At ceiling' };
  }
  if (reading.peakClimbMps !== null && reading.peakClimbMps > 0) return { climbMps: reading.peakClimbMps, tileCaption: '▲ Peak lift' };
  return null;
}

function surfaceDetails(view: WindgramView, reading: WindgramReading): string[] {
  const system = view.unitSystem;
  const rainLabel = view.precipitationSemantics === 'instantRate' ? 'Precipitation rate sample'
    : view.precipitationSemantics === 'windowMeanRate' ? 'Mean precipitation rate (preceding interval)' : 'Precipitation rate (timing unspecified)';
  const precipDetail = reading.precipitationMmHr === null
    ? 'Precipitation rate unavailable'
    : (() => {
      const rate = formatQuantity(reading.precipitationMmHr, 'rainRate', undefined, system);
      const interval = precipIntervalDetail(reading.precipitationMmHr, reading.precipWindowH, reading.outlook, system);
      if (interval) return `Precip (${interval.windowTag}) ${rate} (${interval.totalText} total)`;
      if (reading.precipWindowH === 0) return `Precip (instant) ${rate}`;
      return `${rainLabel} ${rate}`;
    })();
  const layer = reading.publishedLayerWind;
  const wind = (speed: number | null, direction: number | null) => speed === null ? 'unavailable'
    : `${formatQuantity(speed, 'wind', undefined, system)}${direction === null || speed === 0 ? '' : ` from ${compassDegrees(direction)}`}`;
  const fineTerrainDetail =
    reading.fineTerrainM != null && reading.terrainDeltaM != null && Math.abs(reading.terrainDeltaM) >= 5
      ? `Ground ${formatQuantity(reading.fineTerrainM, 'elevation', undefined, system)} MSL (${reading.terrainDeltaM > 0 ? '+' : ''}${formatQuantity(reading.terrainDeltaM, 'elevation', undefined, system)} vs model ground)`
      : reading.fineTerrainM != null
        ? `Ground ${formatQuantity(reading.fineTerrainM, 'elevation', undefined, system)} MSL`
        : null;
  const shift = reading.surfaceWindShift;
  const shiftDetail = shift
    ? `1h surface wind shift (${formatQuantity(knotsToMps(shift.deltaKt), 'wind', undefined, system)}, ${shift.shiftDeg}°)`
    : null;
  return [
    `Model surface wind ${wind(reading.surfaceWindSpeedMps, reading.surfaceWindDirectionDeg)}`,
    reading.gustKt === null ? null : `${view.gustLabel} ${formatGust(surfaceGustMps(knotsToMps(reading.gustKt), reading.surfaceWindSpeedMps), system)}`,
    `w* ${formatQuantity(view.sourceHours[reading.hourIndex]?.thermalVelocityMps ?? null, 'lift', 1, system)}`,
    shiftDetail,
    precipDetail,
    reading.warmLayerAloft ? 'Warm layer aloft (>0.5 °C above sub-freezing layer)' : null,
    `${view.capeLabel} ${reading.capeJkg === null ? 'unavailable' : `${formatNumber(reading.capeJkg)} J/kg`}`,
    fineTerrainDetail,
    reading.belowGroundBridgeExceeded ? 'Valley ceiling (>1,000 m below model ground)' : null,
    ...([['Model ground', reading.modelTerrainM], ['LCL', reading.cloudBaseM],
      ['Parcel top', reading.nativeThermalTopM],
      ['Model boundary-layer top', reading.modelPblTopM]] as const)
      .map(([label, height]) => height === null ? null : `${label} ${formatQuantity(height, 'elevation', undefined, system)} MSL`),
    ...(layer ? [
      `Layer mean wind ${wind(layer.meanSpeedMps, layer.meanDirectionDeg)}`,
      `Layer top wind ${wind(layer.topSpeedMps, layer.topDirectionDeg)}`,
      `Surface-to-layer-top shear ${layer.surfaceToTopShearMps === null ? 'unavailable' : formatQuantity(layer.surfaceToTopShearMps, 'wind', undefined, system)}`,
      ...(layer.maxDepartureFromSurfaceMps != null
        ? [`Maximum wind difference from surface within layer ${formatQuantity(layer.maxDepartureFromSurfaceMps, 'wind', undefined, system)}`]
        : []),
    ] : []),
  ].filter((text): text is string => text !== null);
}

export function outlookSpan(metres: number, system: DisplayUnits, clearance: boolean, sign = '') {
  const m = outlookHeightM(metres, system, clearance);
  return (m ? sign : '<') + formatQuantity(m || outlookStepM(system), 'elevation', 0, system);
}

/** The tile and live readout use the full interval even when its top is off scale. */
export function cloudDepthText(reading: Pick<WindgramReading, 'activeCloudLayer' | 'cloudGap' | 'outlook'>, system: DisplayUnits): string | null {
  const span = reading.activeCloudLayer ?? reading.cloudGap;
  if (!span || !(span.topM > span.baseM)) return null;
  const depth = span.topM - span.baseM;
  if (reading.outlook) return outlookSpan(depth, system, !!reading.cloudGap);
  return formatQuantity(depth, 'elevation', 0, system).replace(/^0 /, '<1 ');
}

export function formatWindgramReading(view: WindgramView, reading: WindgramReading, scope: 'surface' | 'height'): string[] {
  if (scope === 'surface') return surfaceDetails(view, reading);
  const system = view.unitSystem;
  const layer = reading.activeCloudLayer, span = layer ?? reading.cloudGap;
  const depth = cloudDepthText(reading, system);
  const name = !layer ? 'Cloud gap' : layer.kind === 'stratiform' ? 'Deck depth' : layer.kind === 'cumulus' ? 'Cumulus depth' : 'Overdevelopment depth';
  const height = (m: number) => formatQuantity(m, 'elevation', 0, system);
  return [
    reading.temperatureF == null ? 'Temperature unavailable' : `${formatQuantity(fahrenheitToCelsius(reading.temperatureF), 'temperature', 1, system)}`,
    reading.speedKt == null
      ? 'Wind unavailable'
      : reading.speedKt < CALM_KT
        ? 'Calm'
        : `${barbSpeed(reading.speedKt, system)}${reading.directionDeg == null ? '' : ` from ${compassDegrees(reading.directionDeg)}`}`,
    reading.windSource === null ? null : windSources[reading.windSource],
    reading.windShear === null
      ? 'Layer wind shear unavailable'
      : resolvedWindUnit(system) === 'mph'
        ? `Layer wind shear ${((reading.windShear.perKmMps * MPH_PER_MPS * METRES_PER_THOUSAND_FEET) / 1000).toFixed(1)} mph/1,000 ft (${formatQuantity(reading.windShear.lowerM, 'elevation', undefined, system)}–${formatQuantity(reading.windShear.upperM, 'elevation', undefined, system)} MSL)`
        : `Layer wind shear ${reading.windShear.perKmMps.toFixed(1)} m/s per km (${formatQuantity(reading.windShear.lowerM, 'elevation', undefined, system)}–${formatQuantity(reading.windShear.upperM, 'elevation', undefined, system)} MSL)`,
    reading.dewPointC === null ? 'Dew point unavailable' : `Dew point ${formatQuantity(reading.dewPointC, 'temperature', 1, system)}`,
    reading.relativeHumidityPercent === null
      ? (reading.cloudHumidityPercent != null ? `Model RH ${Math.round(reading.cloudHumidityPercent)}% (liquid RH unavailable)` : 'RH unavailable')
      : `RH ${Math.round(reading.relativeHumidityPercent)}%`,
    reading.verticalVelocityPaS === null
      ? reading.verticalVelocityUnavailableReason
      : `Vertical motion ${reading.verticalVelocityPaS.toFixed(2)} Pa/s (${reading.verticalVelocityPaS < 0 ? 'ascent' : reading.verticalVelocityPaS > 0 ? 'subsidence' : 'neutral'}${reading.waveVelocityMps != null && Number.isFinite(reading.waveVelocityMps) ? `, ~${formatClimbRate(Math.abs(reading.waveVelocityMps), system).replace(/^\+/, '')}` : ''}; ${reading.verticalVelocitySource === 'model-level' ? 'model level' : 'interpolated'})`,
    reading.cloudSpanCount && reading.cloudSpanCount > 1 ? `${reading.cloudSpanCount} cloud layers` : null,
    depth && span ? `${name} ${depth} · ${height(span.baseM)}–${height(span.topM)} MSL` : reading.cloud === null ? null : cloudLabels[reading.cloud],
    layer?.topTempC != null ? `Cloud top ${formatQuantity(layer.topTempC, 'temperature', 0, system)}` : null,
    ...surfaceDetails(view, reading),
  ].filter((value): value is string => value !== null);
}

/** One-line readout of an hour at Top of Lift when it lies inside the scale, else 90 m above ground. */
export function formatHourReadout(view: WindgramView, hourIndex: number, system: DisplayUnits): string {
  const hour = view.hours[hourIndex]!;
  const sourceHour = view.sourceHours[hourIndex]!;
  const when = formatWindgramHourStamp(view, hourIndex, hour.validAt);
  const minFloorM = Math.max(view.floorM, sourceHour.mapLift.terrainM ?? sourceHour.modelTerrainM ?? view.floorM);
  const tolM = visibleTolM(view, hourIndex);
  const inspectM = tolM ?? clamp(minFloorM + 90, minFloorM, view.topM);
  const reading = readWindgram(view, hourIndex, inspectM);
  return `${when} · ${formatPointMapLift(sourceHour.mapLift, system)} · ${formatWindgramReading(view, reading, tolM !== null ? 'height' : 'surface').join(' · ')}`;
}
