// Atmospheric field layers of the chart:
// 1. Environmental temperature inversion layers (dT/dz > 0) rendered as dark stratified lids.
// 2. Hydrostatic vertical velocity w = -ω R_d T / (p g) for resolved model ascent aloft.
// 3. Contoured model cloud decks.
// The climb dome lives in `windgram-climb.ts`; cloud layers and sky cover in `windgram-clouds.ts`.

import { windFromComponents } from '@av/soaring';
import {
  geometricWFromOmegaMps,
} from '@av/thermodynamics';
import type { FieldNode, HourSampling, PublishedForecastHour } from './internal-meteo.ts';
import { effectiveHourGroundM, effectiveHourUsableLiftTopM } from './windgram-climb.ts';
import type { HourCloudAnalysis } from './windgram-clouds.ts';
import { clamp, finiteScalar, mpsToKnots } from './windgram-format.ts';
import { buildStabilityFieldPaths } from './windgram-geometry.ts';
import { contourGridIsobands } from './windgram-isobands.ts';
import {
  profileHeightGaps,
  sampleHeight,
  stabilityDisplayNodes,
  withHeightGaps,
} from './windgram-sampling.ts';
import { heightToY, yToHeight, type WindgramScale } from './windgram-vertical.ts';
import { hourX } from './windgram-time-axis.ts';

/** Minimum resolved statically stable upward vertical velocity (m/s, ~120 / ~295 ft/min) contoured as model ascent aloft. */
export const WAVE_ASCENT_MIN_MPS = 0.6;
const WAVE_ASCENT_STRONG_MPS = 1.5;
/** Minimum resolved statically stable downward vertical velocity magnitude (m/s) contoured as subsidence above the convective BL. */
export const SUBSIDENCE_MIN_MPS = 0.35;
const SUBSIDENCE_STRONG_MPS = 0.7;
/** Filter near-adiabatic convective chimneys (<= -2.45 °C/1kft) and light-wind (<12 kt) plumes on background ascent contours. */
const WAVE_MIN_LAPSE_C_PER_1000FT = -2.45;
const WAVE_MIN_WIND_KT = 12;

/**
 * Hydrostatic conversion from pressure vertical velocity ω (Pa/s, negative = ascent)
 * to geometric vertical velocity w (m/s, positive = ascent), delegating to `@av/thermodynamics`.
 */
export function omegaToVerticalVelocityMps(
  omegaPaS: number | null,
  temperatureC: number | null,
  pressureHpa: number | null,
  altitudeM: number,
): number | null {
  if (omegaPaS === null || !Number.isFinite(omegaPaS)) return null;
  const tempC = temperatureC !== null && Number.isFinite(temperatureC) ? temperatureC : 15 - 0.0065 * altitudeM;
  if (!(tempC + 273.15 > 50)) return null;
  const pHpa = pressureHpa !== null && Number.isFinite(pressureHpa) && pressureHpa > 10
    ? pressureHpa
    : 1013.25 * Math.pow(Math.max(0.1, 1 - (0.0065 * clamp(altitudeM, 0, 11_000)) / 288.15), 5.25588);
  const w = geometricWFromOmegaMps(omegaPaS, pHpa, tempC);
  return Number.isFinite(w) ? w : null;
}

/**
 * Drawn wave velocity (m/s) of one level: NaN without omega, 0 inside the thermal column,
 * in unstable air or in light or missing wind, otherwise w from omega.
 */
export function waveVelocityMps(
  level: PublishedForecastHour['levels'][number] & { heightM: number },
  thermalCeilingM: number,
  lapseNodes: readonly FieldNode[],
): number {
  if (level.omegaPaS === null || !Number.isFinite(level.omegaPaS)) return NaN;
  if (level.heightM <= thermalCeilingM + 20) return 0;
  const localLapse = lapseNodes.length ? sampleHeight(lapseNodes, level.heightM) : null;
  if (localLapse === null || !Number.isFinite(localLapse) || localLapse <= WAVE_MIN_LAPSE_C_PER_1000FT) return 0;
  const wind = windFromComponents(finiteScalar(level.uWindMps), finiteScalar(level.vWindMps));
  if (wind.speedMps === null || mpsToKnots(wind.speedMps) < WAVE_MIN_WIND_KT) return 0;
  return omegaToVerticalVelocityMps(level.omegaPaS, level.temperatureC, level.pressureHpa, level.heightM) ?? NaN;
}

/**
 * Drawn subsidence speed (m/s, positive downward) of one level: NaN without omega,
 * 0 inside or at the convective BL top, in unstable air, or during ascent (omega <= 0).
 */
function subsidenceVelocityMps(
  level: PublishedForecastHour['levels'][number] & { heightM: number },
  convectiveBlTopM: number,
  lapseNodes: readonly FieldNode[],
): number {
  if (level.omegaPaS === null || !Number.isFinite(level.omegaPaS)) return NaN;
  if (level.omegaPaS <= 0) return 0;
  if (level.heightM <= convectiveBlTopM + 20) return 0;
  const localLapse = lapseNodes.length ? sampleHeight(lapseNodes, level.heightM) : null;
  if (localLapse === null || !Number.isFinite(localLapse) || localLapse <= WAVE_MIN_LAPSE_C_PER_1000FT) return 0;
  const w = omegaToVerticalVelocityMps(level.omegaPaS, level.temperatureC, level.pressureHpa, level.heightM);
  return w === null ? NaN : Math.max(0, -w);
}

type VelocityProfile = {
  readonly nodes: readonly FieldNode[];
  readonly gaps: readonly (readonly [number, number])[];
  readonly minAltitudeM?: number;
};

function contourVerticalVelocityGrid(args: {
  profiles: readonly (VelocityProfile | null)[];
  hours: readonly { x: number }[];
  scale: WindgramScale;
  columnWidth: number;
  leftBound?: number;
  rightBound?: number;
  thresholds: readonly number[];
  classNames: readonly string[];
}): Record<string, string> {
  const { profiles, hours, scale, columnWidth, leftBound, rightBound, thresholds, classNames } = args;
  const { top: plotTop, bottom: plotBottom } = scale;
  const minThreshold = thresholds[0]!;
  if (plotBottom <= plotTop || !profiles.some(p => p !== null && p.nodes.some(n => Number.isFinite(n.value) && n.value >= minThreshold))) {
    return {};
  }
  const plotH = plotBottom - plotTop;
  const rows = Math.max(6, Math.ceil(plotH / 4));
  const zAtRow = new Float64Array(rows + 1);
  for (let r = 0; r <= rows; r++) zAtRow[r] = yToHeight(scale, plotTop + (r / rows) * plotH);
  const n = hours.length;
  const lBound = leftBound ?? hourX(hours, -0.5, columnWidth);
  const rBound = rightBound ?? hourX(hours, n - 0.5, columnWidth);
  const subCols = Math.max(6, n * 6);
  const stride = subCols + 1;
  const xs = new Float64Array(stride);
  const gridValues = new Float32Array((rows + 1) * stride);
  const sampleHourW = (idx: number, z: number) => {
    const prof = profiles[clamp(idx, 0, n - 1)];
    if (!prof) return 0;
    const { nodes, gaps, minAltitudeM } = prof;
    if (minAltitudeM !== undefined && z <= minAltitudeM) return 0;
    if (z < nodes[0]!.altitudeM || z > nodes.at(-1)!.altitudeM) return 0;
    for (let g = 0; g < gaps.length; g++) {
      if (z > gaps[g]![0] && z < gaps[g]![1]) return NaN;
    }
    const sampled = sampleHeight(nodes, z);
    return sampled === null ? NaN : sampled;
  };
  for (let c = 0; c <= subCols; c++) {
    const t = -0.5 + (n * c) / subCols;
    xs[c] = clamp(hourX(hours, t, columnWidth), lBound, rBound);
    for (let r = 0; r <= rows; r++) {
      const z = zAtRow[r]!;
      let wVal: number;
      if (t <= 0) {
        const edge = clamp((t + 0.5) / 0.5, 0, 1);
        wVal = sampleHourW(0, z) * (0.65 + 0.35 * edge);
      } else if (t >= n - 1) {
        const edge = clamp((n - 0.5 - t) / 0.5, 0, 1);
        wVal = sampleHourW(n - 1, z) * (0.65 + 0.35 * edge);
      } else {
        const lo = Math.floor(t);
        const f = t - lo;
        const a = sampleHourW(lo, z);
        const b = sampleHourW(lo + 1, z);
        wVal = !Number.isFinite(a) && !Number.isFinite(b)
          ? NaN
          : !Number.isFinite(a)
            ? (f >= 0.5 ? b : NaN)
            : !Number.isFinite(b)
              ? (f <= 0.5 ? a : NaN)
              : a * (1 - f) + b * f;
      }
      const rowEdge = Math.min(1, r / 1.5, (rows - r) / 1.5);
      gridValues[r * stride + c] = wVal * rowEdge;
    }
  }
  return contourGridIsobands({
    values: gridValues,
    xs,
    rows,
    cols: subCols,
    plotTop,
    plotBottom,
    thresholds,
    classNames,
  });
}

/** Clips an ordered altitude field to `scale` bounds and projects heights into pixel offsets from plot bottom. */
function clipFieldNodesToScale(
  source: readonly FieldNode[],
  scale: WindgramScale,
): { distanceFromBottomPx: number; value: number }[] {
  if (!source.length) return [];
  const { floorM, topM, bottom: plotBottom } = scale;
  const nodes = source.filter(n => n.altitudeM >= floorM && n.altitudeM <= topM);
  if (source[0]!.altitudeM < floorM && source.at(-1)!.altitudeM >= floorM && nodes[0]?.altitudeM !== floorM) {
    nodes.unshift({ altitudeM: floorM, value: sampleHeight(source, floorM) ?? NaN });
  }
  if (nodes.length && nodes.at(-1)!.altitudeM < topM && source.at(-1)!.altitudeM > topM) {
    nodes.push({ altitudeM: topM, value: sampleHeight(source, topM) ?? NaN });
  }
  return nodes.map(n => ({ distanceFromBottomPx: plotBottom - heightToY(scale, n.altitudeM), value: n.value }));
}

/** Projects one hour's interval lapse-rate nodes onto `scale` pixel coordinates. */
export function stabilityPixelNodesForHour(
  sample: HourSampling,
  scale: WindgramScale,
): { distanceFromBottomPx: number; value: number }[] {
  if (!sample.lapseCPer1000Ft.some(n => Number.isFinite(n.value))) return [];
  return clipFieldNodesToScale(stabilityDisplayNodes(sample.lapseCPer1000Ft), scale);
}

/**
 * Builds dark stratified inversion-lid paths (dT/dz > 0), statically stable model
 * ascent paths aloft (w_ω >= 0.6 m/s above thermal ceiling in dry, >= 12 kt flow),
 * and contoured cloud-deck paths at model fractions.
 */
export function buildInversionAndCloudDeckPaths(args: {
  sourceHours?: readonly PublishedForecastHour[];
  cloudAnalyses: readonly HourCloudAnalysis[];
  sampling: readonly HourSampling[];
  hours: readonly { x: number; usableLiftTopM?: number | null }[];
  scale: WindgramScale;
  columnWidth: number;
  leftBound?: number;
  rightBound?: number;
}): {
  inversionFields: { className: string; path: string }[];
  waveFields: { className: string; path: string }[];
  subsidenceFields: { className: string; path: string }[];
  cloudDeckFields: { className: string; path: string }[];
} {
  const { sourceHours, sampling, hours, scale, columnWidth, leftBound, rightBound } = args;
  if (!hours.length) return { inversionFields: [], waveFields: [], subsidenceFields: [], cloudDeckFields: [] };
  const { floorM, top: plotTop, bottom: plotBottom } = scale;

  const stabilityPixelNodes = sampling.map(s => stabilityPixelNodesForHour(s, scale));

  const inversionMap = stabilityPixelNodes.some(n => n.length)
    ? buildStabilityFieldPaths({
        nodesByHour: stabilityPixelNodes,
        hours,
        columnWidth,
        plotTop,
        plotBottom,
        leftBound,
        rightBound,
        thresholds: [0, 0.5],
        classNames: ['wg-inversion-weak', 'wg-inversion-strong'],
      })
    : {};

  // Resolved statically stable model vertical velocity w_ω aloft (preserving missing-height gaps)
  const wProfilesByHour: (VelocityProfile | null)[] = [];
  const subProfilesByHour: (VelocityProfile | null)[] = [];
  for (let i = 0; i < hours.length; i++) {
    const vh = hours[i]!, src = sourceHours?.[i];
    if (!src?.levels.length || !src.levels.some(l => l.omegaPaS !== null && Number.isFinite(l.omegaPaS))) {
      wProfilesByHour.push(null);
      subProfilesByHour.push(null);
      continue;
    }
    const precip = finiteScalar(src.surface.precipitationMmHr);
    if (precip !== null && precip >= 0.08) {
      wProfilesByHour.push(null);
      subProfilesByHour.push(null);
      continue;
    }
    const lapseNodes = sampling[i]?.lapseCPer1000Ft ?? [];
    const thermalCeilingM = effectiveHourUsableLiftTopM(src, vh.usableLiftTopM) ?? effectiveHourGroundM(src) ?? floorM;
    const convectiveBlTopM = Math.max(thermalCeilingM, finiteScalar(src.thermalTopM) ?? -Infinity);
    const gaps = profileHeightGaps(src.levels);
    const levels = src.levels
      .filter((l): l is typeof l & { heightM: number } => l.heightM !== null && Number.isFinite(l.heightM))
      .sort((a, b) => a.heightM - b.heightM);
    const waveNodes = withHeightGaps(
      levels.map(l => ({ altitudeM: l.heightM, value: waveVelocityMps(l, thermalCeilingM, lapseNodes) })),
      gaps,
      altitudeM => ({ altitudeM, value: NaN }),
    );
    const subMinAltitudeM = convectiveBlTopM + 20;
    const rawSubNodes = levels.map(l => ({ altitudeM: l.heightM, value: subsidenceVelocityMps(l, convectiveBlTopM, lapseNodes) }));
    if (rawSubNodes.some(n => n.altitudeM > subMinAltitudeM) && !rawSubNodes.some(n => Math.abs(n.altitudeM - subMinAltitudeM) < 1e-3)) {
      rawSubNodes.push({ altitudeM: subMinAltitudeM, value: 0 });
      rawSubNodes.sort((a, b) => a.altitudeM - b.altitudeM);
    }
    const subNodes = withHeightGaps(
      rawSubNodes,
      gaps,
      altitudeM => ({ altitudeM, value: NaN }),
    );
    wProfilesByHour.push(waveNodes.length ? { nodes: waveNodes, gaps } : null);
    subProfilesByHour.push(subNodes.length ? { nodes: subNodes, gaps, minAltitudeM: subMinAltitudeM } : null);
  }

  const waveMap = contourVerticalVelocityGrid({
    profiles: wProfilesByHour,
    hours,
    scale,
    columnWidth,
    leftBound,
    rightBound,
    thresholds: [WAVE_ASCENT_MIN_MPS, WAVE_ASCENT_STRONG_MPS],
    classNames: ['wg-wave-lift', 'wg-wave-strong'],
  });
  const subsidenceMap = contourVerticalVelocityGrid({
    profiles: subProfilesByHour,
    hours,
    scale,
    columnWidth,
    leftBound,
    rightBound,
    thresholds: [SUBSIDENCE_MIN_MPS, SUBSIDENCE_STRONG_MPS],
    classNames: ['wg-subsidence-light', 'wg-subsidence-medium'],
  });

  const dots: string[] = [];
  const decks = args.cloudAnalyses.map(({ layers, moisture }, i) => {
    for (const m of moisture) {
      const l = Math.max(leftBound ?? -Infinity, hourX(hours, i - 0.5, columnWidth));
      const r = Math.min(rightBound ?? Infinity, hourX(hours, i + 0.5, columnWidth));
      const top = Math.max(plotTop, heightToY(scale, m.topM));
      const bottom = Math.min(plotBottom, heightToY(scale, m.baseM));
      if (bottom > top && r > l) dots.push(`M${l.toFixed(1)} ${top.toFixed(1)}H${r.toFixed(1)}V${bottom.toFixed(1)}H${l.toFixed(1)}Z`);
    }
    const nodes: FieldNode[] = [];
    for (const layer of layers) {
      if (layer.kind !== 'stratiform') continue;
      const value = layer.coverageCode === 'OVC' ? 3 : layer.coverageCode === 'BKN' ? 2 : 1;
      // Adjacent model bands meet without a clear-sky dip. Keep the interpolation nodes ascending.
      const previous = nodes.at(-1);
      let base = layer.baseM;
      if (previous && previous.altitudeM >= base - 1) {
        nodes.pop();
        if (nodes.at(-1)!.altitudeM === base) base += Math.min(1, layer.depthM / 2);
      } else nodes.push({ altitudeM: base - 1, value: 0 });
      nodes.push({ altitudeM: base, value }, { altitudeM: layer.topM, value }, { altitudeM: layer.topM + 1, value: 0 });
    }
    return clipFieldNodesToScale(nodes, scale);
  });
  const cloudDeckMap = decks.some(n => n.length)
    ? buildStabilityFieldPaths({
        nodesByHour: decks,
        hours,
        columnWidth,
        plotTop,
        plotBottom,
        leftBound,
        rightBound,
        thresholds: [0.5, 1.5, 2.5],
        classNames: ['wg-cloud-deck-sct', 'wg-cloud-deck-bkn', 'wg-cloud-deck-ovc'],
      })
    : {};
  if (dots.length) cloudDeckMap['wg-cloud-moist'] = dots.join('');

  return {
    inversionFields: Object.entries(inversionMap).map(([className, path]) => ({ className, path })),
    waveFields: Object.entries(waveMap).map(([className, path]) => ({ className, path })),
    subsidenceFields: Object.entries(subsidenceMap).map(([className, path]) => ({ className, path })),
    cloudDeckFields: Object.entries(cloudDeckMap).map(([className, path]) => ({ className, path })),
  };
}
