// Physical readings at an hour and height, with published diagnostic context.

import { MELTING_LAYER } from '@av/contracts/weather';
import { HOUR_MS } from '@av/contracts/time';
import { SURFACE_WIND_AGL_M, SHEARED_LIFT } from '@av/soaring/parameters';
import { windFromComponents } from '@av/soaring';
import { omegaToVerticalVelocityMps } from './windgram-atmosphere.ts';
import {
  effectiveHourUsableLiftTopM,
  estimateThermalClimbAtHeight,
  isHourNativeLiftFallback,
} from './windgram-climb.ts';
import {
  celsiusToFahrenheit,
  clamp,
  mpsToKnots,
  finiteScalar,
} from './windgram-format.ts';
import { CU_TOP_TOLERANCE_M, LCL_TOLERANCE_M, hourPilotCeiling } from './windgram-clouds.ts';
import { SAMPLE_MATCH_EPSILON, CLOUD_RH_THRESHOLD_PERCENT, sampleHeight } from './windgram-sampling.ts';
import type { WindgramView } from './windgram-view.ts';

import { isBelowGroundBridgeExceeded } from './sounding-physics.ts';
import type { WindgramReading } from './scene-types.ts';

/** Shortest layer a wind shear rate is measured over, m. */
const MIN_SHEAR_DEPTH_M = 100;

function windShearAtHeight(sample: WindgramView['sampling'][number] | undefined, heightM: number): WindgramReading['windShear'] {
  if (!sample || sample.windU.length < 2 || heightM < sample.windU[0].altitudeM || heightM > sample.windU.at(-1)!.altitudeM) return null;
  const upper = sample.windU.findIndex(node => node.altitudeM > heightM);
  const index = upper < 0 ? sample.windU.length - 2 : upper - 1;
  // Over at least `MIN_SHEAR_DEPTH_M`: a thin layer by the ground (10 m wind to a first level 30 m up) turns the ordinary
  // surface wind gradient into a huge rate per km. It never reaches across a level with no wind.
  let top = index + 1;
  while (top < sample.windU.length - 1 && sample.windU[top]!.altitudeM - sample.windU[index]!.altitudeM < MIN_SHEAR_DEPTH_M &&
    Number.isFinite(sample.windU[top + 1]!.value) && Number.isFinite(sample.windV[top + 1]!.value)) top++;
  const a = sample.windU[index], b = sample.windU[top], av = sample.windV[index], bv = sample.windV[top];
  if (!a || !b || !av || !bv || b.altitudeM <= a.altitudeM || ![a.value, b.value, av.value, bv.value].every(Number.isFinite)) return null;
  const vectorChangeMps = Math.hypot(b.value - a.value, bv.value - av.value);
  return { lowerM: a.altitudeM, upperM: b.altitudeM, vectorChangeMps, perKmMps: vectorChangeMps * 1000 / (b.altitudeM - a.altitudeM) };
}

function samplePressureHpaAtHeight(levels: WindgramView['sourceHours'][number]['levels'] | undefined, zM: number): number | null {
  if (!levels?.length) return null;
  let loZ = -Infinity, loP = 0, hiZ = Infinity, hiP = 0;
  for (const l of levels) {
    const z = l.heightM, p = l.pressureHpa;
    if (z === null || !Number.isFinite(z) || p === null || !Number.isFinite(p) || p <= 0) continue;
    if (Math.abs(z - zM) < SAMPLE_MATCH_EPSILON) return p;
    if (z <= zM && z > loZ) { loZ = z; loP = p; }
    if (z >= zM && z < hiZ) { hiZ = z; hiP = p; }
  }
  if (!Number.isFinite(loZ) || !Number.isFinite(hiZ)) return null;
  return loZ === hiZ ? loP : loP * Math.pow(hiP / loP, (zM - loZ) / (hiZ - loZ));
}

function clampCloudPercent(value: number | null | undefined): number | null {
  const raw = finiteScalar(value);
  return raw === null ? null : clamp(raw, 0, 100);
}

function surfaceWindVector(surface: WindgramView['sourceHours'][number]['surface']): { u: number; v: number } | null {
  const u = finiteScalar(surface.windU), v = finiteScalar(surface.windV);
  if (u !== null && v !== null) return { u, v };
  const speed = finiteScalar(surface.windSpeedMps), dir = finiteScalar(surface.windDirectionDeg);
  if (speed === null || dir === null) return null;
  const rad = (dir * Math.PI) / 180;
  return { u: -speed * Math.sin(rad), v: -speed * Math.cos(rad) };
}

// Windgram shift cue (#144). Ignore stale pairs, light winds and small turns.
const SHIFT_MAX_HOURS = 1.5, SHIFT_MIN_MPS = 3, SHIFT_DELTA_KT = 10, SHIFT_TURN_DEG = 45, SHIFT_PEAK_KT = 18;
const STRATUS_MARGIN_M = 5, CU_BASE_MARGIN_M = 15;

function detectSurfaceWindShift(
  sourceHours: WindgramView['sourceHours'],
  index: number,
  gustKt: number | null,
): WindgramReading['surfaceWindShift'] {
  if (index <= 0) return null;
  const cur = sourceHours[index], prev = sourceHours[index - 1];
  if (!cur || !prev) return null;
  const dtHours = (Date.parse(cur.validAt) - Date.parse(prev.validAt)) / HOUR_MS;
  if (!(dtHours > 0 && dtHours <= SHIFT_MAX_HOURS)) return null;
  const w1 = surfaceWindVector(cur.surface), w0 = surfaceWindVector(prev.surface);
  if (!w1 || !w0) return null;
  const s1 = Math.hypot(w1.u, w1.v), s0 = Math.hypot(w0.u, w0.v);
  if (s1 < SHIFT_MIN_MPS || s0 < SHIFT_MIN_MPS) return null;
  const deltaKt = mpsToKnots(Math.hypot(w1.u - w0.u, w1.v - w0.v));
  if (deltaKt < SHIFT_DELTA_KT) return null;
  const cosAngle = clamp((w1.u * w0.u + w1.v * w0.v) / (s1 * s0), -1, 1);
  const shiftDeg = (Math.acos(cosAngle) * 180) / Math.PI;
  const peakKt = Math.max(mpsToKnots(s1), gustKt ?? 0);
  if (shiftDeg < SHIFT_TURN_DEG || peakKt < SHIFT_PEAK_KT) return null;
  return { deltaKt: Math.round(deltaKt), shiftDeg: Math.round(shiftDeg) };
}

function hasWarmLayerAboveSubfreezing(
  sample: WindgramView['sampling'][number] | undefined,
  precipMmHr: number | null,
): boolean {
  const nodes = sample?.temperatureC;
  if (!nodes?.length) return false;
  const activePrecip = precipMmHr !== null && Number.isFinite(precipMmHr) && precipMmHr > SHEARED_LIFT.maximumRainMmPerHour;
  const rhNodes = sample?.cloudHumidityPercent ?? sample?.relativeHumidityPercent;
  let lowestSubfreezingM: number | null = null;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    if (!Number.isFinite(node.value)) continue;
    if (node.value <= MELTING_LAYER.coldC && (lowestSubfreezingM === null || node.altitudeM < lowestSubfreezingM)) {
      lowestSubfreezingM = node.altitudeM;
    }
    if (lowestSubfreezingM !== null && node.altitudeM > lowestSubfreezingM && node.altitudeM <= lowestSubfreezingM + MELTING_LAYER.reachM && node.value > MELTING_LAYER.warmC) {
      const rhVal = rhNodes?.[i]?.value ?? sampleHeight(rhNodes ?? [], node.altitudeM);
      if (activePrecip || (rhVal !== null && Number.isFinite(rhVal) && rhVal >= MELTING_LAYER.moistRhPercent) || (rhVal === null && precipMmHr === null)) {
        return true;
      }
    }
  }
  return false;
}

interface HourInspectorCache {
  readonly warmLayerByHour: (boolean | undefined)[];
  readonly windShiftByHour: (WindgramReading['surfaceWindShift'] | undefined)[];
}

const inspectorCacheByView = new WeakMap<WindgramView, HourInspectorCache>();

function getHourInspectorMeta(view: WindgramView, index: number, gustKt: number | null) {
  let cache = inspectorCacheByView.get(view);
  if (!cache) {
    cache = {
      warmLayerByHour: new Array<boolean | undefined>(view.hours.length),
      windShiftByHour: new Array<WindgramReading['surfaceWindShift'] | undefined>(view.hours.length),
    };
    inspectorCacheByView.set(view, cache);
  }
  let warmLayerAloft = cache.warmLayerByHour[index];
  if (warmLayerAloft === undefined) {
    const precip = finiteScalar(view.sourceHours[index]?.surface.precipitationMmHr);
    warmLayerAloft = hasWarmLayerAboveSubfreezing(view.sampling[index], precip);
    cache.warmLayerByHour[index] = warmLayerAloft;
  }
  let surfaceWindShift = cache.windShiftByHour[index];
  if (surfaceWindShift === undefined) {
    surfaceWindShift = detectSurfaceWindShift(view.sourceHours, index, gustKt);
    cache.windShiftByHour[index] = surfaceWindShift;
  }
  return {
    warmLayerAloft,
    surfaceWindShift,
  };
}

// The pointer and inspector must agree on whether a lift snap would hide a gap.
export function cloudsAtHeight(view: WindgramView, index: number, z: number) {
  const sample = view.sampling[index];
  const analysis = view.cloudAnalyses?.[index];
  const cloudLayers = analysis?.layers ?? [];
  const highCloudOnly = analysis?.highCloudOnly ?? false;
  const activeCloudLayer =
    cloudLayers.find(l => l.kind === 'stratiform' && l.saturated && z >= l.baseM - STRATUS_MARGIN_M && z <= l.topM + STRATUS_MARGIN_M) ??
    cloudLayers.find(l => l.kind === 'stratiform' && z >= l.baseM - STRATUS_MARGIN_M && z <= l.topM + STRATUS_MARGIN_M) ??
    cloudLayers.find(l => l.kind !== 'stratiform' && z >= l.baseM - CU_BASE_MARGIN_M && z <= l.topM + CU_TOP_TOLERANCE_M) ??
    null;
  // Analysis orders layers by base and keeps unsupported moisture separate.
  let cloudSpanCount = 0, highest = -Infinity;
  let nearestCloudBaseAboveM: number | null = null;
  let nearestCloudTopBelowM: number | null = null;
  for (const l of cloudLayers) {
    if (l.baseM > z) nearestCloudBaseAboveM ??= l.baseM;
    if (l.topM < z && l.topM > highest) nearestCloudTopBelowM = l.depthM > 0 ? l.topM : null;
    if (l.depthM <= 0) continue;
    if (l.baseM > highest) cloudSpanCount++;
    highest = Math.max(highest, l.topM);
  }

  const rh = sample?.cloudHumidityPercent ?? sample?.relativeHumidityPercent ?? [];
  const cloudHumidityPercent = sampleHeight(rh, z);
  const moisture = analysis?.moisture.find(m => m.baseM <= z && z <= m.topM);
  const lo = nearestCloudTopBelowM, hi = nearestCloudBaseAboveM;
  const cloudGap = !activeCloudLayer && !moisture && lo !== null && hi !== null &&
    sampleHeight(rh, lo) !== null && sampleHeight(rh, hi) !== null &&
    !rh.some(n => n.altitudeM > lo && n.altitudeM < hi && !Number.isFinite(n.value))
    ? { baseM: lo, topM: hi } : null;

  return {
    cloudLayers, activeCloudLayer, cloudSpanCount, cloudGap, moisture,
    nearestCloudBaseAboveM, nearestCloudTopBelowM, highCloudOnly, cloudHumidityPercent,
  };
}

export function readWindgram(view: WindgramView, hourIndex: number, heightM: number): WindgramReading {
  const index = clamp(Math.round(hourIndex), 0, view.hours.length - 1);
  const sample = view.sampling[index];
  const z = clamp(heightM, view.floorM, view.topM);
  const gustKt = view.hours[index]?.gustKt ?? null;
  const hourMeta = getHourInspectorMeta(view, index, gustKt);
  const t = sample ? sampleHeight(sample.temperatureC, z) : null;
  const dewPointC = sample ? sampleHeight(sample.dewPointC, z) : null;
  const u = sample ? sampleHeight(sample.windU, z) : null, v = sample ? sampleHeight(sample.windV, z) : null;
  const wind = windFromComponents(u, v);
  const source = view.sourceHours[index];
  const omega = sample ? sampleHeight(sample.verticalVelocityPaS, z) : null;
  const pressureHpa = samplePressureHpaAtHeight(source?.levels, z);
  const waveVelocityMps = omegaToVerticalVelocityMps(omega, t, pressureHpa, z);
  const nativeWind = wind.speedMps !== null && sample?.windU.some(n => Math.abs(n.altitudeM - z) < SAMPLE_MATCH_EPSILON && Number.isFinite(n.value));
  const surface = source?.surface;
  const pblDepthM = surface?.pblHeightM ?? null;
  const modelTerrainM = source?.modelTerrainM ?? null;
  const fineTerrainM = source?.fineTerrainM ?? null;
  const terrainDeltaM = fineTerrainM !== null && modelTerrainM !== null ? fineTerrainM - modelTerrainM : null;
  const groundM = fineTerrainM ?? modelTerrainM;
  const ceiling = source ? hourPilotCeiling(source) : null;
  const usableTopM = source
    ? effectiveHourUsableLiftTopM(source, view.hours[index]?.usableLiftTopM)
    : (view.hours[index]?.usableLiftTopM ?? null);
  const isNativeFallback = source
    ? isHourNativeLiftFallback(source, view.hours[index]?.usableLiftTopM)
    : false;
  const climb = estimateThermalClimbAtHeight(
    z,
    groundM,
    usableTopM,
    source?.thermalTopM ?? null,
    source?.effectiveCloudLimitM ?? null,
    finiteScalar(source?.thermalVelocityMps),
    { modelTerrainM, isNativeFallback, dryUsableTopM: source?.mapLift.mslM ?? null },
  );

  const precipMmHr = finiteScalar(surface?.precipitationMmHr);

  const liquidRhPercent = sample ? sampleHeight(sample.relativeHumidityPercent, z) : null;
  const base = view.cloudAnalyses?.[index]?.convectiveLayer?.baseM ?? source?.surfaceLclM;
  const clouds = cloudsAtHeight(view, index, z);
  const { cloudHumidityPercent } = clouds;

  return {
    hourIndex: index,
    validAt: view.hours[index]?.validAt ?? '',
    heightM: z,
    heightAglM: groundM === null || z < groundM ? null : z - groundM,
    heightAglReference: fineTerrainM !== null ? 'terrain' : modelTerrainM !== null ? 'model' : null,
    temperatureF: t === null ? null : celsiusToFahrenheit(t),
    speedKt: wind.speedMps === null ? null : mpsToKnots(wind.speedMps),
    directionDeg: wind.directionDeg,
    gustKt,
    cloud: cloudHumidityPercent !== null && cloudHumidityPercent >= CLOUD_RH_THRESHOLD_PERCENT ? 'humidity'
      : base != null && Math.abs(z - base) < LCL_TOLERANCE_M ? 'potential' : null,
    dewPointC,
    relativeHumidityPercent: liquidRhPercent,
    verticalVelocityPaS: omega,
    windSource: wind.speedMps === null ? null : !nativeWind ? 'interpolated'
      : modelTerrainM !== null && Math.abs(z - modelTerrainM - SURFACE_WIND_AGL_M) < SAMPLE_MATCH_EPSILON ? 'surface-10m' : 'model-level',
    windShear: windShearAtHeight(sample, z),
    verticalVelocitySource: omega === null ? null : sample?.verticalVelocityPaS.some(n => Math.abs(n.altitudeM - z) < SAMPLE_MATCH_EPSILON) ? 'model-level' : 'interpolated',
    verticalVelocityUnavailableReason: omega === null
      ? (source?.levels.some(l => l.omegaPaS !== null && Number.isFinite(l.omegaPaS))
          ? 'Vertical motion unavailable at this height'
          : 'Vertical motion unavailable')
      : null,
    surfaceWindSpeedMps: finiteScalar(surface?.windSpeedMps),
    surfaceWindDirectionDeg: finiteScalar(surface?.windDirectionDeg),
    precipitationMmHr: precipMmHr,
    ...(source?.precipWindowH != null ? { precipWindowH: source.precipWindowH } : {}),
    capeJkg: finiteScalar(surface?.capeJkg),
    capeFactor: view.capeFactor,
    cloudCoverTotalPercent: clampCloudPercent(surface?.cloudCoverTotalPercent),
    cloudCoverLowPercent: clampCloudPercent(surface?.cloudCoverLowPercent),
    estimatedClimbMps: climb.estimatedClimbMps,
    peakClimbMps: climb.peakClimbMps,
    lapseCPer1000Ft: sample ? sampleHeight(sample.lapseCPer1000Ft, z) : null,
    waveVelocityMps,
    warmLayerAloft: hourMeta.warmLayerAloft,
    surfaceWindShift: hourMeta.surfaceWindShift,
    buoyancyShearRatio: finiteScalar(source?.buoyancyShearRatio),
    ...clouds,
    cloudBaseM: ceiling?.cloudBase ? ceiling.baseM : base ?? null,
    overdeveloped: source?.overdeveloped ?? null,
    cloudCapped: ceiling?.cloudBase ? true : (source?.cloudCapped ?? null),
    modelTerrainM,
    fineTerrainM,
    terrainDeltaM,
    ...(source && isBelowGroundBridgeExceeded(source) ? { belowGroundBridgeExceeded: true } : {}),
    nativeThermalTopM: source?.thermalTopM ?? null,
    modelPblTopM: pblDepthM === null || modelTerrainM === null ? null : modelTerrainM + pblDepthM,
    publishedLayerWind: source?.layerWind ?? null,
    ...(source?.outlook ? { outlook: true } : {}),
  };
}
