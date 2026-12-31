import { SURFACE_WIND_AGL_M, UPPER_WIND_AGL_M } from '@av/soaring/parameters';
import { KPH_PER_MPS, CLIMB_BANDS, climbBandForNet, KNOTS_PER_MPS, peakNetClimbMps, WIND_SPEED_KNOT_THRESHOLDS } from '@av/contracts/units';
import { STABLE_NONE, STABLE_SLIGHT, STABLE_SLIGHT_K, STABLE_STRONG, STABLE_STRONG_K, STABLE_UNKNOWN, SURFACE_STABILITY } from '@av/contracts/wind-data';
import { LENSCHOW_F_MAX, lenschowNormalizedUpdraft, SINK_RATE_MPS, usableLiftDepthM } from '@av/soaring';
import { potentialTemperatureK, THERMODYNAMIC_CONSTANTS } from '@av/thermodynamics';
import type { SnowglobeGlideState } from '../../app/snowglobe-state';
import { GLIDE_DEFAULT_SETTINGS, DEFAULT_GLIDE_MODE, type GlideMode } from '../glide/glide-settings';
import { glidePath, moveLoss, sinkMs, solveGlide, type Settings as GlideSettings } from '../glide/glide-model';
import type { WindField } from '../glide/glide-wind';
import {
  FACE_SLOPE, LEE_CARRY, LEE_MIN_MPS, RIX_K, SINK_MPS as RIDGE_SINK_MPS,
  STABLE_MAX_MPS, TOO_STRONG_GUST_MPS, TOO_STRONG_MPS, WAKE_DROP_M, WAKE_MAX_M
} from '../ridge/ridge-rules';
import { FIT_CROSS, FIT_OFF, FIT_ON, FIT_PLAIN, launchFit, STRONG_MPS } from '../sites/launch-fit';
import { BASIN_LIFT_MASK, LOCAL_LIFT_MASK_MIN, MIN_CLIMB_MPS } from './snowglobe-thresholds';
import { bilerpGrid, WIND_GRID_SIDE, type SnowglobeFrameData, type SpatialWindGrid, type VerticalWindLevel } from './snowglobe-data';
import {
  FIELD_TEX_SIDE, latLonToLocal, localToLatLon, SNOWGLOBE_EXAG, SNOWGLOBE_RADIUS_M,
  type SnowglobeAirspaceRing, type SnowglobeAirspaceVolume, type SnowglobeLaunchPoi, type SnowglobeTerrain
} from './snowglobe-tiles';

export const GLIDE_TEX_SIDE = 129;
const GLIDE_STEP_M = (2 * SNOWGLOBE_RADIUS_M) / (GLIDE_TEX_SIDE - 1);
const GLIDE_WIND_LEVELS: readonly number[] = [10, 80, 200, 400, 750, 1200, 1800, 2500, 3300, 4200, 5200];
const WIND_50M_T = Math.log(50 / 10) / Math.log(100 / 10);
const KELVIN_OFFSET = THERMODYNAMIC_CONSTANTS.kelvinOffset;
const THERMAL_SIDES = 18;
const THERMAL_SLICES = 24;
// Point markers clear the local ground. Background columns need a stronger
// lift signal than the selected point to appear in the 3D view (#1560).
const POINT_LIFT_AGL_M = 25, POINT_LCL_AGL_M = 40;
const BACKGROUND_LIFT_MASK_MIN = 0.48, BACKGROUND_LIFT_AGL_M = 140, BACKGROUND_CLIMB_MPS = 0.05;

export type WindSpeedTier = 'green' | 'white' | 'amber' | 'red';

export interface SnowglobeLayersState {
  readonly lift: boolean; readonly clouds: boolean; readonly wind: boolean; readonly ridge: boolean;
  readonly glide?: boolean; readonly glideRatio?: number; readonly glideSettings?: GlideSettings;
  readonly glideMode?: GlideMode; readonly glideStartMsl?: number | null;
  readonly airspace?: boolean; readonly reducedMotion?: boolean; readonly imperial: boolean;
}

export interface SnowglobeRouteTurnpoint { readonly lat: number; readonly lon: number; readonly label: string }

export interface SnowglobePointFocus {
  readonly eastM: number; readonly northM: number; readonly siteName?: string;
  readonly liftMslM?: number | null; readonly dryLiftMslM?: number | null; readonly lclMslM?: number | null;
  readonly climbMps?: number | null; readonly rawWStarMps?: number | null; readonly noLift?: boolean;
  readonly weatherHazard?: boolean; readonly weatherCaution?: boolean;
  readonly windSectors?: number; readonly windEstimated?: boolean;
  readonly surfaceWindFromDeg?: number | null; readonly surfaceWindMps?: number | null;
  readonly aloftWind?: { readonly mps: number; readonly fromDeg: number } | null;
  readonly launchGustKmh?: number | null; readonly pointLevels?: readonly VerticalWindLevel[];
  readonly animate?: boolean;
}

export interface ClimbRungSpec {
  readonly key: string; readonly wx: number; readonly wy: number; readonly wz: number;
  readonly altitudeM: number; readonly u: number; readonly v: number; readonly speedMps: number; readonly tier: WindSpeedTier;
}

export interface ValleyLzSpec {
  readonly wx: number; readonly wy: number; readonly wz: number;
  readonly u: number; readonly v: number; readonly speedMps: number; readonly tier: WindSpeedTier; readonly strong: boolean;
}

export interface AirspaceLabelSpec {
  readonly label: string; readonly kind: 'ctl' | 'nogo' | 'danger' | 'radio';
  readonly clips: boolean; readonly wx: number; readonly wy: number; readonly wz: number;
}

export interface TurnpointSpec {
  readonly idx: number; readonly label: string; readonly active: boolean;
  readonly wx: number; readonly wy: number; readonly wz: number;
}

export interface BasinGlideSolution {
  readonly key: string; readonly reach: ReturnType<typeof solveGlide>;
  readonly solveGround: Float32Array; readonly signed129: Float32Array;
  readonly originE: number; readonly originN: number; readonly minArrival: number; readonly startMsl: number;
}

interface SnowglobeSceneGeometry {
  readonly lineVerts: Float32Array; readonly triVerts: Float32Array; readonly thermalVerts: Float32Array;
  readonly activePointLiftMsl: number | null; readonly activePointLclMsl: number | null;
  readonly heroTolWorld: [number, number, number] | null; readonly glideArrivalWorld: [number, number, number] | null;
  readonly climbRungSpecs: readonly ClimbRungSpec[]; readonly valleyLzSpec: ValleyLzSpec | null;
  readonly airspaceLabelSpecs: readonly AirspaceLabelSpec[]; readonly turnpointSpecs: readonly TurnpointSpec[];
}

const mslToWorldY = (terrain: SnowglobeTerrain, mslM: number): number => (mslM - terrain.centerElevM) * SNOWGLOBE_EXAG;
const basinUv = (eastM: number, northM: number): [number, number] => [
  Math.max(0, Math.min(1, eastM / (2 * SNOWGLOBE_RADIUS_M) + 0.5)),
  Math.max(0, Math.min(1, northM / (2 * SNOWGLOBE_RADIUS_M) + 0.5))
];

export const hasValidWind = (frame: SnowglobeFrameData | null): boolean =>
  Boolean(frame && (frame.levels.length > 0 || frame.spatialWind?.windValid));

const hasValidGlideWind = (frame: SnowglobeFrameData | null): boolean =>
  Boolean(frame && frame.spatialReady && frame.spatialWind?.windValid && frame.levels.length >= 2);

function sampleProfileLevelWind(levels: readonly VerticalWindLevel[], mslM: number): [number, number] | null {
  if (!levels.length) return null;
  const first = levels[0]!, last = levels[levels.length - 1]!;
  if (mslM < first.heightM - 120 || mslM > last.heightM + 150) return null;
  if (mslM <= first.heightM) return [first.u, first.v];
  if (mslM >= last.heightM) return [last.u, last.v];
  for (let i = 0; i + 1 < levels.length; i++) {
    const a = levels[i]!, b = levels[i + 1]!;
    if (mslM >= a.heightM && mslM <= b.heightM) {
      const t = (mslM - a.heightM) / Math.max(1, b.heightM - a.heightM);
      return [a.u + (b.u - a.u) * t, a.v + (b.v - a.v) * t];
    }
  }
  return null;
}

/** Spatially and vertically interpolated 3D wind vector `[u, v, w]` in `m/s` at `(eastM, northM, mslM)`. */
export function sampleWind3D(
  frame: SnowglobeFrameData | null,
  eastM: number,
  northM: number,
  mslM: number,
  groundM: number,
  out: [number, number, number] = [0, 0, 0]
): [number, number, number] {
  if (!frame) { out[0] = 0; out[1] = 0; out[2] = 0; return out; }
  const levels = frame.levels;
  let profU = 0, profV = 0, profW = 0;
  if (levels.length > 0) {
    if (mslM <= levels[0]!.heightM) { profU = levels[0]!.u; profV = levels[0]!.v; profW = levels[0]!.w; }
    else if (mslM >= levels[levels.length - 1]!.heightM) {
      const last = levels[levels.length - 1]!;
      profU = last.u; profV = last.v; profW = last.w;
    } else {
      for (let i = 0; i + 1 < levels.length; i++) {
        const a = levels[i]!, b = levels[i + 1]!;
        if (mslM >= a.heightM && mslM <= b.heightM) {
          const t = (mslM - a.heightM) / Math.max(1, b.heightM - a.heightM);
          profU = a.u + (b.u - a.u) * t; profV = a.v + (b.v - a.v) * t; profW = a.w + (b.w - a.w) * t;
          break;
        }
      }
    }
  }

  const sp: SpatialWindGrid | null = frame.spatialWind;
  if (!sp?.windValid) {
    if (levels.length > 0) { out[0] = profU; out[1] = profV; out[2] = profW; }
    else { out[0] = 0; out[1] = 0; out[2] = 0; }
    return out;
  }

  const u01 = Math.max(0, Math.min(1, eastM / (2 * SNOWGLOBE_RADIUS_M) + 0.5));
  const v01 = Math.max(0, Math.min(1, northM / (2 * SNOWGLOBE_RADIUS_M) + 0.5));
  const aglM = Math.max(0, mslM - groundM);
  if (aglM < 180) {
    const sU = bilerpGrid(sp.u10, WIND_GRID_SIDE, u01, v01), sV = bilerpGrid(sp.v10, WIND_GRID_SIDE, u01, v01);
    const blU = bilerpGrid(sp.uBl, WIND_GRID_SIDE, u01, v01), blV = bilerpGrid(sp.vBl, WIND_GRID_SIDE, u01, v01);
    if (!Number.isFinite(sU + sV + blU + blV)) {
      if (levels.length > 0) { out[0] = profU; out[1] = profV; out[2] = profW; }
      else { out[0] = 0; out[1] = 0; out[2] = 0; }
      return out;
    }
    const w = aglM / 180, mixU = sU * (1 - w) + blU * w, mixV = sV * (1 - w) + blV * w;
    if (levels.length) { out[0] = mixU * 0.75 + profU * 0.25; out[1] = mixV * 0.75 + profV * 0.25; out[2] = profW * 0.5; }
    else { out[0] = mixU; out[1] = mixV; out[2] = 0; }
    return out;
  }

  const blTop = Math.max(groundM + 800, frame.centerLiftMslM ?? groundM + 1200);
  if (mslM < blTop && levels.length) {
    const blU = bilerpGrid(sp.uBl, WIND_GRID_SIDE, u01, v01), blV = bilerpGrid(sp.vBl, WIND_GRID_SIDE, u01, v01);
    const cU = bilerpGrid(sp.uBl, WIND_GRID_SIDE, 0.5, 0.5), cV = bilerpGrid(sp.vBl, WIND_GRID_SIDE, 0.5, 0.5);
    if (Number.isFinite(blU + blV + cU + cV)) {
      out[0] = profU + (blU - cU) * 0.85; out[1] = profV + (blV - cV) * 0.85; out[2] = profW;
      return out;
    }
  }
  if (!levels.length) {
    const blU = bilerpGrid(sp.uBl, WIND_GRID_SIDE, u01, v01), blV = bilerpGrid(sp.vBl, WIND_GRID_SIDE, u01, v01);
    if (Number.isFinite(blU + blV)) { out[0] = blU; out[1] = blV; out[2] = 0; }
    else { out[0] = 0; out[1] = 0; out[2] = 0; }
    return out;
  }
  out[0] = profU; out[1] = profV; out[2] = profW;
  return out;
}

function sampleWind3DForGlide(frame: SnowglobeFrameData | null, eastM: number, northM: number, mslM: number, groundM: number): [number, number] {
  if (!frame || !frame.spatialWind?.windValid || frame.levels.length < 2) return [NaN, NaN];
  if (mslM > frame.levels[frame.levels.length - 1]!.heightM + 150) return [NaN, NaN];
  for (const [lo, hi] of frame.profileGaps) if (mslM > lo && mslM < hi) return [NaN, NaN];
  const [u, v] = sampleWind3D(frame, eastM, northM, mslM, groundM);
  return [u, v];
}

const FLOW_RED = [0.98, 0.52, 0.44] as const;
const FLOW_AMBER = [0.98, 0.84, 0.46] as const;
const FLOW_HIGH = [0.70, 0.89, 1.0] as const;
const FLOW_LOW = [0.94, 0.97, 1.0] as const;

export function atmosphericFlowRgb(speedMps: number, highTier: boolean): readonly [number, number, number] {
  const kt = speedMps * KNOTS_PER_MPS;
  if (kt >= WIND_SPEED_KNOT_THRESHOLDS.yellowMaxKt) return FLOW_RED;
  if (kt >= WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt) return FLOW_AMBER;
  return highTier ? FLOW_HIGH : FLOW_LOW;
}

function windTierId(speedMps: number): WindSpeedTier {
  const kt = speedMps * KNOTS_PER_MPS;
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.greenMaxKt) return 'green';
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt) return 'white';
  return kt < WIND_SPEED_KNOT_THRESHOLDS.yellowMaxKt ? 'amber' : 'red';
}

function windTierRgb(speedMps: number): [number, number, number] {
  const kt = speedMps * KNOTS_PER_MPS;
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.greenMaxKt) return [0.34, 0.91, 0.56];
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt) return [0.96, 0.98, 1.0];
  return kt < WIND_SPEED_KNOT_THRESHOLDS.yellowMaxKt ? [0.99, 0.76, 0.18] : [0.98, 0.36, 0.32];
}

function plainLaunchWindRgb(speedMps: number): [number, number, number] {
  const kt = speedMps * KNOTS_PER_MPS;
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt) return [0.94, 0.97, 1.0];
  return kt < WIND_SPEED_KNOT_THRESHOLDS.yellowMaxKt ? [0.99, 0.76, 0.18] : [0.98, 0.36, 0.32];
}

const hexToRgb01 = (hex: string): [number, number, number] => [
  parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255
];

// Colour the last few metres over the ground red, then amber up to the green ramp.
const GLIDE_RED_M = 5, GLIDE_GREEN_M = 80, GLIDE_GREEN_RAMP_M = 550;

function glideClearanceRgb(aglM: number): [number, number, number] {
  if (aglM <= GLIDE_RED_M) return [0.95, 0.30, 0.32];
  if (aglM < GLIDE_GREEN_M) {
    const t = (aglM - GLIDE_RED_M) / (GLIDE_GREEN_M - GLIDE_RED_M);
    return [0.97 - t * 0.05, 0.56 + t * 0.24, 0.16 + t * 0.06];
  }
  const hi = Math.min(1, (aglM - GLIDE_GREEN_M) / GLIDE_GREEN_RAMP_M);
  return [0.22 - hi * 0.06, 0.86 + hi * 0.08, 0.62 + hi * 0.28];
}

const DEFAULT_MARGINAL_RGB = hexToRgb01(CLIMB_BANDS[0].color);
const windgramClimbRgb = (netClimbMps: number | null): [number, number, number] => {
  const band = climbBandForNet(netClimbMps !== null && netClimbMps > 0 ? netClimbMps : 0.05);
  return band ? hexToRgb01(band.color) : DEFAULT_MARGINAL_RGB;
};

function lenschowNetClimbAt(zMsl: number, groundM: number, usableTopM: number, dryTopM: number, wStarMps: number, maxNetCapMps: number | null): number {
  const usableDepthM = usableTopM - groundM;
  if (usableDepthM <= 10 || wStarMps <= 0 || wStarMps * LENSCHOW_F_MAX <= SINK_RATE_MPS) return 0;
  const dryDepthM = Math.max(usableDepthM, dryTopM - groundM);
  const unitCrit = usableLiftDepthM(1, wStarMps);
  const convDepthM = unitCrit !== null && unitCrit > 0 ? Math.max(usableDepthM, dryDepthM / unitCrit) : dryDepthM;
  const zeta = Math.max(0, Math.min(1, (zMsl - groundM) / Math.max(1, convDepthM)));
  const rawNet = Math.max(0, wStarMps * lenschowNormalizedUpdraft(zeta) - SINK_RATE_MPS);
  return maxNetCapMps !== null && maxNetCapMps >= 0 ? Math.min(rawNet, maxNetCapMps) : rawNet;
}

function pointInPartRings(eM: number, nM: number, rings: ReadonlyArray<SnowglobeAirspaceRing>): boolean {
  let inside = false;
  for (const ring of rings) {
    const pts = ring.points;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const a = pts[i]!, b = pts[j]!;
      if ((a[1] > nM) !== (b[1] > nM) && eM < ((b[0] - a[0]) * (nM - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
  }
  return inside;
}

const pointInAirspace = (vol: SnowglobeAirspaceVolume, eM: number, nM: number): boolean =>
  vol.parts.some(part => pointInPartRings(eM, nM, part));

/** Per-`Part` even-odd interior intervals unioned across `vol.parts` along one scanline in $O(E)$ edge crossings. */
function scanAirspaceIntervals(vol: SnowglobeAirspaceVolume, fixedCoord: number, maxSpan: number, horizontal: boolean): ReadonlyArray<readonly [number, number]> {
  const raw: Array<[number, number]> = [], fixedAxis = horizontal ? 1 : 0, varAxis = horizontal ? 0 : 1;
  for (const part of vol.parts) {
    const hits: number[] = [];
    for (const ring of part) {
      const pts = ring.points;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const a = pts[i]!, b = pts[j]!, af = a[fixedAxis]!, bf = b[fixedAxis]!;
        if ((af > fixedCoord) !== (bf > fixedCoord)) hits.push(a[varAxis]! + ((b[varAxis]! - a[varAxis]!) * (fixedCoord - af)) / (bf - af));
      }
    }
    if (hits.length < 2) continue;
    hits.sort((a, b) => a - b);
    for (let k = 0; k + 1 < hits.length; k += 2) {
      const lo = Math.max(-maxSpan, hits[k]!), hi = Math.min(maxSpan, hits[k + 1]!);
      if (hi > lo + 40) raw.push([lo, hi]);
    }
  }
  if (!raw.length) return [];
  raw.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [raw[0]!];
  for (let i = 1; i < raw.length; i++) {
    const cur = raw[i]!, last = merged[merged.length - 1]!;
    if (cur[0] <= last[1] + 2) { if (cur[1] > last[1]) last[1] = cur[1]; }
    else merged.push(cur);
  }
  return merged;
}

const airspaceFloorAt = (vol: SnowglobeAirspaceVolume, groundM: number): number =>
  vol.surfaceFloor ? groundM : vol.floorAglM !== null ? groundM + vol.floorAglM : vol.floorM;

const airspaceCeilingAt = (vol: SnowglobeAirspaceVolume, groundM: number, floorM: number): number =>
  Math.max(floorM + 80, vol.ceilingAglM !== null ? groundM + vol.ceilingAglM : vol.ceilingM);

/** Computes the 30 km terrain-avoiding 3D glide footprint (`129 x 129`) via `solveGlide`. */
export function solveBasinGlide(
  terrain: SnowglobeTerrain, frame: SnowglobeFrameData | null, layers: SnowglobeLayersState,
  launchE: number, launchN: number, prevKey: string
): { readonly status: 'unchanged' } | { readonly status: 'missing-wind' } | { readonly status: 'ready'; readonly solution: BasinGlideSolution } {
  const mode = layers.glideMode ?? DEFAULT_GLIDE_MODE;
  if (mode !== 'Still air' && !hasValidGlideWind(frame)) return { status: 'missing-wind' };
  const baseCfg = layers.glideSettings ?? GLIDE_DEFAULT_SETTINGS;
  const ratio = Math.max(3, Math.min(18, layers.glideRatio ?? baseCfg.ratio));
  const speedKmh = Math.max(18, Math.min(120, baseCfg.speedKmh));
  const extraSinkMs = baseCfg.extraSinkMs ?? 0, minArrival = Math.max(0, baseCfg.minArrival ?? 0);
  const S = GLIDE_TEX_SIDE, half = S >> 1, launchGnd = terrain.elevAt(launchE, launchN);
  const extraM = layers.glideStartMsl != null && Number.isFinite(layers.glideStartMsl)
    ? Math.max(0, layers.glideStartMsl - launchGnd)
    : Math.max(0, baseCfg.extraM);
  const startMsl = launchGnd + extraM;

  const key = [
    terrain.center.lat.toFixed(5), terrain.center.lon.toFixed(5),
    mode === 'Still air' ? 'still' : `${frame?.frameId ?? 'none'}:${frame?.spatialReady ? 1 : 0}:${frame?.levels.length ?? 0}`,
    Math.round(launchE), Math.round(launchN), ratio.toFixed(2), speedKmh.toFixed(1), extraSinkMs.toFixed(2), minArrival.toFixed(0), Math.round(startMsl)
  ].join(':');
  if (key === prevKey) return { status: 'unchanged' };

  const maxDiscR2 = (SNOWGLOBE_RADIUS_M * 0.985) ** 2, ground = new Float32Array(S * S);
  for (let row = 0; row < S; row++) {
    const cellN = launchN + (half - row) * GLIDE_STEP_M;
    for (let col = 0; col < S; col++) {
      const cellE = launchE + (col - half) * GLIDE_STEP_M;
      ground[row * S + col] = cellE * cellE + cellN * cellN <= maxDiscR2 ? terrain.elevAt(cellE, cellN) : NaN;
    }
  }
  ground[half * S + half] = launchGnd;

  let field: WindField | undefined;
  if (mode !== 'Still air') {
    const wSize = 5, wMid = 2, wStep = 7_500, nLev = GLIDE_WIND_LEVELS.length;
    const east = new Float32Array(nLev * wSize * wSize), north = new Float32Array(nLev * wSize * wSize);
    let maxWindMs = 0.5;
    for (let li = 0; li < nLev; li++) {
      const agl = GLIDE_WIND_LEVELS[li]!;
      for (let r = 0; r < wSize; r++) {
        const wN = launchN + (wMid - r) * wStep;
        for (let c = 0; c < wSize; c++) {
          const wE = launchE + (c - wMid) * wStep, gM = terrain.elevAt(wE, wN);
          const [u, v] = sampleWind3DForGlide(frame, wE, wN, gM + agl, gM);
          const off = (li * wSize + r) * wSize + c;
          east[off] = u; north[off] = v;
          const spd = Math.hypot(u, v);
          if (Number.isFinite(spd) && spd > maxWindMs) maxWindMs = spd;
        }
      }
    }
    field = { size: wSize, stepM: wStep, levels: GLIDE_WIND_LEVELS, east, north, maxWindMs };
  }

  const reach = solveGlide({ ground, size: S, stepM: GLIDE_STEP_M, extraM, ratio, speedKmh, extraSinkMs, minArrival, eastMs: 0, northMs: 0, ...(field ? { field } : {}) });
  if (reach.missingWind) return { status: 'missing-wind' };

  const centeredSigned = new Float32Array(S * S).fill(-160);
  for (let i = 0; i < S * S; i++) {
    const arr = reach.arrival[i]!;
    if (Number.isFinite(arr) && arr >= minArrival) centeredSigned[i] = arr - minArrival;
  }
  for (let y = 1; y < S - 1; y++) for (let x = 1; x < S - 1; x++) {
    const i = y * S + x;
    if (centeredSigned[i]! >= 0) continue;
    let maxAdj = -1;
    for (const off of [-1, 1, -S, S]) { const v = centeredSigned[i + off]!; if (v >= 0 && v > maxAdj) maxAdj = v; }
    if (maxAdj >= 0) centeredSigned[i] = -Math.max(36, maxAdj * 1.35);
  }

  const signed129 = new Float32Array(S * S).fill(-160);
  for (let r = 0; r < S; r++) {
    const northM = ((r / (S - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M, gy = (launchN - northM) / GLIDE_STEP_M + half;
    for (let c = 0; c < S; c++) {
      const eastM = ((c / (S - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M, gx = (eastM - launchE) / GLIDE_STEP_M + half;
      if (gx < 0 || gx > S - 1 || gy < 0 || gy > S - 1) continue;
      const x0 = Math.floor(gx), y0 = Math.floor(gy), x1 = Math.min(S - 1, x0 + 1), y1 = Math.min(S - 1, y0 + 1);
      const tx = gx - x0, ty = gy - y0;
      const top = centeredSigned[y0 * S + x0]! * (1 - tx) + centeredSigned[y0 * S + x1]! * tx;
      const bot = centeredSigned[y1 * S + x0]! * (1 - tx) + centeredSigned[y1 * S + x1]! * tx;
      signed129[r * S + c] = top * (1 - ty) + bot * ty;
    }
  }
  return { status: 'ready', solution: { key, reach, solveGround: ground, signed129, originE: launchE, originN: launchN, minArrival, startMsl } };
}

/** Reconstructs the terrain-avoiding 3D glide flight path via `glidePath` to `(toEastM, toNorthM)` when reachable. */
export function solveGlideTarget(
  terrain: SnowglobeTerrain, frame: SnowglobeFrameData | null, layers: SnowglobeLayersState,
  solution: BasinGlideSolution | null, toEastM: number, toNorthM: number
) {
  if (!solution) return null;
  const { reach, solveGround, signed129, originE, originN, minArrival, startMsl } = solution;
  if (Math.hypot(toEastM - originE, toNorthM - originN) < 200) return null;

  const S = GLIDE_TEX_SIDE, half = S >> 1;
  const gx = (toEastM - originE) / GLIDE_STEP_M + half, gy = (originN - toNorthM) / GLIDE_STEP_M + half;
  if (gx < 1 || gx > S - 2 || gy < 1 || gy > S - 2) return null;

  const u01 = toEastM / (2 * SNOWGLOBE_RADIUS_M) + 0.5, v01 = toNorthM / (2 * SNOWGLOBE_RADIUS_M) + 0.5;
  if (u01 < 0 || u01 > 1 || v01 < 0 || v01 > 1 || bilerpGrid(signed129, S, u01, v01) < 0) return null;

  const rx = Math.round(gx), ry = Math.round(gy), x0 = Math.floor(gx), y0 = Math.floor(gy);
  let targetIdx = -1, bestD = Infinity;
  for (const cIdx of [ry * S + rx, y0 * S + x0, y0 * S + Math.min(S - 1, x0 + 1), Math.min(S - 1, y0 + 1) * S + x0, Math.min(S - 1, y0 + 1) * S + Math.min(S - 1, x0 + 1)]) {
    const arr = reach.arrival[cIdx]!;
    if (!Number.isFinite(arr) || arr < minArrival) continue;
    const d = Math.hypot((cIdx % S) - gx, Math.floor(cIdx / S) - gy);
    if (d < bestD) { bestD = d; targetIdx = cIdx; }
  }
  if (targetIdx < 0) return null;

  const pairs = glidePath(reach, targetIdx);
  if (pairs.length < 4) return null;

  const rawPts: Array<{ eastM: number; northM: number; altM: number; gndM: number }> = [];
  for (let i = 0; i + 1 < pairs.length; i += 2) {
    const cell = pairs[i]!, agl = pairs[i + 1]!, gM = solveGround[cell]!;
    rawPts.push({ eastM: originE + ((cell % S) - half) * GLIDE_STEP_M, northM: originN + (half - Math.floor(cell / S)) * GLIDE_STEP_M, altM: gM + agl, gndM: gM });
  }
  const endGround = terrain.elevAt(toEastM, toNorthM), targetArr = reach.arrival[targetIdx]!;
  const lastNode = rawPts[rawPts.length - 1]!, prevNode = rawPts.length >= 2 ? rawPts[rawPts.length - 2]! : null;
  const distFromPrev = prevNode ? Math.hypot(toEastM - prevNode.eastM, toNorthM - prevNode.northM) : Infinity;
  const usePrevAnchor = prevNode !== null && distFromPrev <= GLIDE_STEP_M * 1.45 && distFromPrev > 1e-3;
  const anchor = usePrevAnchor ? prevNode! : lastNode;
  const dE = toEastM - anchor.eastM, dN = toNorthM - anchor.northM, tailDist = Math.hypot(dE, dN);
  const baseCfg = layers.glideSettings ?? GLIDE_DEFAULT_SETTINGS;
  const cfg: GlideSettings = { ...baseCfg, ratio: Math.max(3, Math.min(18, layers.glideRatio ?? baseCfg.ratio)) };
  const sink = sinkMs(cfg), speedMs = Math.max(5, cfg.speedKmh / KPH_PER_MPS);
  let tailDrop = 0;
  if (tailDist > 1e-3) {
    if ((layers.glideMode ?? DEFAULT_GLIDE_MODE) === 'Still air') {
      tailDrop = (tailDist * sink) / speedMs;
    } else {
      const midE = (anchor.eastM + toEastM) * 0.5, midN = (anchor.northM + toNorthM) * 0.5, midG = (anchor.gndM + endGround) * 0.5;
      const [wU, wV] = sampleWind3DForGlide(frame, midE, midN, Math.max(midG + SURFACE_WIND_AGL_M, anchor.altM), midG);
      if (!Number.isFinite(wU) || !Number.isFinite(wV)) return null;
      tailDrop = moveLoss({ east: dE / tailDist, north: dN / tailDist, distanceM: tailDist }, speedMs, sink, { eastMs: wU, northMs: wV });
    }
  }
  if (!Number.isFinite(tailDrop)) return null;
  const endAlt = Math.min(anchor.altM, anchor.altM - tailDrop), arrivalM = endAlt - endGround;
  if (!Number.isFinite(arrivalM) || arrivalM < minArrival || targetArr < minArrival) return null;
  if (usePrevAnchor) rawPts[rawPts.length - 1] = { eastM: toEastM, northM: toNorthM, altM: endAlt, gndM: endGround };
  else if (tailDist > 18) rawPts.push({ eastM: toEastM, northM: toNorthM, altM: endAlt, gndM: endGround });
  else rawPts[rawPts.length - 1] = { eastM: toEastM, northM: toNorthM, altM: endGround + Math.max(minArrival, arrivalM), gndM: endGround };

  const path: Array<{ lon: number; lat: number; altitude: number; ground: number; distance: number }> = [];
  let distAcc = 0;
  for (let i = 0; i < rawPts.length; i++) {
    const cur = rawPts[i]!;
    if (i > 0) {
      const prev = rawPts[i - 1]!, segD = Math.hypot(cur.eastM - prev.eastM, cur.northM - prev.northM);
      if (segD > 260) {
        const midE = (prev.eastM + cur.eastM) * 0.5, midN = (prev.northM + cur.northM) * 0.5;
        const midG = terrain.elevAt(midE, midN), midAlt = (prev.altM + cur.altM) * 0.5;
        if (midAlt < midG) return null;
        const midGeo = localToLatLon(terrain.center, terrain.metresPerLon, midE, midN);
        path.push({ lon: midGeo.lon, lat: midGeo.lat, altitude: midAlt, ground: midG, distance: distAcc + segD * 0.5 });
      }
      distAcc += segD;
    }
    const geo = localToLatLon(terrain.center, terrain.metresPerLon, cur.eastM, cur.northM);
    path.push({ lon: geo.lon, lat: geo.lat, altitude: cur.altM, ground: cur.gndM, distance: distAcc });
  }
  return { arrivalM: Math.max(0, arrivalM), distanceM: distAcc, startM: startMsl, path };
}

/** Pure CPU builder for 3D thermals, wind profile sail, ridge arrows, glide ribbon, launch sector fan, airspace, and XC route. */
export function buildSnowglobeSceneGeometry(params: {
  readonly terrain: SnowglobeTerrain;
  readonly frame: SnowglobeFrameData | null;
  readonly layers: SnowglobeLayersState;
  readonly sunElDeg: number;
  readonly isMobile: boolean;
  readonly point: SnowglobePointFocus;
  readonly ridge: { readonly side: number; readonly rgba: Uint8Array | null };
  readonly glide: SnowglobeGlideState | null;
  readonly launchPois: readonly SnowglobeLaunchPoi[];
  readonly airspaceVolumes: readonly SnowglobeAirspaceVolume[];
  readonly routeTurnpoints: readonly SnowglobeRouteTurnpoint[];
  readonly activeRouteIdx: number;
}): SnowglobeSceneGeometry {
  const { terrain: t, frame: f, layers, sunElDeg, isMobile, point: pt, ridge, glide, launchPois, airspaceVolumes, routeTurnpoints, activeRouteIdx } = params;
  const toY = (mslM: number) => mslToWorldY(t, mslM), windReady = hasValidWind(f);
  const verts: number[] = [], tris: number[] = [], thermalVerts: number[] = [];

  const pushLine = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, r: number, g: number, b: number, a: number) => {
    verts.push(x0, y0, z0, r, g, b, a, x1, y1, z1, r, g, b, a);
  };
  const pushTri = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, r: number, g: number, b: number, a: number) => {
    tris.push(x0, y0, z0, r, g, b, a, x1, y1, z1, r, g, b, a, x2, y2, z2, r, g, b, a);
  };
  const pushRingAt = (cx: number, yWorld: number, cz: number, radiusM: number, r: number, g: number, b: number, a: number, dashed = false) => {
    const segs = 44;
    for (let i = 0; i < segs; i++) {
      if (dashed && (i & 1) === 1) continue;
      const a0 = (i / segs) * Math.PI * 2, a1 = ((i + 1) / segs) * Math.PI * 2;
      pushLine(cx + Math.cos(a0) * radiusM, yWorld, cz - Math.sin(a0) * radiusM, cx + Math.cos(a1) * radiusM, yWorld, cz - Math.sin(a1) * radiusM, r, g, b, a);
    }
  };

  const px = pt.eastM, pz = -pt.northM, pGroundM = t.elevAt(pt.eastM, pt.northM), pGroundY = toY(pGroundM);
  const ptLevels = pt.pointLevels ?? [];

  const buildDriftedThermalColumn = (
    srcEastM: number, srcNorthM: number, groundM: number, topLiftM: number, dryTopM: number,
    wStar: number, cappedPeakNet: number | null, baseAlpha: number, radiusScale: number, withTickCollars: boolean
  ) => {
    const peakNet = Math.max(0.12, cappedPeakNet ?? peakNetClimbMps(wStar) ?? 0.25);
    const pulseSpeed = 1.6 + Math.min(3.8, peakNet * 0.95);
    const cxArr = new Float32Array(THERMAL_SLICES + 1), cyArr = new Float32Array(THERMAL_SLICES + 1), czArr = new Float32Array(THERMAL_SLICES + 1);
    const radArr = new Float32Array(THERMAL_SLICES + 1), colArr = new Float32Array((THERMAL_SLICES + 1) * 3);
    const dz = (topLiftM - groundM) / THERMAL_SLICES;
    let rawDriftE = 0, rawDriftN = 0;

    for (let k = 0; k <= THERMAL_SLICES; k++) {
      const frac = k / THERMAL_SLICES, alt = groundM + frac * (topLiftM - groundM);
      const net = lenschowNetClimbAt(alt, groundM, topLiftM, dryTopM, wStar, cappedPeakNet);
      const [cr, cg, cb] = windgramClimbRgb(net);
      const rawDist = Math.hypot(rawDriftE, rawDriftN);
      const scale = rawDist > 1e-3 ? (rawDist > 2_400 ? 2_400 + (rawDist - 2_400) * 0.28 : rawDist) / rawDist : 1;
      const curE = srcEastM + rawDriftE * scale, curN = srcNorthM + rawDriftN * scale;

      cxArr[k] = curE; cyArr[k] = Math.max(toY(groundM) + 2, toY(alt)); czArr[k] = -curN;
      colArr[k * 3] = cr; colArr[k * 3 + 1] = cg; colArr[k * 3 + 2] = cb;
      radArr[k] = (62 + Math.sin(frac * Math.PI) * (46 + Math.min(70, net * 19)) + (frac ** 3.2) * 68) * radiusScale;

      if (k < THERMAL_SLICES) {
        const [u, v] = sampleWind3D(f, curE, curN, alt, groundM);
        const wEff = Math.max(1.15, net + SINK_RATE_MPS * 0.92);
        rawDriftE += u * (dz / wEff) * 0.46; rawDriftN += v * (dz / wEff) * 0.46;
      }
    }

    const pushTV = (x: number, y: number, z: number, nx: number, ny: number, nz: number, r: number, g: number, b: number, hFrac: number) => {
      thermalVerts.push(x, y, z, nx, ny, nz, r, g, b, hFrac, baseAlpha, pulseSpeed);
    };

    for (let sl = 0; sl < THERMAL_SLICES; sl++) {
      const f0 = sl / THERMAL_SLICES, f1 = (sl + 1) / THERMAL_SLICES;
      const x0 = cxArr[sl]!, y0 = cyArr[sl]!, z0 = czArr[sl]!, rad0 = radArr[sl]!;
      const x1 = cxArr[sl + 1]!, y1 = cyArr[sl + 1]!, z1 = czArr[sl + 1]!, rad1 = radArr[sl + 1]!;
      const r0 = colArr[sl * 3]!, g0 = colArr[sl * 3 + 1]!, b0 = colArr[sl * 3 + 2]!;
      const r1 = colArr[(sl + 1) * 3]!, g1 = colArr[(sl + 1) * 3 + 1]!, b1 = colArr[(sl + 1) * 3 + 2]!;
      const slopeX = (x1 - x0) / Math.max(12, y1 - y0), slopeZ = (z1 - z0) / Math.max(12, y1 - y0);

      for (let s = 0; s < THERMAL_SIDES; s++) {
        const a0 = (s / THERMAL_SIDES) * Math.PI * 2, a1 = ((s + 1) / THERMAL_SIDES) * Math.PI * 2;
        const ca0 = Math.cos(a0), sa0 = -Math.sin(a0), ca1 = Math.cos(a1), sa1 = -Math.sin(a1);
        const ny0 = -(ca0 * slopeX + sa0 * slopeZ), nLen0 = Math.hypot(ca0, ny0, sa0) || 1;
        const ny1 = -(ca1 * slopeX + sa1 * slopeZ), nLen1 = Math.hypot(ca1, ny1, sa1) || 1;
        const nx0 = ca0 / nLen0, nny0 = ny0 / nLen0, nz0 = sa0 / nLen0;
        const nx1 = ca1 / nLen1, nny1 = ny1 / nLen1, nz1 = sa1 / nLen1;

        pushTV(x0 + ca0 * rad0, y0, z0 + sa0 * rad0, nx0, nny0, nz0, r0, g0, b0, f0);
        pushTV(x0 + ca1 * rad0, y0, z0 + sa1 * rad0, nx1, nny1, nz1, r0, g0, b0, f0);
        pushTV(x1 + ca0 * rad1, y1, z1 + sa0 * rad1, nx0, nny0, nz0, r1, g1, b1, f1);
        pushTV(x1 + ca0 * rad1, y1, z1 + sa0 * rad1, nx0, nny0, nz0, r1, g1, b1, f1);
        pushTV(x0 + ca1 * rad0, y0, z0 + sa1 * rad0, nx1, nny1, nz1, r0, g0, b0, f0);
        pushTV(x1 + ca1 * rad1, y1, z1 + sa1 * rad1, nx1, nny1, nz1, r1, g1, b1, f1);
      }
    }

    if (withTickCollars) {
      const tickStepM = layers.imperial ? 304.8 : 250;
      for (let alt = Math.ceil((groundM + 60) / tickStepM) * tickStepM; alt < topLiftM - 45; alt += tickStepM) {
        const frac = (alt - groundM) / Math.max(1, topLiftM - groundM);
        const idx = Math.min(THERMAL_SLICES - 1, Math.max(0, Math.floor(frac * THERMAL_SLICES))), sub = frac * THERMAL_SLICES - idx;
        pushRingAt(
          cxArr[idx]! + (cxArr[idx + 1]! - cxArr[idx]!) * sub,
          cyArr[idx]! + (cyArr[idx + 1]! - cyArr[idx]!) * sub,
          czArr[idx]! + (czArr[idx + 1]! - czArr[idx]!) * sub,
          (radArr[idx]! + (radArr[idx + 1]! - radArr[idx]!) * sub) * 0.92,
          0.98, 0.99, 1.0, 0.62
        );
      }
    }
    return { topWx: cxArr[THERMAL_SLICES]!, topWy: cyArr[THERMAL_SLICES]!, topWz: czArr[THERMAL_SLICES]!, peakNet };
  };

  const [u01Pt, v01Pt] = basinUv(pt.eastM, pt.northM);
  const localLift = f && bilerpGrid(f.liftMask64, FIELD_TEX_SIDE, u01Pt, v01Pt) >= LOCAL_LIFT_MASK_MIN ? f : null;
  const spatialLiftPt = localLift ? bilerpGrid(localLift.liftMsl64, FIELD_TEX_SIDE, u01Pt, v01Pt) : null;
  const spatialDryLiftPt = localLift ? bilerpGrid(localLift.dryLiftMsl64, FIELD_TEX_SIDE, u01Pt, v01Pt) : null;
  const spatialWStarPt = localLift ? bilerpGrid(localLift.climb64, FIELD_TEX_SIDE, u01Pt, v01Pt) : 0;
  const spatialCappedClimbPt = localLift ? bilerpGrid(localLift.cappedClimb64, FIELD_TEX_SIDE, u01Pt, v01Pt) : null;

  const liftMsl = pt.noLift ? null : (pt.liftMslM ?? spatialLiftPt);
  const dryLiftMsl = pt.noLift ? null : (pt.dryLiftMslM ?? spatialDryLiftPt ?? liftMsl);
  const hasLiftBar = liftMsl !== null && liftMsl > pGroundM + POINT_LIFT_AGL_M;
  const lclMsl = pt.lclMslM ?? null;
  const activePointLiftMsl = hasLiftBar ? liftMsl : null;
  const activePointLclMsl = lclMsl !== null && lclMsl > pGroundM + POINT_LCL_AGL_M ? lclMsl : null;
  let heroTolWorld: [number, number, number] | null = null;

  const topMsl = Math.max(pGroundM + 1100, liftMsl ?? 0, lclMsl ?? 0);
  pushLine(px, pGroundY + 6, pz, px, toY(topMsl) + 130, pz, 0.86, 0.92, 1.0, 0.42);

  const heroCapClimb = pt.climbMps ?? spatialCappedClimbPt;
  const heroWStar = pt.rawWStarMps != null && pt.rawWStarMps > 0
    ? pt.rawWStarMps
    : heroCapClimb !== null && heroCapClimb > 0 ? (heroCapClimb + SINK_RATE_MPS) / LENSCHOW_F_MAX : spatialWStarPt;

  if (hasLiftBar && layers.lift && (heroCapClimb === null || heroCapClimb > MIN_CLIMB_MPS)) {
    const hero = buildDriftedThermalColumn(pt.eastM, pt.northM, pGroundM, liftMsl!, Math.max(liftMsl!, dryLiftMsl ?? liftMsl!), heroWStar, heroCapClimb, 0.88, 1.18, true);
    heroTolWorld = [hero.topWx, hero.topWy, hero.topWz];
    const [capR, capG, capB] = windgramClimbRgb(hero.peakNet);
    pushRingAt(hero.topWx, hero.topWy, hero.topWz, 390, capR, capG, capB, 0.95);
    pushRingAt(hero.topWx, hero.topWy, hero.topWz, 260, capR, capG, capB, 0.46);

    if (Math.hypot(hero.topWx - px, hero.topWz - pz) > 180) {
      pushLine(px, hero.topWy, pz, hero.topWx, hero.topWy, hero.topWz, capR, capG, capB, 0.72);
      const tolGroundY = toY(t.elevAt(hero.topWx, -hero.topWz)) + 8, dropSteps = 12;
      for (let d = 0; d < dropSteps; d += 2) {
        pushLine(hero.topWx, tolGroundY + (d / dropSteps) * (hero.topWy - tolGroundY), hero.topWz, hero.topWx, tolGroundY + ((d + 1) / dropSteps) * (hero.topWy - tolGroundY), hero.topWz, capR, capG, capB, 0.36);
      }
      pushRingAt(hero.topWx, tolGroundY, hero.topWz, 145, capR, capG, capB, 0.62, true);
    }
  }

  if (f && f.spatialReady && layers.lift) {
    let addedCols = 0;
    for (const [baseR, count, phase] of [[4_200, 4, 0.35], [8_400, 5, 0.78]] as const) {
      for (let k = 0; k < count && addedCols < 8; k++) {
        const baseAng = phase + (k / count) * Math.PI * 2;
        let bestE = Math.cos(baseAng) * baseR, bestN = Math.sin(baseAng) * baseR, bestG = t.elevAt(bestE, bestN);
        for (const dR of [-900, 0, 900]) for (const dA of [-0.10, 0, 0.10]) {
          const candE = Math.cos(baseAng + dA) * (baseR + dR), candN = Math.sin(baseAng + dA) * (baseR + dR), candG = t.elevAt(candE, candN);
          if (candG > bestG) { bestG = candG; bestE = candE; bestN = candN; }
        }
        if (Math.hypot(bestE - pt.eastM, bestN - pt.northM) < 1_800) continue;
        const [u01, v01] = basinUv(bestE, bestN);
        const mask = bilerpGrid(f.liftMask64, FIELD_TEX_SIDE, u01, v01), liftM = bilerpGrid(f.liftMsl64, FIELD_TEX_SIDE, u01, v01);
        const dryLiftM = bilerpGrid(f.dryLiftMsl64, FIELD_TEX_SIDE, u01, v01), wStar = bilerpGrid(f.climb64, FIELD_TEX_SIDE, u01, v01);
        const cappedNet = bilerpGrid(f.cappedClimb64, FIELD_TEX_SIDE, u01, v01);
        if (mask < BACKGROUND_LIFT_MASK_MIN || liftM < bestG + BACKGROUND_LIFT_AGL_M || cappedNet <= BACKGROUND_CLIMB_MPS) continue;
        const col = buildDriftedThermalColumn(bestE, bestN, bestG, liftM, Math.max(liftM, dryLiftM), wStar, cappedNet, 0.36, 1.25, false);
        const [pr, pg, pb] = windgramClimbRgb(col.peakNet);
        pushRingAt(col.topWx, col.topWy, col.topWz, 270, pr, pg, pb, 0.38, true);
        addedCols++;
      }
    }
  }

  const climbRungSpecs: ClimbRungSpec[] = [];
  const rungLevels = ptLevels.length > 0 ? ptLevels : (Math.hypot(pt.eastM, pt.northM) < 350 && f ? f.levels : []);
  if (f && layers.wind && rungLevels.length > 0) {
    const climbTopMsl = hasLiftBar ? liftMsl! : pGroundM + 1200;
    const rungStepM = Math.max(140, Math.min(280, Math.max(240, climbTopMsl - pGroundM) / 6));
    const hodoTips: Array<{ x: number; y: number; z: number; msl: number; r: number; g: number; b: number; u: number; v: number; spd: number }> = [];

    for (let msl = pGroundM + 45; msl <= topMsl + 220; msl += rungStepM) {
      const uv = sampleProfileLevelWind(rungLevels, msl);
      if (!uv) continue;
      const [u, v] = uv, spd = Math.hypot(u, v);
      if (!Number.isFinite(spd) || spd < 0.25) continue;
      const y = toY(msl), lenM = Math.min(2100, 200 + spd * 115), ux = u / spd, uz = -v / spd;
      const tipX = px + ux * lenM, tipZ = pz + uz * lenM, [cr, cg, cb] = windTierRgb(spd);
      const lineA = msl <= climbTopMsl + 40 ? 0.96 : 0.52;
      pushLine(px, y, pz, tipX, y, tipZ, cr, cg, cb, lineA);
      const headLen = Math.min(210, lenM * 0.24), perpX = -uz, perpZ = ux;
      pushTri(tipX, y, tipZ, tipX - ux * headLen + perpX * headLen * 0.46, y, tipZ - uz * headLen + perpZ * headLen * 0.46, tipX - ux * headLen - perpX * headLen * 0.46, y, tipZ - uz * headLen - perpZ * headLen * 0.46, cr, cg, cb, lineA);
      hodoTips.push({ x: tipX, y, z: tipZ, msl, r: cr, g: cg, b: cb, u, v, spd });
    }

    if (hasLiftBar) {
      const uvTol = sampleProfileLevelWind(rungLevels, liftMsl!);
      const uTol = uvTol ? uvTol[0] : NaN, vTol = uvTol ? uvTol[1] : NaN, spdTol = Math.hypot(uTol, vTol);
      if (Number.isFinite(spdTol) && spdTol >= 0.25) {
        const yTol = toY(liftMsl!), lenTol = Math.min(2100, 200 + spdTol * 115), ux = uTol / spdTol, uz = -vTol / spdTol;
        const tipX = px + ux * lenTol, tipZ = pz + uz * lenTol, [cr, cg, cb] = windTierRgb(spdTol);
        pushLine(px, yTol, pz, tipX, yTol, tipZ, cr, cg, cb, 1.0);
        hodoTips.push({ x: tipX, y: yTol, z: tipZ, msl: liftMsl!, r: cr, g: cg, b: cb, u: uTol, v: vTol, spd: spdTol });
        hodoTips.sort((a, b) => a.msl - b.msl);
      }
    }

    for (let i = 0; i + 1 < hodoTips.length; i++) {
      const a = hodoTips[i]!, b = hodoTips[i + 1]!, inClimb = b.msl <= climbTopMsl + 60, sailA = inClimb ? 0.22 : 0.07;
      pushLine(a.x, a.y, a.z, b.x, b.y, b.z, 0.56, 0.86, 1.0, inClimb ? 0.88 : 0.42);
      pushTri(px, a.y, pz, a.x, a.y, a.z, b.x, b.y, b.z, (a.r + b.r) * 0.5, (a.g + b.g) * 0.5, (a.b + b.b) * 0.5, sailA);
      pushTri(px, a.y, pz, b.x, b.y, b.z, px, b.y, pz, (a.r + b.r) * 0.5, (a.g + b.g) * 0.5, (a.b + b.b) * 0.5, sailA);
    }

    const climbOnly = hodoTips.filter(item => item.msl <= climbTopMsl + 30);
    if (climbOnly.length > 0) {
      const picks = climbOnly.length >= 3
        ? [climbOnly[0]!, climbOnly[Math.floor(climbOnly.length * 0.5)]!, climbOnly[climbOnly.length - 1]!]
        : [climbOnly[0]!, climbOnly[climbOnly.length - 1]!];
      const seen = new Set<number>();
      picks.forEach((p, idx) => {
        const rounded = Math.round(p.msl / 80);
        if (seen.has(rounded)) return;
        seen.add(rounded);
        climbRungSpecs.push({ key: `w${idx}`, wx: px + (p.x - px) * 1.06, wy: p.y, wz: pz + (p.z - pz) * 1.06, altitudeM: p.msl, u: p.u, v: p.v, speedMps: p.spd, tier: windTierId(p.spd) });
      });
    }
  }

  if (activePointLclMsl !== null && layers.clouds) {
    const yLcl = toY(activePointLclMsl), discSegs = 32, discR = 720;
    for (let i = 0; i < discSegs; i++) {
      const a0 = (i / discSegs) * Math.PI * 2, a1 = ((i + 1) / discSegs) * Math.PI * 2;
      pushTri(px, yLcl, pz, px + Math.cos(a0) * discR, yLcl, pz - Math.sin(a0) * discR, px + Math.cos(a1) * discR, yLcl, pz - Math.sin(a1) * discR, 0.74, 0.92, 1.0, 0.11);
    }
    pushRingAt(px, yLcl, pz, discR, 0.72, 0.93, 1.0, 0.92, true);
  }

  for (const poi of launchPois) {
    if (Math.hypot(poi.eastM - pt.eastM, poi.northM - pt.northM) < 220) continue;
    const py = toY(poi.elevM), pwx = poi.eastM, pwz = -poi.northM;
    pushRingAt(pwx, py + 7, pwz, 62, 0.98, 0.96, 0.90, 0.58);
    pushLine(pwx, py + 7, pwz, pwx, py + 58, pwz, 0.98, 0.96, 0.90, 0.55);
  }

  const fallbackGustSafe = pt.launchGustKmh != null && pt.launchGustKmh < TOO_STRONG_GUST_MPS * KPH_PER_MPS;
  if (layers.ridge && sunElDeg > 0 && ridge.rgba && ridge.side > 4 && f && f.levels.length > 0) {
    const side = ridge.side, rgba = ridge.rgba, sp = f.spatialWind?.windValid ? f.spatialWind : null;
    const profGroundM = f.profileTerrainM ?? Math.min(t.centerElevM, f.levels[0]!.heightM - SURFACE_WIND_AGL_M);
    const prof10 = sampleProfileLevelWind(f.levels, profGroundM + SURFACE_WIND_AGL_M), prof100 = sampleProfileLevelWind(f.levels, profGroundM + UPPER_WIND_AGL_M);
    const profShearU50 = prof10 && prof100 ? (prof100[0] - prof10[0]) * WIND_50M_T : null;
    const profShearV50 = prof10 && prof100 ? (prof100[1] - prof10[1]) * WIND_50M_T : null;
    const prof50Direct = sampleProfileLevelWind(f.levels, profGroundM + 50);

    let stabLevel: VerticalWindLevel | null = null, bestStabDist = Infinity;
    for (const lv of f.levels) {
      const agl = lv.heightM - profGroundM, dist = Math.abs(agl - SURFACE_STABILITY.targetAglM);
      if (agl >= SURFACE_STABILITY.minAglM && agl <= SURFACE_STABILITY.maxAglM && lv.tempC !== null && lv.pressureHpa !== null && dist < bestStabDist) {
        stabLevel = lv; bestStabDist = dist;
      }
    }
    const sfcP = f.surfacePressureHpa ?? (f.levels[0]?.pressureHpa != null ? f.levels[0].pressureHpa * Math.exp(Math.max(0, f.levels[0].heightM - profGroundM) / 8_200) : NaN);
    const thetaLvl = stabLevel && stabLevel.tempC !== null && stabLevel.pressureHpa !== null ? potentialTemperatureK(stabLevel.tempC + KELVIN_OFFSET, stabLevel.pressureHpa) : NaN;
    const stabDenom = stabLevel ? Math.min(stabLevel.heightM - profGroundM, SURFACE_STABILITY.deepAglM) - 2 : NaN;
    const sfcT = f.profileSfcTempC ?? NaN;
    const thetaSfc = Number.isFinite(sfcT) && Number.isFinite(sfcP) ? potentialTemperatureK(sfcT + KELVIN_OFFSET, sfcP) : NaN;
    const riseK = stabLevel && Number.isFinite(thetaLvl) && Number.isFinite(thetaSfc) && stabDenom > 0 ? ((thetaLvl - thetaSfc) * SURFACE_STABILITY.scaleM) / stabDenom : NaN;
    const stClass = !Number.isFinite(riseK) ? STABLE_UNKNOWN : riseK <= STABLE_SLIGHT_K ? STABLE_NONE : riseK <= STABLE_STRONG_K ? STABLE_SLIGHT : STABLE_STRONG;
    const minStableWindMps = stClass === STABLE_UNKNOWN ? STABLE_MAX_MPS[STABLE_STRONG]! : (STABLE_MAX_MPS[stClass] ?? -1);

    const candidates: Array<{ eastM: number; northM: number; netRidge: number }> = [];
    const maxDemR = SNOWGLOBE_RADIUS_M * 0.96;

    const evalCell = (row: number, col: number): { eastM: number; northM: number; netRidge: number } | null => {
      const idx = (row * side + col) * 4;
      if (rgba[idx + 3] !== 255) return null;
      const u01 = col / (side - 1), v01 = row / (side - 1);
      const eastM = (u01 * 2 - 1) * SNOWGLOBE_RADIUS_M, northM = (v01 * 2 - 1) * SNOWGLOBE_RADIUS_M;
      if (Math.hypot(eastM, northM) > SNOWGLOBE_RADIUS_M * 0.89) return null;

      if (sp && sp.hasGustLayer) {
        const locGust = bilerpGrid(sp.gust10, WIND_GRID_SIDE, u01, v01);
        if (!Number.isFinite(locGust) || locGust >= TOO_STRONG_GUST_MPS) return null;
      } else if (!fallbackGustSafe) return null;

      const gnd = t.elevAt(eastM, northM);
      let uW = NaN, vW = NaN;
      if (sp) {
        const locU10 = bilerpGrid(sp.u10, WIND_GRID_SIDE, u01, v01), locV10 = bilerpGrid(sp.v10, WIND_GRID_SIDE, u01, v01);
        if (profShearU50 !== null && profShearV50 !== null) { uW = locU10 + profShearU50; vW = locV10 + profShearV50; }
        else {
          uW = locU10 + (bilerpGrid(sp.uBl, WIND_GRID_SIDE, u01, v01) - locU10) * WIND_50M_T;
          vW = locV10 + (bilerpGrid(sp.vBl, WIND_GRID_SIDE, u01, v01) - locV10) * WIND_50M_T;
        }
      } else if (prof50Direct) { uW = prof50Direct[0]; vW = prof50Direct[1]; }
      const spd50 = Math.hypot(uW, vW);
      if (!Number.isFinite(spd50) || spd50 <= minStableWindMps || spd50 < 1.2 || spd50 >= TOO_STRONG_MPS) return null;

      const rgE = (rgba[idx]! - 128) / 110, rgN = (rgba[idx + 1]! - 128) / 110, baseLift = uW * rgE + vW * rgN;
      if (baseLift <= FACE_SLOPE * spd50) return null;

      if (spd50 >= LEE_MIN_MPS) {
        const upX = -uW / spd50, upY = -vW / spd50;
        let minBetweenG = gnd;
        for (let dM = 200; dM <= WAKE_MAX_M; dM += 200) {
          const ue = eastM + upX * dM, un = northM + upY * dM;
          if (Math.hypot(ue, un) > maxDemR) { if (dM < 2_400) return null; break; }
          const ug = t.elevAt(ue, un);
          if (ug < minBetweenG) minBetweenG = ug;
          if (ug - minBetweenG >= WAKE_DROP_M && (ug - gnd) > dM / LEE_CARRY) return null;
        }
      }

      const netRidge = Math.exp(-RIX_K * (rgba[idx + 2]! / 255)) * baseLift - RIDGE_SINK_MPS;
      return netRidge > 0.08 ? { eastM, northM, netRidge } : null;
    };

    for (let r0 = 1; r0 < side - 1; r0 += 3) for (let c0 = 1; c0 < side - 1; c0 += 3) {
      let best: { eastM: number; northM: number; netRidge: number } | null = null;
      for (let dr = 0; dr < 3 && r0 + dr < side - 1; dr++) for (let dc = 0; dc < 3 && c0 + dc < side - 1; dc++) {
        const hit = evalCell(r0 + dr, c0 + dc);
        if (hit && (!best || hit.netRidge > best.netRidge)) best = hit;
      }
      if (best) candidates.push(best);
    }
    candidates.sort((a, b) => b.netRidge - a.netRidge);

    const maxArrows = isMobile ? 75 : 115;
    for (let i = 0; i < Math.min(maxArrows, candidates.length); i++) {
      const c = candidates[i]!, eps = 130;
      const gx = t.elevAt(c.eastM + eps, c.northM) - t.elevAt(c.eastM - eps, c.northM);
      const gy = t.elevAt(c.eastM, c.northM + eps) - t.elevAt(c.eastM, c.northM - eps);
      const gLen = Math.hypot(gx, gy), upE = gLen > 1 ? gx / gLen : 0, upN = gLen > 1 ? gy / gLen : 1;

      const riseWorld = (90 + Math.min(520, c.netRidge * 240)) * SNOWGLOBE_EXAG;
      const halfW = 14 + Math.min(28, c.netRidge * 12), runM = Math.min(240, 110 + c.netRidge * 48);
      const [cr, cg, cb] = windgramClimbRgb(c.netRidge);

      const e0 = c.eastM - upE * runM, n0 = c.northM - upN * runM;
      const e1 = c.eastM - upE * runM * 0.35, n1 = c.northM - upN * runM * 0.35;
      const e2 = c.eastM + upE * 28, n2 = c.northM + upN * 28;
      const y0 = toY(t.elevAt(e0, n0)) + 16, y1 = toY(t.elevAt(e1, n1)) + 26 + riseWorld * 0.24;
      const tipY = toY(t.elevAt(c.eastM, c.northM)) + 28 + riseWorld, neckY = tipY - Math.min(135, riseWorld * 0.34);
      const pts: ReadonlyArray<readonly [number, number, number, number]> = [[e0, y0, -n0, 0.20], [e1, y1, -n1, 0.56], [e2, neckY, -n2, 0.88]];

      for (const [vx, vz, vaneAlpha] of [[-upN, -upE, 0.86], [upE, -upN, 0.58]] as const) {
        for (let s = 0; s + 1 < pts.length; s++) {
          const pA = pts[s]!, pB = pts[s + 1]!, wA = halfW * (0.72 + s * 0.28), wB = halfW * (0.72 + (s + 1) * 0.28);
          const aSeg = ((pA[3] + pB[3]) * 0.5) * vaneAlpha;
          pushTri(pA[0] - vx * wA, pA[1], pA[2] - vz * wA, pA[0] + vx * wA, pA[1], pA[2] + vz * wA, pB[0] - vx * wB, pB[1], pB[2] - vz * wB, cr, cg, cb, aSeg);
          pushTri(pB[0] - vx * wB, pB[1], pB[2] - vz * wB, pA[0] + vx * wA, pA[1], pA[2] + vz * wA, pB[0] + vx * wB, pB[1], pB[2] + vz * wB, cr, cg, cb, aSeg);
        }
        const headW = halfW * 2.35;
        pushTri(e2, tipY, -n2, e2 - vx * headW, neckY, -n2 - vz * headW, e2 + vx * headW, neckY, -n2 + vz * headW, Math.min(1, cr * 1.12 + 0.08), Math.min(1, cg * 1.12 + 0.08), Math.min(1, cb * 1.12 + 0.08), 0.92 * vaneAlpha);
      }
      pushLine(e0, y0, -n0, e1, y1, -n1, 1, 1, 1, 0.42);
      pushLine(e1, y1, -n1, e2, tipY, -n2, 1, 1, 1, 0.82);
    }
  }

  let glideArrivalWorld: [number, number, number] | null = null;
  if (glide) {
    const [fromEastM, fromNorthM] = latLonToLocal(t.center, t.metresPerLon, glide.from);
    const fromGndM = t.elevAt(fromEastM, fromNorthM), startMsl = glide.startM ?? fromGndM + 15;
    const fromWx = fromEastM, fromWz = -fromNorthM, fromGroundY = toY(fromGndM), startY = toY(startMsl);
    pushRingAt(fromWx, fromGroundY + 10, fromWz, 165, 0.98, 0.56, 0.14, 0.95);
    if (startY > fromGroundY + 12) {
      pushLine(fromWx, fromGroundY + 8, fromWz, fromWx, startY, fromWz, 0.98, 0.72, 0.24, 0.92);
      pushRingAt(fromWx, startY, fromWz, 115, 0.98, 0.78, 0.28, 0.92);
    }

    if (glide.path.length >= 2) {
      const nodes = glide.path.map(node => {
        const [ptEastM, ptNorthM] = latLonToLocal(t.center, t.metresPerLon, node);
        return { wx: ptEastM, wz: -ptNorthM, wy: toY(node.altitude), wyGnd: toY(t.elevAt(ptEastM, ptNorthM)) + 4, aglM: node.altitude - node.ground, distM: node.distance };
      });
      const halfW = 72;
      let nextRibDist = 500;
      for (let i = 0; i + 1 < nodes.length; i++) {
        const p0 = nodes[i]!, p1 = nodes[i + 1]!, dx = p1.wx - p0.wx, dz = p1.wz - p0.wz, segLen = Math.hypot(dx, dz);
        if (segLen < 0.5) continue;
        const nx = (-dz / segLen) * halfW, nz = (dx / segLen) * halfW, [cr, cg, cb] = glideClearanceRgb(Math.min(p0.aglM, p1.aglM));

        pushTri(p0.wx - nx, p0.wy, p0.wz - nz, p0.wx + nx, p0.wy, p0.wz + nz, p1.wx - nx, p1.wy, p1.wz - nz, cr, cg, cb, 0.74);
        pushTri(p1.wx - nx, p1.wy, p1.wz - nz, p0.wx + nx, p0.wy, p0.wz + nz, p1.wx + nx, p1.wy, p1.wz + nz, cr, cg, cb, 0.74);
        pushLine(p0.wx, p0.wy + 3, p0.wz, p1.wx, p1.wy + 3, p1.wz, 0.98, 0.99, 1.0, 0.95);
        pushLine(p0.wx - nx, p0.wy, p0.wz - nz, p1.wx - nx, p1.wy, p1.wz - nz, cr, cg, cb, 0.94);
        pushLine(p0.wx + nx, p0.wy, p0.wz + nz, p1.wx + nx, p1.wy, p1.wz + nz, cr, cg, cb, 0.94);

        const yBot0 = Math.min(p0.wy, p0.wyGnd), yBot1 = Math.min(p1.wy, p1.wyGnd);
        pushTri(p0.wx, p0.wy, p0.wz, p0.wx, yBot0, p0.wz, p1.wx, p1.wy, p1.wz, cr, cg, cb, 0.20);
        pushTri(p1.wx, p1.wy, p1.wz, p0.wx, yBot0, p0.wz, p1.wx, yBot1, p1.wz, cr, cg, cb, 0.20);
        pushLine(p0.wx, p0.wyGnd, p0.wz, p1.wx, p1.wyGnd, p1.wz, cr, cg, cb, 0.44);

        if (p1.distM >= nextRibDist) {
          pushLine(p1.wx, yBot1, p1.wz, p1.wx, p1.wy, p1.wz, cr, cg, cb, 0.42);
          if (Math.round(nextRibDist / 500) % 2 === 0) {
            const ux = (dx / segLen) * 140, uz = (dz / segLen) * 140;
            pushLine(p1.wx - ux - nx * 1.15, p1.wy + 5, p1.wz - uz - nz * 1.15, p1.wx, p1.wy + 5, p1.wz, 1, 1, 1, 0.88);
            pushLine(p1.wx - ux + nx * 1.15, p1.wy + 5, p1.wz - uz + nz * 1.15, p1.wx, p1.wy + 5, p1.wz, 1, 1, 1, 0.88);
          }
          nextRibDist += 500;
        }
      }
      const last = nodes[nodes.length - 1]!, [ar, ag, ab] = glideClearanceRgb(glide.arrivalM ?? last.aglM);
      pushRingAt(last.wx, last.wyGnd + 6, last.wz, 195, ar, ag, ab, 0.96);
      pushRingAt(last.wx, last.wyGnd + 6, last.wz, 330, ar, ag, ab, 0.48);
      pushLine(last.wx, last.wyGnd + 6, last.wz, last.wx, Math.max(last.wy, last.wyGnd + 85), last.wz, ar, ag, ab, 0.94);
      glideArrivalWorld = [last.wx, Math.max(last.wy, last.wyGnd) + 120, last.wz];
    } else if (glide.to) {
      const [toEastM, toNorthM] = latLonToLocal(t.center, t.metresPerLon, glide.to);
      if (Math.hypot(toEastM, toNorthM) < SNOWGLOBE_RADIUS_M * 0.96) {
        const toGndY = toY(t.elevAt(toEastM, toNorthM));
        pushRingAt(toEastM, toGndY + 10, -toNorthM, 210, 0.95, 0.42, 0.34, 0.92);
        glideArrivalWorld = [toEastM, toGndY + 140, -toNorthM];
      }
    }
  }

  {
    const matchedPoi = pt.windSectors ? undefined : launchPois.find(p => Math.hypot(p.eastM - pt.eastM, p.northM - pt.northM) < 280 && p.wind);
    const sectors = pt.windSectors || matchedPoi?.wind || 0;
    const est = pt.windSectors ? Boolean(pt.windEstimated) : Boolean(matchedPoi?.windEstimated);
    const siteName = pt.siteName || matchedPoi?.name || '';
    const [sfcU, sfcV] = windReady ? sampleWind3D(f, pt.eastM, pt.northM, pGroundM + 15, pGroundM) : [0, 0];
    const fallbackSpd = Math.hypot(sfcU, sfcV);
    const liveMps = pt.surfaceWindMps ?? (windReady ? fallbackSpd : null);
    const liveFromDeg = pt.surfaceWindFromDeg ?? (fallbackSpd > 0.25 ? (((Math.atan2(-sfcU, -sfcV) * 180) / Math.PI) + 360) % 360 : null);

    const slopePt = (bearingDeg: number, rM: number, liftAboveM = 9): [number, number, number] => {
      const rad = (bearingDeg * Math.PI) / 180, eM = pt.eastM + Math.sin(rad) * rM, nM = pt.northM + Math.cos(rad) * rM;
      return [eM, toY(t.elevAt(eM, nM)) + liftAboveM, -nM];
    };

    if (sectors && sectors !== 0xaaaa) {
      for (let oct = 0; oct < 8; oct++) {
        const lv = (sectors >> (2 * oct)) & 3, degStart = oct * 45 - 22.5;
        if (lv === 2 || lv === 1) {
          const rOut = lv === 2 ? 158 : 138, [sr, sg, sb] = lv === 2 ? [0.18, 0.80, 0.44] : [0.98, 0.76, 0.18];
          const fillA = (lv === 2 ? 0.34 : 0.18) * (est ? 0.72 : 1);
          for (let s = 0; s < 5; s++) {
            const d0 = degStart + (s / 5) * 45, d1 = degStart + ((s + 1) / 5) * 45;
            const a0 = slopePt(d0, 44), a1 = slopePt(d1, 44), m0 = slopePt(d0, 98), m1 = slopePt(d1, 98), b0 = slopePt(d0, rOut), b1 = slopePt(d1, rOut);
            pushTri(a0[0], a0[1], a0[2], m0[0], m0[1], m0[2], m1[0], m1[1], m1[2], sr, sg, sb, fillA);
            pushTri(a0[0], a0[1], a0[2], m1[0], m1[1], m1[2], a1[0], a1[1], a1[2], sr, sg, sb, fillA);
            pushTri(m0[0], m0[1], m0[2], b0[0], b0[1], b0[2], b1[0], b1[1], b1[2], sr, sg, sb, fillA * 0.9);
            pushTri(m0[0], m0[1], m0[2], b1[0], b1[1], b1[2], m1[0], m1[1], m1[2], sr, sg, sb, fillA * 0.9);
            if (lv === 2 || (s & 1) === 0) pushLine(b0[0], b0[1] + 2, b0[2], b1[0], b1[1] + 2, b1[2], sr, sg, sb, 0.95);
            if (lv === 1) pushLine(a0[0], a0[1] + 2, a0[2], b0[0], b0[1] + 2, b0[2], sr, sg, sb, 0.72);
          }
          if (((sectors >> (2 * ((oct + 7) % 8))) & 3) !== lv) {
            const ri = slopePt(degStart, 44, 11), ro = slopePt(degStart, rOut, 11);
            pushLine(ri[0], ri[1], ri[2], ro[0], ro[1], ro[2], sr, sg, sb, 0.80);
          }
        } else {
          for (let s = 0; s < 4; s += 2) {
            const c0 = slopePt(degStart + s * 11.25, 92, 10), c1 = slopePt(degStart + (s + 1) * 11.25, 92, 10);
            pushLine(c0[0], c0[1], c0[2], c1[0], c1[1], c1[2], 0.94, 0.24, 0.26, 0.42);
          }
        }
      }
    }

    if (liveMps !== null && liveFromDeg !== null && Number.isFinite(liveMps) && liveMps >= 0.45) {
      let fit = sectors && sectors !== 0xaaaa
        ? launchFit({ ...(siteName ? { name: siteName } : {}), wind: sectors, ...(est ? { windEstimated: true as const } : {}) }, { mps: liveMps, fromDeg: liveFromDeg }, pt.aloftWind ?? null, pt.launchGustKmh ?? null)
        : FIT_PLAIN;
      if (pt.weatherHazard && (fit === FIT_ON || fit === FIT_CROSS)) fit = FIT_PLAIN;
      else if (pt.weatherCaution && fit === FIT_ON) fit = FIT_CROSS;
      const [ar, ag, ab]: [number, number, number] = fit === FIT_OFF ? [0.99, 0.22, 0.20] : fit === FIT_ON ? [0.22, 0.96, 0.54] : fit === FIT_CROSS ? [0.99, 0.78, 0.18] : plainLaunchWindRgb(liveMps);
      const tailP = slopePt(liveFromDeg, 255, 18), q1P = slopePt(liveFromDeg, 212, 17), q2P = slopePt(liveFromDeg, 182, 17);
      const midP = slopePt(liveFromDeg, 145, 16), tipP = slopePt(liveFromDeg, 56, 14), neckL = slopePt(liveFromDeg - 13, 102, 15), neckR = slopePt(liveFromDeg + 13, 102, 15);
      if (fit === FIT_CROSS) {
        pushLine(tailP[0], tailP[1], tailP[2], q1P[0], q1P[1], q1P[2], ar, ag, ab, 0.96);
        pushLine(q2P[0], q2P[1], q2P[2], midP[0], midP[1], midP[2], ar, ag, ab, 0.96);
      } else pushLine(tailP[0], tailP[1], tailP[2], midP[0], midP[1], midP[2], ar, ag, ab, 0.96);
      if (fit === FIT_OFF) {
        const gateL = slopePt(liveFromDeg - 16, 148, 17), gateR = slopePt(liveFromDeg + 16, 148, 17);
        pushLine(gateL[0], gateL[1], gateL[2], gateR[0], gateR[1], gateR[2], 1.0, 0.88, 0.88, 0.98);
      }
      pushLine(midP[0], midP[1], midP[2], tipP[0], tipP[1], tipP[2], 1, 1, 1, 0.98);
      pushTri(tipP[0], tipP[1], tipP[2], neckL[0], neckL[1], neckL[2], neckR[0], neckR[1], neckR[2], ar, ag, ab, 0.95);
    }
  }

  let valleyLzSpec: ValleyLzSpec | null = null;
  if (glide?.to && f?.spatialReady && f.spatialWind?.windValid) {
    const [lzE, lzN] = latLonToLocal(t.center, t.metresPerLon, glide.to);
    if (Math.hypot(lzE, lzN) < SNOWGLOBE_RADIUS_M * 0.93 && Math.hypot(lzE - pt.eastM, lzN - pt.northM) > 300) {
      const [u01, v01] = basinUv(lzE, lzN);
      const uLz = bilerpGrid(f.spatialWind.u10, WIND_GRID_SIDE, u01, v01), vLz = bilerpGrid(f.spatialWind.v10, WIND_GRID_SIDE, u01, v01);
      const lzSpd = Math.hypot(uLz, vLz);
      if (Number.isFinite(lzSpd)) {
        const strong = lzSpd >= STRONG_MPS, lwx = lzE, lwz = -lzN, lwy = toY(t.elevAt(lzE, lzN)) + 6;
        const [wr, wg, wb] = strong ? [0.98, 0.26, 0.26] : windTierRgb(lzSpd);
        pushRingAt(lwx, lwy, lwz, 110, wr, wg, wb, 0.88);
        if (strong) pushRingAt(lwx, lwy + 2, lwz, 178, wr, wg, wb, 0.76, true);
        const mastTopY = lwy + 92;
        pushLine(lwx, lwy, lwz, lwx, mastTopY, lwz, 0.94, 0.96, 1.0, 0.86);
        if (lzSpd >= 0.25) {
          const dx = uLz / lzSpd, dz = -vLz / lzSpd, pxN = -dz, pzN = dx;
          const sockLen = 78 + Math.min(135, lzSpd * 15), droop = Math.max(0, 22 - lzSpd * 3.2);
          for (let seg = 0; seg < 3; seg++) {
            const t0 = seg / 3, t1 = (seg + 1) / 3;
            const sx0 = lwx + dx * sockLen * t0, sz0 = lwz + dz * sockLen * t0, sy0 = mastTopY - droop * t0 * t0;
            const sx1 = lwx + dx * sockLen * t1, sz1 = lwz + dz * sockLen * t1, sy1 = mastTopY - droop * t1 * t1;
            const w0 = 20 * (1 - t0 * 0.58), w1 = 20 * (1 - t1 * 0.58), [sr, sg, sb] = seg === 1 ? [0.98, 0.99, 1.0] : [wr, wg, wb];
            pushTri(sx0 - pxN * w0, sy0, sz0 - pzN * w0, sx0 + pxN * w0, sy0, sz0 + pzN * w0, sx1 - pxN * w1, sy1, sz1 - pzN * w1, sr, sg, sb, 0.92);
            pushTri(sx1 - pxN * w1, sy1, sz1 - pzN * w1, sx0 + pxN * w0, sy0, sz0 + pzN * w0, sx1 + pxN * w1, sy1, sz1 + pzN * w1, sr, sg, sb, 0.92);
          }
        }
        valleyLzSpec = { wx: lwx, wy: mastTopY + 34, wz: lwz, u: uLz, v: vLz, speedMps: lzSpd, tier: windTierId(lzSpd), strong };
      }
    }
  }

  const airspaceLabelSpecs: AirspaceLabelSpec[] = [];
  if (layers.airspace && airspaceVolumes.length > 0) {
    const relevantTopM = Math.max(t.maxElevM + 1_050, (liftMsl ?? t.centerElevM + 1_200) + 650, (lclMsl ?? 0) + 420);
    const maxR = SNOWGLOBE_RADIUS_M * 0.93, climbTop = hasLiftBar ? liftMsl! : pGroundM + 150;
    const climbSteps = Math.max(4, Math.ceil((climbTop - pGroundM) / 50)), climbDz = (climbTop - pGroundM) / climbSteps;
    const climbTrace: Array<{ eM: number; nM: number; altM: number }> = [];
    let driftE = 0, driftN = 0;
    const climbDryTop = Math.max(climbTop, dryLiftMsl ?? climbTop);
    for (let k = 0; k <= climbSteps; k++) {
      const altM = pGroundM + k * climbDz, ce = pt.eastM + driftE, cn = pt.northM + driftN;
      climbTrace.push({ eM: ce, nM: cn, altM });
      if (k < climbSteps && hasLiftBar && windReady) {
        const [u, v] = sampleWind3D(f, ce, cn, altM, pGroundM);
        const wClimb = Math.max(0.45, lenschowNetClimbAt(altM, pGroundM, climbTop, climbDryTop, heroWStar, heroCapClimb));
        driftE += u * (climbDz / wClimb); driftN += v * (climbDz / wClimb);
      }
    }

    const scoredLabels: Array<AirspaceLabelSpec & { readonly distM: number }> = [];
    for (const vol of airspaceVolumes) {
      if (!vol.surfaceFloor && vol.floorAglM === null && vol.floorM > relevantTopM) continue;
      let clips = false;

      if (vol.limitsFlight) {
        for (const cPt of climbTrace) {
          if (!pointInAirspace(vol, cPt.eM, cPt.nM)) continue;
          const locG = t.elevAt(cPt.eM, cPt.nM), flM = airspaceFloorAt(vol, locG);
          if (cPt.altM >= flM - 20 && cPt.altM <= airspaceCeilingAt(vol, locG, flM) + 20) {
            clips = true;
            const breachY = toY(Math.max(locG + 20, cPt.altM));
            pushRingAt(cPt.eM, breachY, -cPt.nM, 310, 0.99, 0.18, 0.36, 0.96, true);
            pushRingAt(cPt.eM, breachY, -cPt.nM, 235, 0.99, 0.18, 0.36, 0.78);
            break;
          }
        }
      }

      if (!clips && vol.limitsFlight && glide && glide.path.length >= 2) {
        outerGlide: for (let i = 0; i + 1 < glide.path.length; i++) {
          const gA = glide.path[i]!, gB = glide.path[i + 1]!;
          const [eA, nA] = latLonToLocal(t.center, t.metresPerLon, gA), [eB, nB] = latLonToLocal(t.center, t.metresPerLon, gB);
          const subN = Math.max(1, Math.ceil(Math.hypot(eB - eA, nB - nA) / 120));
          for (let s = 0; s <= subN; s++) {
            const frac = s / subN, ge = eA + (eB - eA) * frac, gn = nA + (nB - nA) * frac;
            if (!pointInAirspace(vol, ge, gn)) continue;
            const gAlt = gA.altitude + (gB.altitude - gA.altitude) * frac, locG = t.elevAt(ge, gn), flM = airspaceFloorAt(vol, locG);
            if (gAlt >= flM - 20 && gAlt <= airspaceCeilingAt(vol, locG, flM) + 20) {
              clips = true;
              const gy = toY(gAlt) + 6;
              pushRingAt(ge, gy, -gn, 245, 0.99, 0.18, 0.36, 0.95, true);
              pushRingAt(ge, gy, -gn, 180, 0.99, 0.18, 0.36, 0.75);
              break outerGlide;
            }
          }
        }
      }

      const [ar, ag, ab] = clips || vol.kind === 'nogo' ? [0.97, 0.22, 0.42] : vol.kind === 'danger' ? [0.98, 0.66, 0.18] : [0.26, 0.68, 1.0];
      const dashedKind = vol.kind === 'danger' || vol.kind === 'radio';
      const wallA = clips ? 0.19 : vol.kind === 'nogo' ? 0.15 : 0.11, edgeA = clips ? 0.94 : 0.72;
      let nearestDist = Infinity, labelE = 0, labelN = 0, minE = Infinity, maxE = -Infinity, minN = Infinity, maxN = -Infinity;

      for (const part of vol.parts) for (const ring of part) {
        const pts = ring.points;
        for (let i = 0; i + 1 < pts.length; i++) {
          const p0 = pts[i]!, p1 = pts[i + 1]!;
          minE = Math.min(minE, p0[0], p1[0]); maxE = Math.max(maxE, p0[0], p1[0]);
          minN = Math.min(minN, p0[1], p1[1]); maxN = Math.max(maxN, p0[1], p1[1]);
          if (ring.clipEdge[i]) continue;
          const subs = Math.max(1, Math.min(10, Math.ceil(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) / 750)));
          for (let s = 0; s < subs; s++) {
            const u0 = s / subs, u1 = (s + 1) / subs;
            const e0 = p0[0] + (p1[0] - p0[0]) * u0, n0 = p0[1] + (p1[1] - p0[1]) * u0;
            const e1 = p0[0] + (p1[0] - p0[0]) * u1, n1 = p0[1] + (p1[1] - p0[1]) * u1;
            if (Math.hypot(e0, n0) > maxR && Math.hypot(e1, n1) > maxR) continue;
            const g0 = t.elevAt(e0, n0), g1 = t.elevAt(e1, n1), fl0 = airspaceFloorAt(vol, g0), fl1 = airspaceFloorAt(vol, g1);
            const yB0 = toY(Math.max(g0, fl0)) + 6, yB1 = toY(Math.max(g1, fl1)) + 6;
            const yT0 = toY(Math.min(airspaceCeilingAt(vol, g0, fl0), relevantTopM + 650));
            const yT1 = toY(Math.min(airspaceCeilingAt(vol, g1, fl1), relevantTopM + 650));
            if (Math.min(yT0, yT1) <= Math.min(yB0, yB1) + 10) continue;

            pushTri(e0, yB0, -n0, e1, yB1, -n1, e0, yT0, -n0, ar, ag, ab, wallA);
            pushTri(e0, yT0, -n0, e1, yB1, -n1, e1, yT1, -n1, ar, ag, ab, wallA);
            if (!dashedKind || (s & 1) === 0) {
              pushLine(e0, yB0, -n0, e1, yB1, -n1, ar, ag, ab, edgeA);
              pushLine(e0, yT0, -n0, e1, yT1, -n1, ar, ag, ab, edgeA * 0.82);
            }
            if (s === 0 && (i % 2) === 0) pushLine(e0, yB0, -n0, e0, yT0, -n0, ar, ag, ab, edgeA * 0.46);
            const dPt = Math.hypot(e0 - pt.eastM, n0 - pt.northM);
            if (dPt < nearestDist && Math.hypot(e0, n0) < maxR * 0.92) { nearestDist = dPt; labelE = e0; labelN = n0; }
          }
        }
      }

      if (!vol.surfaceFloor && vol.floorAglM === null && vol.floorM > t.minElevM + 80) {
        const fixedFloorY = toY(vol.floorM), shelfA = clips ? 0.50 : 0.28, stepGrid = 2_400;
        const emitAxis = (lo: number, hi: number, horizontal: boolean) => {
          for (let fixed = Math.ceil(lo / stepGrid) * stepGrid; fixed <= hi; fixed += stepGrid) {
            const maxSpan = Math.sqrt(Math.max(0, maxR * maxR - fixed * fixed));
            if (maxSpan < 80) continue;
            for (const [segLo, segHi] of scanAirspaceIntervals(vol, fixed, maxSpan, horizontal)) {
              let prevIn = false, segStart = segLo;
              const steps = Math.max(1, Math.ceil((segHi - segLo) / 600));
              const emitSeg = (a: number, b: number) => horizontal
                ? pushLine(a, fixedFloorY, -fixed, b, fixedFloorY, -fixed, ar, ag, ab, shelfA)
                : pushLine(fixed, fixedFloorY, -a, fixed, fixedFloorY, -b, ar, ag, ab, shelfA);
              for (let s = 0; s <= steps; s++) {
                const v = segLo + ((segHi - segLo) * s) / steps;
                const above = vol.floorM > (horizontal ? t.elevAt(v, fixed) : t.elevAt(fixed, v));
                if (above && !prevIn) segStart = v;
                else if (!above && prevIn && v > segStart + 40) emitSeg(segStart, v);
                prevIn = above;
              }
              if (prevIn && segHi > segStart + 40) emitSeg(segStart, segHi);
            }
          }
        };
        emitAxis(Math.max(-maxR, minN), Math.min(maxR, maxN), true);
        emitAxis(Math.max(-maxR, minE), Math.min(maxR, maxE), false);
      }

      if (pointInAirspace(vol, pt.eastM, pt.northM)) { nearestDist = 0; labelE = pt.eastM + 620; labelN = pt.northM + 320; }
      if (nearestDist < Infinity) {
        const labG = t.elevAt(labelE, labelN), flLab = airspaceFloorAt(vol, labG);
        const clLab = Math.min(airspaceCeilingAt(vol, labG, flLab), relevantTopM + 650);
        scoredLabels.push({
          distM: clips ? -1_000 + nearestDist * 0.01 : nearestDist, clips, label: vol.label, kind: vol.kind,
          wx: labelE, wy: vol.surfaceFloor ? Math.min(toY(clLab), toY(labG) + 260) : toY(flLab) + 24, wz: -labelN
        });
      }
    }
    scoredLabels.sort((a, b) => a.distM - b.distM);
    for (let i = 0; i < Math.min(3, scoredLabels.length); i++) {
      const s = scoredLabels[i]!;
      airspaceLabelSpecs.push({ label: s.label, kind: s.kind, clips: s.clips, wx: s.wx, wy: s.wy, wz: s.wz });
    }
  }

  const turnpointSpecs: TurnpointSpec[] = [];
  if (routeTurnpoints.length >= 2) {
    const localTps = routeTurnpoints.map((tp, idx) => {
      const [eM, nM] = latLonToLocal(t.center, t.metresPerLon, tp);
      const r = Math.hypot(eM, nM), maxTpR = SNOWGLOBE_RADIUS_M * 0.94;
      const cScale = r > maxTpR ? maxTpR / r : 1, ce = eM * cScale, cn = nM * cScale, gndM = t.elevAt(ce, cn);
      const [u01, v01] = basinUv(ce, cn), mask = f ? bilerpGrid(f.liftMask64, FIELD_TEX_SIDE, u01, v01) : 0;
      const tolM = f && mask >= BASIN_LIFT_MASK ? Math.max(gndM + 260, bilerpGrid(f.liftMsl64, FIELD_TEX_SIDE, u01, v01)) : gndM + 750;
      return { idx, label: tp.label, eM, nM, inside: r <= maxTpR, gndM, tolM };
    });

    for (const tp of localTps) {
      if (!tp.inside) continue;
      const active = tp.idx === activeRouteIdx, [tr, tg, tb] = active ? [1.0, 0.80, 0.22] : [0.88, 0.46, 0.98];
      const gY = toY(tp.gndM) + 8, topYCy = toY(tp.tolM), cylR = 400;
      pushRingAt(tp.eM, gY, -tp.nM, cylR, tr, tg, tb, active ? 0.92 : 0.68);
      pushRingAt(tp.eM, topYCy, -tp.nM, cylR, tr, tg, tb, active ? 0.85 : 0.55, !active);
      for (let r = 0; r < 8; r++) {
        const ang = (r / 8) * Math.PI * 2, rx = tp.eM + Math.cos(ang) * cylR, rz = -tp.nM - Math.sin(ang) * cylR;
        pushLine(rx, gY, rz, rx, topYCy, rz, tr, tg, tb, active ? 0.46 : 0.26);
      }
      turnpointSpecs.push({ idx: tp.idx, label: tp.label, active, wx: tp.eM, wy: topYCy + 75, wz: -tp.nM });
    }

    for (let i = 0; i + 1 < localTps.length; i++) {
      const a = localTps[i]!, b = localTps[i + 1]!;
      if (!a.inside && !b.inside) continue;
      const legLen = Math.hypot(b.eM - a.eM, b.nM - a.nM);
      if (legLen < 120) continue;
      const steps = Math.max(4, Math.min(36, Math.ceil(legLen / 650)));
      const startAlt = Math.max(a.gndM + 180, a.tolM - 120), endAlt = Math.max(b.gndM + 220, Math.min(b.tolM - 240, startAlt - legLen / 9.5));
      const dx = (b.eM - a.eM) / legLen, dz = -(b.nM - a.nM) / legLen, nx = -dz * 54, nz = dx * 54;
      const activeLeg = i === activeRouteIdx || i + 1 === activeRouteIdx;
      const [lr, lg, lb] = activeLeg ? [0.99, 0.76, 0.22] : [0.84, 0.44, 0.96];

      for (let s = 0; s < steps; s++) {
        const u0 = s / steps, u1 = (s + 1) / steps;
        const e0 = a.eM + (b.eM - a.eM) * u0, n0 = a.nM + (b.nM - a.nM) * u0;
        const e1 = a.eM + (b.eM - a.eM) * u1, n1 = a.nM + (b.nM - a.nM) * u1;
        if (Math.hypot(e0, n0) > SNOWGLOBE_RADIUS_M * 0.94 || Math.hypot(e1, n1) > SNOWGLOBE_RADIUS_M * 0.94) continue;
        const g0 = t.elevAt(e0, n0), g1 = t.elevAt(e1, n1);
        const wy0 = toY(Math.max(g0 + 95, startAlt + (endAlt - startAlt) * u0));
        const wy1 = toY(Math.max(g1 + 95, startAlt + (endAlt - startAlt) * u1));
        pushTri(e0 - nx, wy0, -n0 - nz, e0 + nx, wy0, -n0 + nz, e1 - nx, wy1, -n1 - nz, lr, lg, lb, activeLeg ? 0.62 : 0.40);
        pushTri(e1 - nx, wy1, -n1 - nz, e0 + nx, wy0, -n0 + nz, e1 + nx, wy1, -n1 + nz, lr, lg, lb, activeLeg ? 0.62 : 0.40);
        pushLine(e0, wy0 + 3, -n0, e1, wy1 + 3, -n1, 1, 1, 1, activeLeg ? 0.92 : 0.62);
        pushLine(e0, toY(g0) + 6, -n0, e1, toY(g1) + 6, -n1, lr, lg, lb, 0.34);
        if ((s % 3) === 1) {
          pushLine(e1 - dx * 135 - nx * 1.15, wy1 + 5, -n1 - dz * 135 - nz * 1.15, e1, wy1 + 5, -n1, 1, 1, 1, 0.85);
          pushLine(e1 - dx * 135 + nx * 1.15, wy1 + 5, -n1 - dz * 135 + nz * 1.15, e1, wy1 + 5, -n1, 1, 1, 1, 0.85);
        }
      }
    }
  }

  return {
    lineVerts: new Float32Array(verts), triVerts: new Float32Array(tris), thermalVerts: new Float32Array(thermalVerts),
    activePointLiftMsl, activePointLclMsl, heroTolWorld, glideArrivalWorld,
    climbRungSpecs, valleyLzSpec, airspaceLabelSpecs, turnpointSpecs
  };
}
