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
import { yToHeight, type WindgramScale } from './windgram-vertical.ts';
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

  const rows = Math.max(4, Math.ceil(plotHeight / 3.5));
  const zAtRow = new Float64Array(rows + 1);
  for (let r = 0; r <= rows; r++) zAtRow[r] = yToHeight(scale, plotTop + (r / rows) * plotHeight);
  const dzPerRow = Math.max(1, Math.abs(zAtRow[0]! - (zAtRow[1] ?? 0)));
  const thresholds = CLIMB_BANDS.map(b => b.minMps);
  const classNames = CLIMB_BANDS.map(b => b.className);
  const pathsByClass = new Map<string, string[]>();

  for (const [startIdx, endIdx] of runs) {
    const rampLeft = startIdx > 0;
    const rampRight = endIdx < n - 1;
    const tMin = startIdx - (rampLeft ? 0.46 : 0.5);
    const tMax = endIdx + (rampRight ? 0.46 : 0.5);
    const subCols = Math.max(6, Math.ceil((tMax - tMin) * 7));
    const stride = subCols + 1;
    const xs = new Float64Array(stride);
    const gridValues = new Float32Array((rows + 1) * stride);

    for (let c = 0; c <= subCols; c++) {
      const t = tMin + ((tMax - tMin) * c) / subCols;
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

      const invDepth = 1 / Math.max(1, convectiveDepthM);
      for (let r = 0; r <= rows; r++) {
        const z = zAtRow[r]!;
        let v: number;
        if (z > usableTopM) {
          v = -0.04 * ((z - usableTopM) / dzPerRow);
        } else if (z < floorM) {
          v = -0.04 * ((floorM - z) / dzPerRow);
        } else {
          const zeta = clamp((z - solverGroundM) * invDepth, 0, 1);
          const netClimb = Math.max(0, wStar * lenschowNormalizedUpdraft(zeta) - SINK_RATE_MPS);
          const edgeRamp = 0.04 * Math.min(1, (usableTopM - z) / dzPerRow, (z - floorM) / dzPerRow);
          v = Math.max(edgeRamp, netClimb);
        }
        gridValues[r * stride + c] = v;
      }
    }

    const bandPaths = contourGridIsobands({
      values: gridValues,
      xs,
      rows,
      cols: subCols,
      plotTop,
      plotBottom,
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
