// Moist intervals locate decks. Model fractions supply sky cover.

import { CU_ABOVE_BASE_M, CU_BELOW_BASE_M, WEATHER_DISPLAY } from '@av/contracts/weather';
import { CLOUD_SUPPORT_MASK, SKY_COVER_TIERS } from '@av/contracts/layers';
import { pilotCeiling } from '@av/contracts/units';
import type { HourSampling, PublishedForecastHour } from './internal-meteo.ts';
import type { SkyCoverageCode, WindgramCloudLayerSummary } from './scene-types.ts';
import { CHART_TOP_MARGIN_M, LOW_CLOUD_TOP_AGL_M, HIGH_LOW_MAX_PERCENT, isProfileHighCloudOnly } from './sky.ts';
import { effectiveHourGroundM, effectiveHourUsableLiftTopM } from './windgram-climb.ts';
import { clamp, finiteScalar } from './windgram-format.ts';
import { CLOUD_RH_THRESHOLD_PERCENT, crossingHeight, sampleHeight } from './windgram-sampling.ts';
import { hourX } from './windgram-time-axis.ts';

/** A cumulus top raises a chart's top at most this far above its base: a towering top shows as overdevelopment, not as chart height. */
export const CU_TOP_REACH_M = 1000;

export const CLOUD_SCT_RH_PERCENT = WEATHER_DISPLAY.scatteredRhPercent;

/** Sky cover at or below this percent reads as clear. */
export const CLEAR_SKY_MAX_PERCENT = 5;
const FEW_MAX_PERCENT = 25, MID_CLOUD_TOP_AGL_M = 6000;

// Windgram deck and cover estimates (#143). Merge shallow gaps only in moist air.
const MIN_SLICE_M = 5, MAX_GAP_M = 120, GAP_RH_PERCENT = 78, MIN_UNSATURATED_M = 15;
const CU_OVERLAP_SHARE = 0.65;
const OD_TOTAL_SHARE = 0.85, OD_MIN_PERCENT = 72, SUBSTANTIAL_PERCENT = 48;
const MIN_OBSERVED_PERCENT = 8, CU_LOW_MIN_PERCENT = 10, CU_LOW_MAX_PERCENT = 86, CU_TOTAL_MAX_PERCENT = 60;
const CU_INITIAL_PERCENT = 22, CU_METRES_PER_PERCENT = 32, CU_DEPTH_MAX_PERCENT = 50;
export const LCL_TOLERANCE_M = 25;
// Hover near a cloud boundary. Only a reading inside the tower can trigger its hazard.
export const CU_BASE_INSET_M = 20, CU_TOP_TOLERANCE_M = 10;

/** Sky-cover code from 0..100% cloud fraction; BKN and OVC start at the sky strip's tiers. */
export function skyCoverageCode(percent: number | null | undefined): SkyCoverageCode {
  if (percent === null || percent === undefined || !Number.isFinite(percent) || percent <= CLEAR_SKY_MAX_PERCENT) return 'CLR';
  if (percent <= FEW_MAX_PERCENT) return 'FEW';
  if (percent < SKY_COVER_TIERS.broken) return 'SCT';
  if (percent < SKY_COVER_TIERS.overcast) return 'BKN';
  return 'OVC';
}

type ConvectiveCloudRegime = 'none' | 'cu' | 'od';

export const HIGH_INSTABILITY_CAPE_JKG = 1000;

const convectiveCloudLimits = (hour: PublishedForecastHour, includeMixedLayer: boolean): number[] =>
  [hour.effectiveCloudLimitM, hour.surfaceLclM, ...(includeMixedLayer ? [hour.mixedLayerLclM ?? null] : [])]
    .filter((v): v is number => v !== null && Number.isFinite(v));

/**
 * Classifies convective cloud development at condensation base from `@av/soaring` diagnostics:
 * - `'none'`: blue thermals (parcel top stays below condensation limit) or non-convective
 * - `'cu'`: fair-weather cumulus (`cloudCapped` or parcel reaches surface LCL / effective cloud limit)
 * - `'od'`: stratocumulus spreadout (`hour.overdeveloped === true` per `@av/soaring`'s `mixedLayerLclM` & `RH >= 85%` check)
 */
export function classifyConvectiveCloudRegime(hour: PublishedForecastHour): ConvectiveCloudRegime {
  const wStar = finiteScalar(hour.thermalVelocityMps);
  if (wStar === null || wStar <= 0) return 'none';
  if (hour.overdeveloped === true) return convectiveCloudLimits(hour, true).length ? 'od' : 'none';
  const limits = convectiveCloudLimits(hour, false);
  if (!limits.length) return 'none';
  const lclM = Math.min(...limits);
  const liftTopM = effectiveHourUsableLiftTopM(hour);
  const topM = Math.max(
    hour.thermalTopM !== null && Number.isFinite(hour.thermalTopM) ? hour.thermalTopM : -Infinity,
    liftTopM !== null && Number.isFinite(liftTopM) ? liftTopM : -Infinity,
  );
  return hour.cloudCapped === true || (Number.isFinite(topM) && topM >= lclM - LCL_TOLERANCE_M) ? 'cu' : 'none';
}

/** The hour's cumulus base, m MSL, as the Windgram draws it; null on blue hours. */
export function convectiveCloudBaseM(hour: PublishedForecastHour, regime = classifyConvectiveCloudRegime(hour)): number | null {
  if (regime === 'none') return null;
  const limits = convectiveCloudLimits(hour, regime === 'od');
  return limits.length ? Math.min(...limits) : null;
}

/**
 * Native column cloud-support check aligned with `PointCard`'s `CLOUD_SUPPORT_MASK`
 * (`cumulus: cuPotentialM >= 0 && w* > 0`, `overdeveloped`, `cloudCapped`).
 */
function hasNativeCloudSupport(hour: PublishedForecastHour): boolean {
  if (hour.cloudCapped === true || hour.overdeveloped === true) return true;
  if (hour.cloudSupport !== undefined && (hour.cloudSupport & CLOUD_SUPPORT_MASK) !== 0) return true;
  const wStar = finiteScalar(hour.thermalVelocityMps);
  if (wStar === null || wStar <= 0) return false;
  const cuPotential = finiteScalar(hour.cuPotentialM);
  if (cuPotential !== null) return cuPotential >= 0;
  const topM = finiteScalar(hour.thermalTopM);
  const lclM = finiteScalar(hour.surfaceLclM);
  return topM !== null && lclM !== null && topM >= lclM;
}

/**
 * Pilot ceiling for a forecast hour via `@av/contracts/units`'s `pilotCeiling`:
 * the map usable lift top held under the hour's cloud base (`surfaceLclM` when cloud-bearing).
 */
export function hourPilotCeiling(
  hour: PublishedForecastHour,
): { readonly m: number; readonly cloudBase: boolean; readonly dryTopM: number; readonly baseM: number | null } | null {
  const dryTopM = hour.mapLift.mslM;
  if (dryTopM === null) return null;
  const hasCloud = hasNativeCloudSupport(hour);
  const baseM = hasCloud
    ? (hour.surfaceLclM !== null && Number.isFinite(hour.surfaceLclM)
        ? hour.surfaceLclM
        : convectiveCloudBaseM(hour))
    : null;
  const ceiling = pilotCeiling(dryTopM, baseM);
  return ceiling ? { ...ceiling, dryTopM, baseM } : null;
}

/** Height (m MSL) of `hPa` by log-pressure through the hour's levels, extrapolated past the end levels; null under two levels. */
function heightAtPressureM(levels: PublishedForecastHour['levels'], hPa: number): number | null {
  const known = levels.filter(l => l.pressureHpa != null && l.heightM != null && l.pressureHpa > 0)
    .map(l => ({ p: l.pressureHpa!, z: l.heightM! })).sort((a, b) => b.p - a.p).filter((l, i, all) => i === 0 || l.p < all[i - 1]!.p);
  if (known.length < 2) return null;
  let i = 1;
  while (i < known.length - 1 && known[i]!.p > hPa) i++;
  const below = known[i - 1]!, above = known[i]!;
  return below.z + (above.z - below.z) * Math.log(below.p / hPa) / Math.log(below.p / above.p);
}

/**
 * Base of the model's own high-cloud band (its middle band's pressure top), m MSL; null where the model has no bands. Always
 * above the ground in practice (0.4 of surface pressure, or 350 hPa); past the profile's top level it is extrapolated by log-pressure.
 */
export function highCloudBaseM(hour: PublishedForecastHour): number | null {
  const tops = hour.cloudBandTops, scale = tops?.ofSurface ? hour.surfacePressureHpa : 1;
  return tops?.midTop && scale ? heightAtPressureM(hour.levels, tops.midTop * scale) : null;
}

interface MoistInterval {
  baseM: number;
  topM: number;
  maxRh: number;
}

export interface HourCloudAnalysis {
  readonly moisture: readonly MoistInterval[];
  readonly layers: readonly WindgramCloudLayerSummary[];
  readonly convectiveLayer: WindgramCloudLayerSummary | null;
  readonly highCloudOnly: boolean;
}

/**
 * Segments discrete mixed-phase stratiform RH cloud decks and convective Cumulus/OD cloud towers
 * across the vertical profile, estimating each layer's base, top, depth, cloud-top temperature,
 * glaciation state, and aviation sky-cover code.
 */
export function analyzeHourCloudLayers(
  hour: PublishedForecastHour | undefined,
  sample: HourSampling | undefined,
  chartTopM?: number,
): HourCloudAnalysis {
  if (!hour) return { moisture: [], layers: [], convectiveLayer: null, highCloudOnly: false };
  const groundM = effectiveHourGroundM(hour) ?? 0;
  const lowPct = finiteScalar(hour.surface.cloudCoverLowPercent);
  const totalPct = finiteScalar(hour.surface.cloudCoverTotalPercent);
  const rhNodes = sample?.cloudHumidityPercent ?? sample?.relativeHumidityPercent ?? [];
  const tempAt = (zM: number): number | null =>
    sample ? finiteScalar(sampleHeight(sample.temperatureC, zM)) : null;

  const tops = hour.cloudBandTops;
  const scale = tops?.ofSurface ? hour.surfacePressureHpa : 1;
  const bound = (pressure: number | undefined, fallback: number) =>
    (pressure && scale ? heightAtPressureM(hour.levels, pressure * scale) : null) ?? (groundM + fallback);
  const lowTop = bound(tops?.lowTop, LOW_CLOUD_TOP_AGL_M);
  const midTop = bound(tops?.midTop, MID_CLOUD_TOP_AGL_M);
  const bandFor = (baseM: number, topM: number): WindgramCloudLayerSummary['altitudeBand'] => {
    const mid = (baseM + topM) / 2;
    return mid < lowTop ? 'low' : mid < midTop ? 'mid' : 'high';
  };

  // 1) Extract contiguous moist mixed-phase RH intervals (>= 83% RH) across the column
  const rawMoist: MoistInterval[] = [];
  for (let i = 1; i < rhNodes.length; i++) {
    const a = rhNodes[i - 1]!, b = rhNodes[i]!;
    if (!Number.isFinite(a.value) || !Number.isFinite(b.value)) continue;
    const peak = Math.max(a.value, b.value);
    if (peak < CLOUD_SCT_RH_PERCENT) continue;
    let baseM = a.altitudeM;
    let topM = b.altitudeM;
    if (a.value < CLOUD_SCT_RH_PERCENT) baseM = crossingHeight(a, b, CLOUD_SCT_RH_PERCENT);
    if (b.value < CLOUD_SCT_RH_PERCENT) topM = crossingHeight(a, b, CLOUD_SCT_RH_PERCENT);
    if (topM - baseM < MIN_SLICE_M) continue;
    const prev = rawMoist.at(-1);
    if (prev && baseM - prev.topM <= MAX_GAP_M && a.value >= GAP_RH_PERCENT) {
      prev.topM = topM;
      prev.maxRh = Math.max(prev.maxRh, peak);
    } else {
      rawMoist.push({ baseM, topM, maxRh: peak });
    }
  }

  const intervals = rawMoist.filter(m => m.topM - m.baseM >= MIN_UNSATURATED_M || m.maxRh >= CLOUD_RH_THRESHOLD_PERCENT);
  const moisture: MoistInterval[] = [];
  const stratiformLayers: WindgramCloudLayerSummary[] = [];
  const fractions = { low: lowPct, mid: finiteScalar(hour.surface.cloudCoverMidPercent), high: finiteScalar(hour.surface.cloudCoverHighPercent) };
  // Only the part of a moist interval inside a band's bounds can use its cloud fraction.
  const addLayer = (m: MoistInterval) => {
    const saturated = m.maxRh >= CLOUD_RH_THRESHOLD_PERCENT;
    const altitudeBand = bandFor(m.baseM, m.topM);
    const coverPercent = fractions[altitudeBand];
    if (coverPercent === null || coverPercent <= CLEAR_SKY_MAX_PERCENT) {
      moisture.push(m);
      return;
    }
    const topTempC = tempAt(m.topM);
    stratiformLayers.push({
      kind: 'stratiform', altitudeBand, baseM: m.baseM, topM: m.topM,
      depthM: m.topM - m.baseM,
      coverageCode: skyCoverageCode(coverPercent), coverPercent,
      maxRhPercent: Math.round(clamp(m.maxRh, 0, 100)),
      saturated, topTempC, glaciated: topTempC !== null && topTempC <= WEATHER_DISPLAY.glaciatedTopC,
    });
  };
  for (const m of intervals) {
    let baseM = m.baseM;
    for (const topM of [lowTop, midTop, m.topM]) {
      if (topM <= baseM || topM > m.topM) continue;
      if (baseM === m.baseM && topM === m.topM) { addLayer(m); break; }
      let maxRh = Math.max(sampleHeight(rhNodes, baseM) ?? 0, sampleHeight(rhNodes, topM) ?? 0);
      for (const node of rhNodes) if (node.altitudeM > baseM && node.altitudeM < topM) maxRh = Math.max(maxRh, node.value);
      addLayer({ baseM, topM, maxRh });
      baseM = topM;
    }
  }

  // 2) Resolve convective Cumulus / Overdeveloped cloud layer with parcel/moist depth and cloud-top glaciation
  const regime = classifyConvectiveCloudRegime(hour);
  let convectiveLayer: WindgramCloudLayerSummary | null = null;
  if (regime !== 'none') {
    const baseM = convectiveCloudBaseM(hour, regime);
    if (baseM !== null) {
      const overlappingMoist = intervals.find(l => l.baseM <= baseM + CU_ABOVE_BASE_M && l.topM >= baseM - CU_BELOW_BASE_M);
      const parcelTop = finiteScalar(hour.thermalTopM);
      const cuPot = finiteScalar(hour.cuPotentialM);
      const candidateTop = Math.max(
        parcelTop ?? -Infinity,
        overlappingMoist?.topM ?? -Infinity,
        cuPot !== null && cuPot > 0 ? baseM + cuPot : -Infinity,
      );
      const diagnosedTop = Number.isFinite(candidateTop) && candidateTop > baseM ? candidateTop : null;
      const topM = diagnosedTop ?? baseM;
      const depthM = diagnosedTop !== null ? Math.max(0, diagnosedTop - baseM) : 0;
      const maxRhAtBase = (overlappingMoist ? Math.round(overlappingMoist.maxRh) : null)
        ?? (rhNodes.length ? Math.round(clamp(sampleHeight(rhNodes, baseM) ?? 0, 0, 100)) || null : null);
      let coverPercent: number;
      if (regime === 'od') {
        coverPercent = Math.min(100, Math.round(Math.max(lowPct ?? 0, (totalPct ?? 0) * OD_TOTAL_SHARE, OD_MIN_PERCENT)));
      } else if (lowPct !== null && lowPct >= MIN_OBSERVED_PERCENT) {
        coverPercent = clamp(Math.round(lowPct), CU_LOW_MIN_PERCENT, CU_LOW_MAX_PERCENT);
      } else if (totalPct !== null && totalPct >= MIN_OBSERVED_PERCENT && totalPct <= CU_TOTAL_MAX_PERCENT) {
        coverPercent = Math.round(totalPct);
      } else if (depthM > 0) {
        coverPercent = Math.min(CU_DEPTH_MAX_PERCENT, Math.round(CU_INITIAL_PERCENT + depthM / CU_METRES_PER_PERCENT));
      } else {
        coverPercent = Math.round(clamp(lowPct ?? totalPct ?? 0, 0, 100));
      }
      const topTempC = depthM > 0 ? tempAt(topM) : null;
      convectiveLayer = {
        kind: regime === 'od' ? 'overdeveloped' : 'cumulus',
        altitudeBand: bandFor(baseM, topM),
        baseM,
        topM,
        depthM,
        coverageCode: skyCoverageCode(coverPercent),
        coverPercent,
        maxRhPercent: maxRhAtBase,
        saturated: (overlappingMoist?.maxRh ?? 0) >= CLOUD_RH_THRESHOLD_PERCENT,
        topTempC,
        glaciated: topTempC !== null && topTempC <= WEATHER_DISPLAY.glaciatedTopC,
      };
    }
  }

  const filteredStratiform = convectiveLayer
    ? stratiformLayers.filter(l => {
        if (l.saturated) return true;
        const overlap = Math.min(l.topM, convectiveLayer!.topM) - Math.max(l.baseM, convectiveLayer!.baseM);
        return overlap < l.depthM * CU_OVERLAP_SHARE;
      })
    : stratiformLayers;

  const layers = [...filteredStratiform, ...(convectiveLayer ? [convectiveLayer] : [])]
    .sort((a, b) => a.baseM - b.baseM);

  const highPct = fractions.high;
  const hasSubstantialInDomainLayer = layers.some(
    l => l.altitudeBand !== 'high' && (chartTopM === undefined || l.baseM <= chartTopM + CHART_TOP_MARGIN_M) && (l.coverPercent >= SUBSTANTIAL_PERCENT || l.saturated || l.kind === 'overdeveloped'),
  );
  const highCloudOnly = isProfileHighCloudOnly({
    totalCover: totalPct,
    lowCover: lowPct,
    midCover: fractions.mid,
    highCover: highPct,
    lowOrOd: hour.overdeveloped === true || hasSubstantialInDomainLayer || convectiveLayer !== null,
    cloudSupport: hour.cloudSupport,
    modelTerrainM: groundM,
    surfacePressureHpa: hour.surfacePressureHpa,
    cloudBandTops: tops ?? null,
    chartTopM,
    levels: hour.levels,
  });

  return { moisture, layers, convectiveLayer, highCloudOnly };
}

export interface SkyCoverSpan {
  readonly x: number;
  readonly width: number;
  readonly tier: 'bkn' | 'ovc';
  readonly coverPercent: number;
  /** The hour's cloud is high cloud only (analyzeHourCloudLayers().highCloudOnly). */
  readonly highLevelOnly?: boolean;
}

/**
 * Builds contiguous top-of-plot sky-cover ceiling spans for Broken (65–84%)
 * or Overcast (>=85%) model total cloud, distinguishing high cirrus shade (`highLevelOnly`) from
 * thick low/mid overcast inside the soaring domain.
 */
export function buildSkyCoverSpans(args: {
  sourceHours: readonly PublishedForecastHour[];
  viewHours: readonly { x: number }[];
  columnWidth: number;
  leftBound: number;
  rightBound: number;
  highCloudOnly: readonly boolean[];
}): SkyCoverSpan[] {
  const { sourceHours, viewHours, columnWidth, leftBound, rightBound } = args;
  if (!viewHours.length) return [];
  const spans: SkyCoverSpan[] = [];

  for (let i = 0; i < viewHours.length; i++) {
    const src = sourceHours[i];
    const totalPct = finiteScalar(src?.surface.cloudCoverTotalPercent);
    if (totalPct === null) continue;
    const pct = clamp(totalPct, 0, 100);
    const tier = skyCoverTier(pct);
    if (!tier) continue;
    const highLevelOnly = args.highCloudOnly[i] === true;

    const x0 = Math.max(leftBound, hourX(viewHours, i - 0.5, columnWidth));
    const x1 = Math.min(rightBound, hourX(viewHours, i + 0.5, columnWidth));
    const width = x1 - x0;
    if (width <= 0.2) continue;
    appendSkyCoverSpan(spans, { x: x0, width, tier, coverPercent: pct, ...(highLevelOnly ? { highLevelOnly: true } : {}) });
  }
  return spans;
}

/** Low cloud under this (%) leaves heavy sky cover to high cloud. */
export const HIGH_ONLY_LOW_CLOUD_PERCENT = HIGH_LOW_MAX_PERCENT;

/** Broken or overcast at `pct` total cloud, else null. */
export const skyCoverTier = (pct: number): SkyCoverSpan['tier'] | null =>
  pct >= SKY_COVER_TIERS.overcast ? 'ovc' : pct >= SKY_COVER_TIERS.broken ? 'bkn' : null;

/** Appends `span`, merged into the last span when it is the same kind and touches it. */
export function appendSkyCoverSpan(spans: SkyCoverSpan[], span: SkyCoverSpan): void {
  const prev = spans.at(-1);
  if (prev && prev.tier === span.tier && Boolean(prev.highLevelOnly) === Boolean(span.highLevelOnly) && Math.abs(prev.x + prev.width - span.x) < 0.75) {
    spans[spans.length - 1] = { ...prev, width: span.x + span.width - prev.x, coverPercent: Math.max(prev.coverPercent, span.coverPercent) };
  } else spans.push(span);
}
