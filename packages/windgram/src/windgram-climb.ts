// Lenschow & Stephens (1980) net thermal climb-rate dome inside usable lift (ground -> TOL / native fallback).

import {
  LENSCHOW_F_MAX,
  LENSCHOW_PEAK_ZETA,
  lenschowNormalizedUpdraft,
  SINK_RATE_MPS,
  usableLiftDepthM,
} from '@av/soaring';
import { CLIMB_BANDS } from '@av/contracts/units';
import type { PublishedForecastHour } from './internal-meteo.ts';
import { clamp, convertQuantity, finiteScalar, type UnitSystem } from './windgram-format.ts';
import { contourGridIsobands } from './windgram-isobands.ts';
import { heightToY, type WindgramScale } from './windgram-vertical.ts';
import { hourX } from './windgram-time-axis.ts';

/** Resolves effective surface terrain elevation from persistent fine DEM or model ground. */
export function effectiveHourGroundM(
  hour: Pick<PublishedForecastHour, 'fineTerrainM' | 'modelTerrainM'>,
): number | null {
  return hour.fineTerrainM ?? hour.modelTerrainM ?? null;
}

export function climbBandRange(index: number, system: UnitSystem): string {
  const band = CLIMB_BANDS[index]!;
  const fmt = (mps: number) => {
    const val = convertQuantity(mps, 'lift', system)!;
    return system === 'metric' ? String(Number(val.toFixed(2))) : String(Math.round(val / 5) * 5);
  };
  if (!Number.isFinite(band.maxMps)) return `≥ ${fmt(band.minMps)}`;
  if (index === 0) return `< ${fmt(band.maxMps)}`;
  return `${fmt(band.minMps)}–${fmt(band.maxMps)}`;
}

interface ConvectiveColumnEnvelope {
  readonly groundM: number;
  readonly floorM: number;
  readonly usableTopM: number;
  readonly convectiveDepthM: number;
  readonly thermalVelocityMps: number;
  readonly peakClimbMps: number;
}

interface ConvectiveEnvelopeOptions {
  readonly modelTerrainM?: number | null;
  readonly isNativeFallback?: boolean;
  /** Uncapped dry map usable lift top (m MSL), so cloud-capped columns keep the dry Lenschow convective depth. */
  readonly dryUsableTopM?: number | null;
}

/** Resolves effective usable lift top (preferring fine map lift, falling back to native lift when map lift is unavailable). */
export function effectiveHourUsableLiftTopM(
  hour: Pick<PublishedForecastHour, 'mapLift' | 'nativeUsableLiftTopM'>,
  viewUsableLiftTopM?: number | null,
): number | null {
  const mapTop = viewUsableLiftTopM !== undefined ? viewUsableLiftTopM : hour.mapLift.mslM;
  if (mapTop !== null) return mapTop;
  const status = hour.mapLift.msl?.status;
  if (status && status !== 'unavailable') return null;
  return hour.nativeUsableLiftTopM ?? null;
}

/** True when an hour's displayed ceiling comes from native-column fallback rather than fine map lift. */
export function isHourNativeLiftFallback(
  hour: Pick<PublishedForecastHour, 'mapLift' | 'nativeUsableLiftTopM'>,
  viewUsableLiftTopM?: number | null,
): boolean {
  const mapTop = viewUsableLiftTopM !== undefined ? viewUsableLiftTopM : hour.mapLift.mslM;
  return mapTop === null && effectiveHourUsableLiftTopM(hour, viewUsableLiftTopM) !== null;
}

/** Resolves the Lenschow convective mixed-layer envelope for one forecast hour. */
export function resolveConvectiveEnvelope(
  groundM: number | null,
  usableTopM: number | null,
  thermalTopM: number | null,
  cloudCapM: number | null,
  thermalVelocityMps: number | null,
  options?: ConvectiveEnvelopeOptions,
): ConvectiveColumnEnvelope | null {
  const modelTerrainM = options?.modelTerrainM ?? null;
  const isNativeFallback = Boolean(options?.isNativeFallback);
  const solverGroundM = isNativeFallback ? (modelTerrainM ?? groundM) : groundM;
  const floorM = solverGroundM === null
    ? null
    : isNativeFallback && groundM !== null
      ? Math.max(solverGroundM, groundM)
      : solverGroundM;
  if (
    solverGroundM === null ||
    floorM === null ||
    usableTopM === null ||
    usableTopM <= solverGroundM ||
    usableTopM <= floorM ||
    thermalVelocityMps === null ||
    thermalVelocityMps <= 0
  ) {
    return null;
  }
  if (thermalVelocityMps * LENSCHOW_F_MAX - SINK_RATE_MPS <= 0) return null;
  const usableDepthM = usableTopM - solverGroundM;
  const dryUsableTopM = options?.dryUsableTopM ?? null;
  const dryCapped = !isNativeFallback && dryUsableTopM !== null && dryUsableTopM > usableTopM + 0.5;
  const cloudCapped = dryCapped || (cloudCapM !== null && usableTopM >= cloudCapM - 2);
  let convectiveDepthM: number;
  if (!cloudCapped) {
    const unitCrit = usableLiftDepthM(1, thermalVelocityMps);
    convectiveDepthM = unitCrit !== null && unitCrit > 0 ? usableDepthM / unitCrit : usableDepthM;
  } else if (dryCapped) {
    const dryDepthM = dryUsableTopM - solverGroundM;
    const unitCrit = usableLiftDepthM(1, thermalVelocityMps);
    const dryConvectiveDepthM = unitCrit !== null && unitCrit > 0 ? dryDepthM / unitCrit : dryDepthM;
    convectiveDepthM = Math.max(usableDepthM, dryConvectiveDepthM);
  } else {
    const nativeRefGroundM = modelTerrainM ?? solverGroundM;
    const nativeDepthM = thermalTopM !== null && thermalTopM > nativeRefGroundM ? thermalTopM - nativeRefGroundM : 0;
    convectiveDepthM = Math.max(usableDepthM, nativeDepthM);
  }
  if (!(convectiveDepthM > 0)) return null;
  const zetaMin = clamp((floorM - solverGroundM) / convectiveDepthM, 0, 1);
  const zetaMax = clamp((usableTopM - solverGroundM) / convectiveDepthM, zetaMin, 1);
  const peakZeta = clamp(LENSCHOW_PEAK_ZETA, zetaMin, zetaMax);
  const peakClimbMps = thermalVelocityMps * lenschowNormalizedUpdraft(peakZeta) - SINK_RATE_MPS;
  if (peakClimbMps <= 0) return null;
  return { groundM: solverGroundM, floorM, usableTopM, convectiveDepthM, thermalVelocityMps, peakClimbMps };
}

/** Evaluates net paraglider climb rate (m/s) at `zM` MSL from the Lenschow updraft profile. */
export function estimateThermalClimbAtHeight(
  zM: number,
  groundM: number | null,
  usableTopM: number | null,
  thermalTopM: number | null,
  cloudCapM: number | null,
  thermalVelocityMps: number | null,
  options?: ConvectiveEnvelopeOptions,
): { estimatedClimbMps: number | null; peakClimbMps: number | null } {
  const env = resolveConvectiveEnvelope(groundM, usableTopM, thermalTopM, cloudCapM, thermalVelocityMps, options);
  if (!env) return { estimatedClimbMps: null, peakClimbMps: null };
  if (zM < env.floorM || zM > env.usableTopM + 0.5) {
    return { estimatedClimbMps: 0, peakClimbMps: env.peakClimbMps };
  }
  const zeta = clamp((zM - env.groundM) / env.convectiveDepthM, 0, 1);
  const netClimb = Math.max(0, env.thermalVelocityMps * lenschowNormalizedUpdraft(zeta) - SINK_RATE_MPS);
  return { estimatedClimbMps: netClimb, peakClimbMps: env.peakClimbMps };
}

/**
 * Generates smooth marching-square isoband SVG paths for the Lenschow net-climb dome,
 * using fine `usableLiftTopM` when available and continuing with `nativeUsableLiftTopM`
 * on forecast days beyond `mapFrameCount`.
 */
export function buildClimbDomeFieldPaths(args: {
  sourceHours: readonly PublishedForecastHour[];
  viewHours: readonly { x: number; usableLiftTopM: number | null }[];
  scale: WindgramScale;
  columnWidth: number;
  leftBound: number;
  rightBound: number;
}): { className: string; path: string }[] {
  const { sourceHours, viewHours, scale, columnWidth, leftBound, rightBound } = args;
  const n = viewHours.length;
  if (n === 0) return [];

  const envelopes = viewHours.map((vh, i) => {
    const src = sourceHours[i];
    if (!src) return null;
    const groundM = effectiveHourGroundM(src);
    const effectiveTopM = effectiveHourUsableLiftTopM(src, vh.usableLiftTopM);
    return resolveConvectiveEnvelope(
      groundM,
      effectiveTopM,
      src.thermalTopM ?? null,
      src.effectiveCloudLimitM ?? null,
      finiteScalar(src.thermalVelocityMps),
      {
        modelTerrainM: src.modelTerrainM,
        isNativeFallback: isHourNativeLiftFallback(src, vh.usableLiftTopM),
        dryUsableTopM: src.mapLift.mslM,
      },
    );
  });

  return climbDomePaths(envelopes, t => hourX(viewHours, t, columnWidth), scale, leftBound, rightBound);
}

const CLIMB_CELL_PX = 3.5;
const MAX_CLIMB_SUB_COLS = 360;

/**
 * Isoband paths of the net-climb dome across columns of convective envelopes (null: no lift), each column at
 * `xAt(index)`; fractional and out-of-range indices interpolate and extend. Shared by the Windgram and the route section.
 */
export function climbDomePaths(
  envelopes: readonly (ConvectiveColumnEnvelope | null)[],
  xAt: (t: number) => number,
  scale: WindgramScale,
  leftBound: number,
  rightBound: number,
): { className: string; path: string }[] {
  const n = envelopes.length;
  if (n === 0) return [];
  const runs: [number, number][] = [];
  let runStart = -1;
  for (let i = 0; i < n; i++) {
    if (envelopes[i]) {
      if (runStart < 0) runStart = i;
    } else if (runStart >= 0) {
      runs.push([runStart, i - 1]);
      runStart = -1;
    }
  }
  if (runStart >= 0) runs.push([runStart, n - 1]);
  if (!runs.length) return [];

  const plotTop = scale.top;
  const plotBottom = scale.bottom;
  const plotHeight = plotBottom - plotTop;
  if (plotHeight <= 0) return [];

  const thresholds = CLIMB_BANDS.map(b => b.minMps);
  const classNames = CLIMB_BANDS.map(b => b.className);
  const pathsByClass = new Map<string, string[]>();

  for (const [startIdx, endIdx] of runs) {
    const rampLeft = startIdx > 0;
    const rampRight = endIdx < n - 1;
    const tMin = startIdx - (rampLeft ? 0.46 : 0.5);
    const tMax = endIdx + (rampRight ? 0.46 : 0.5);

    // Sample on a knot-aligned grid clipped to [leftBound, rightBound] so every visible frame index lands on
    // an exact column (matching TOL vertices), daylight-cropped edges evaluate at their exact boundary crossing t,
    // and horizontal cell width scales with rendered pixel width rather than forecast cadence.
    const knots: number[] = [tMin];
    for (let i = startIdx; i <= endIdx; i++) knots.push(i);
    knots.push(tMax);

    let runWidthPx = 0;
    const clippedSegments: { t0: number; t1: number; w: number }[] = [];
    for (let k = 0; k < knots.length - 1; k++) {
      const t0 = knots[k]!;
      const t1 = knots[k + 1]!;
      const x0 = xAt(t0);
      const x1 = xAt(t1);
      if (x0 === x1 || Math.max(x0, x1) <= leftBound || Math.min(x0, x1) >= rightBound) continue;
      let ct0 = t0;
      let cx0 = x0;
      let ct1 = t1;
      let cx1 = x1;
      if (cx0 < leftBound) {
        ct0 = t0 + ((leftBound - x0) / (x1 - x0)) * (t1 - t0);
        cx0 = leftBound;
      } else if (cx0 > rightBound) {
        ct0 = t0 + ((rightBound - x0) / (x1 - x0)) * (t1 - t0);
        cx0 = rightBound;
      }
      if (cx1 < leftBound) {
        ct1 = t0 + ((leftBound - x0) / (x1 - x0)) * (t1 - t0);
        cx1 = leftBound;
      } else if (cx1 > rightBound) {
        ct1 = t0 + ((rightBound - x0) / (x1 - x0)) * (t1 - t0);
        cx1 = rightBound;
      }
      const w = Math.abs(cx1 - cx0);
      if (w <= 0) continue;
      clippedSegments.push({ t0: ct0, t1: ct1, w });
      runWidthPx += w;
    }
    if (!clippedSegments.length || runWidthPx <= 0) continue;

    const cellPx = Math.max(CLIMB_CELL_PX, runWidthPx / MAX_CLIMB_SUB_COLS);
    const ts: number[] = [clippedSegments[0]!.t0];
    for (const { t0, t1, w } of clippedSegments) {
      const isRamp = (rampLeft && t1 <= startIdx) || (rampRight && t0 >= endIdx);
      const steps = Math.max(isRamp ? 6 : 1, Math.ceil(w / cellPx));
      for (let s = 1; s <= steps; s++) ts.push(t0 + ((t1 - t0) * s) / steps);
    }

    const subCols = ts.length - 1;
    const stride = subCols + 1;
    const xs = new Float64Array(stride);
    const yTops = new Float64Array(stride);
    const yBottoms = new Float64Array(stride);
    const zTops = new Float64Array(stride);
    const zBottoms = new Float64Array(stride);
    const solverGrounds = new Float64Array(stride);
    const invDepths = new Float64Array(stride);
    const wStars = new Float64Array(stride);
    const colState = new Int8Array(stride);

    let maxDomePx = 0;
    for (let c = 0; c <= subCols; c++) {
      const t = ts[c]!;
      xs[c] = clamp(xAt(t), leftBound, rightBound);

      let solverGroundM: number;
      let floorM: number;
      let usableTopM: number;
      let convectiveDepthM: number;
      let wStar: number;

      if (t < startIdx || t > endIdx) {
        const left = t < startIdx;
        const env = envelopes[left ? startIdx : endIdx]!;
        if (left ? rampLeft : rampRight) {
          const frac = clamp(left ? (t - tMin) / Math.max(1e-6, startIdx - tMin) : (tMax - t) / Math.max(1e-6, tMax - endIdx), 0, 1);
          const eased = Math.sqrt(frac);
          solverGroundM = env.groundM;
          floorM = env.floorM;
          usableTopM = env.floorM + (env.usableTopM - env.floorM) * eased;
          convectiveDepthM = Math.max(1, env.convectiveDepthM * (env.floorM === env.groundM ? eased : 0.6 + 0.4 * eased));
          wStar = env.thermalVelocityMps * (0.75 + 0.25 * frac);
        } else {
          ({ groundM: solverGroundM, floorM, usableTopM, convectiveDepthM, thermalVelocityMps: wStar } = env);
        }
      } else {
        const lo = Math.floor(t);
        const hi = Math.min(endIdx, Math.ceil(t));
        const f = t - lo;
        const a = envelopes[lo]!;
        const b = envelopes[hi]!;
        solverGroundM = a.groundM + (b.groundM - a.groundM) * f;
        floorM = a.floorM + (b.floorM - a.floorM) * f;
        usableTopM = a.usableTopM + (b.usableTopM - a.usableTopM) * f;
        convectiveDepthM = a.convectiveDepthM + (b.convectiveDepthM - a.convectiveDepthM) * f;
        wStar = a.thermalVelocityMps + (b.thermalVelocityMps - a.thermalVelocityMps) * f;
      }

      solverGrounds[c] = solverGroundM;
      invDepths[c] = 1 / Math.max(1, convectiveDepthM);
      wStars[c] = wStar;

      if (usableTopM <= floorM) {
        const yTip = heightToY(scale, floorM);
        yTops[c] = yTip;
        yBottoms[c] = yTip;
        colState[c] = floorM >= scale.floorM && floorM <= scale.topM ? 0 : -1;
      } else {
        const zTop = Math.min(scale.topM, usableTopM);
        const zBot = Math.max(scale.floorM, floorM);
        if (zTop <= zBot) {
          const yClamped = heightToY(scale, clamp(usableTopM, scale.floorM, scale.topM));
          yTops[c] = yClamped;
          yBottoms[c] = yClamped;
          colState[c] = -1;
        } else {
          const yTop = heightToY(scale, zTop);
          const yBot = heightToY(scale, zBot);
          yTops[c] = yTop;
          yBottoms[c] = yBot;
          zTops[c] = zTop;
          zBottoms[c] = zBot;
          colState[c] = 1;
          const domePx = yBot - yTop;
          if (domePx > maxDomePx) maxDomePx = domePx;
        }
      }
    }

    if (maxDomePx <= 0) continue;
    const rows = Math.max(8, Math.ceil(maxDomePx / CLIMB_CELL_PX));
    const gridValues = new Float32Array((rows + 1) * stride);

    for (let c = 0; c <= subCols; c++) {
      const state = colState[c]!;
      if (state <= 0) {
        for (let r = 0; r <= rows; r++) gridValues[r * stride + c] = state;
        continue;
      }
      const zTop = zTops[c]!;
      const zSpan = zTop - zBottoms[c]!;
      const solverGroundM = solverGrounds[c]!;
      const invDepth = invDepths[c]!;
      const wStar = wStars[c]!;
      for (let r = 0; r <= rows; r++) {
        const z = zTop - (r / rows) * zSpan;
        const zeta = clamp((z - solverGroundM) * invDepth, 0, 1);
        gridValues[r * stride + c] = Math.max(0, wStar * lenschowNormalizedUpdraft(zeta) - SINK_RATE_MPS);
      }
    }

    const bandPaths = contourGridIsobands({
      values: gridValues,
      xs,
      rows,
      cols: subCols,
      plotTop,
      plotBottom,
      yTops,
      yBottoms,
      thresholds,
      classNames,
    });
    for (const [cls, path] of Object.entries(bandPaths)) {
      const list = pathsByClass.get(cls);
      if (list) list.push(path);
      else pathsByClass.set(cls, [path]);
    }
  }

  return classNames.flatMap(className => {
    const parts = pathsByClass.get(className);
    return parts?.length ? [{ className, path: parts.join('') }] : [];
  });
}
