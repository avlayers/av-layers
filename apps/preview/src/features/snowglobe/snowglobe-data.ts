import {
  zoneDateKey,
  type ApiClient,
  type GeoPoint,
  type PinnedBuild,
  type PointFrame,
  type PointSeries
} from '@av/client';
import {
  CLOUD_SUPPORT_MASK,
  SUPPORT_OVERDEVELOPED,
  type LayerId
} from '@av/contracts/layers';
import type { MultiPointSampleResponse } from '@av/contracts/point-products';
import { renderedFrames } from '@av/contracts/publication';
import { cappedPeakNetClimbMps, cloudBaseM, pilotCeiling } from '@av/contracts/units';
import { solarPosition } from '@av/solar';
import { effectiveCloudHumidityPercent } from '@av/thermodynamics';
import { constrainedNetwork } from '../../platform/connection';
import { online } from '../../platform/network';
import {
  FIELD_TEX_SIDE,
  localToLatLon,
  SNOWGLOBE_RADIUS_M,
  type SnowglobeTerrain
} from './snowglobe-tiles';

/** Spatial lift/cloud `/samples` grid side (`8 x 8 = 64` points, matching `MAX_SAMPLE_POINTS`). */
const LIFT_SAMPLE_SIDE = 8;
/** Spatial meso wind & upper-cloud `/samples` grid side (`4 x 4 = 16` points). */
export const WIND_GRID_SIDE = 4;
/** 3D volumetric cloud `RG8` texture dimensions (`96 x 96 x 56`, `R = density`, `G = regime`). */
export const CLOUD_VOL_XZ = 96;
export const CLOUD_VOL_Y = 56;

const DEG_TO_RAD = Math.PI / 180;
const MAX_WARM_DAYLIGHT_FRAMES = 8;

export type ForecastApiSeam = Pick<ApiClient, 'samples' | 'profile'> & Partial<Pick<ApiClient, 'pointSeries'>>;

export interface VerticalWindLevel {
  readonly heightM: number;
  readonly u: number;
  readonly v: number;
  readonly w: number;
  readonly rh: number;
  readonly tempC: number | null;
  readonly pressureHpa: number | null;
}

export interface SpatialWindGrid {
  readonly windValid: boolean;
  readonly u10: Float32Array;
  readonly v10: Float32Array;
  readonly gust10: Float32Array;
  readonly hasGustLayer: boolean;
  readonly uBl: Float32Array;
  readonly vBl: Float32Array;
  readonly coverTotal: Float32Array;
  readonly coverMid: Float32Array;
  readonly coverHigh: Float32Array;
  readonly hasMidLayer: boolean;
  readonly hasHighLayer: boolean;
  readonly tempC: Float32Array;
  readonly dewC: Float32Array;
}

export interface SnowglobeFrameData {
  readonly frameId: string;
  readonly validMs: number;
  readonly spatialReady: boolean;
  readonly hasForecastData: boolean;
  /** `pilotCeiling`-capped usable lift top (m MSL). */
  readonly liftMsl64: Float32Array;
  /** Uncapped dry `usable-lift-msl` (m MSL) for Lenschow $z_i$ depth scaling. */
  readonly dryLiftMsl64: Float32Array;
  readonly liftMask64: Float32Array;
  /** Raw $w_*$ (`thermal-velocity`, m/s). */
  readonly climb64: Float32Array;
  /** `cappedPeakNetClimbMps` net climb rate (m/s), capped for shallow subcloud layers. */
  readonly cappedClimb64: Float32Array;
  readonly lclMsl64: Float32Array;
  /** `96 x 96 x 56 x 2` `RG8` (`Uint8Array`) 3D cloud volume: `R` = density, `G` = regime (`fog/cu/od/cirrus`). */
  readonly cloudVolume: Uint8Array;
  readonly cloudMinAltM: number;
  readonly cloudMaxAltM: number;
  readonly hasClouds: boolean;
  readonly centerLiftMslM: number | null;
  readonly centerDryLiftMslM: number | null;
  readonly centerLclMslM: number | null;
  readonly centerClimbMps: number | null;
  readonly levels: readonly VerticalWindLevel[];
  readonly profileGaps: ReadonlyArray<readonly [number, number]>;
  readonly profileTerrainM: number | null;
  readonly profileSfcTempC: number | null;
  readonly surfacePressureHpa: number | null;
  readonly spatialWind: SpatialWindGrid | null;
}

interface DaylightFrameInfo {
  readonly id: string;
  readonly validTime: string;
  readonly validMs: number;
  readonly sunElevationDeg: number;
  readonly sunAzimuthDeg: number;
}

/** Rendered daylight frames (`sunElevationDeg > -3`) for the local day containing `anchorMs`. */
export function resolveDaylightFrames(
  build: PinnedBuild,
  at: GeoPoint,
  anchorMs: number | null,
  timeZone: string
): readonly DaylightFrameInfo[] {
  const frames = renderedFrames(build.manifest);
  if (!frames.length) return [];
  const parsed = frames.map(frame => {
    const validMs = Date.parse(frame.validTime);
    const sun = solarPosition(at.lat, at.lon, validMs);
    return {
      id: frame.id,
      validTime: frame.validTime,
      validMs,
      dayKey: zoneDateKey(validMs, timeZone),
      sunElevationDeg: Number.isFinite(sun.elevationDeg) ? sun.elevationDeg : 0,
      sunAzimuthDeg: Number.isFinite(sun.azimuthDeg) ? sun.azimuthDeg : 0
    };
  });
  const refMs = anchorMs !== null && Number.isFinite(anchorMs) ? anchorMs : parsed[0]!.validMs;
  const targetDay = zoneDateKey(refMs, timeZone);
  const sameDay = parsed.filter(item => item.dayKey === targetDay);
  const pool = sameDay.length >= 2 ? sameDay : parsed.slice(0, Math.min(24, parsed.length));
  const daylight = pool.filter(item => item.sunElevationDeg > -3);
  return daylight.length >= 2 ? daylight : pool;
}

/** Sun unit vector `[x=east, y=up, z=-north, elDeg]` in WebGL world space. */
export function sunDirectionWorld(at: GeoPoint, validMs: number): [number, number, number, number] {
  const sun = solarPosition(at.lat, at.lon, validMs);
  const elDeg = Number.isFinite(sun.elevationDeg) ? Math.max(-8, sun.elevationDeg) : 35;
  const azDeg = Number.isFinite(sun.azimuthDeg) ? sun.azimuthDeg : 180;
  const el = elDeg * DEG_TO_RAD;
  const az = azDeg * DEG_TO_RAD;
  const cosEl = Math.cos(el);
  const east = cosEl * Math.sin(az);
  const up = Math.sin(el);
  const north = cosEl * Math.cos(az);
  const len = Math.hypot(east, up, north) || 1;
  return [east / len, up / len, -north / len, elDeg];
}

function relativeHumidity(tempC: number | null, dewC: number | null): number {
  if (tempC === null || dewC === null || !Number.isFinite(tempC) || !Number.isFinite(dewC)) return 0;
  const rh = effectiveCloudHumidityPercent(tempC, dewC);
  return Number.isFinite(rh) ? rh : 0;
}

function omegaToVerticalMps(omegaPaS: number | null, pressureHpa: number | null, tempC: number | null): number {
  if (omegaPaS === null || !Number.isFinite(omegaPaS)) return 0;
  const pPa = (pressureHpa !== null && pressureHpa > 50 ? pressureHpa : 850) * 100;
  const tK = (tempC !== null && Number.isFinite(tempC) ? tempC : 8) + 273.15;
  const rho = pPa / (287.05 * tK);
  return Math.max(-6, Math.min(6, -omegaPaS / (rho * 9.80665)));
}

/** Extracts real model sounding levels from `/profile` (checking `status === 'valid'`) and records missing-wind gaps. */
export function extractLevels(frame: PointFrame | undefined): {
  readonly levels: VerticalWindLevel[];
  readonly gaps: Array<readonly [number, number]>;
  readonly modelTerrainM: number | null;
  readonly surfacePressureHpa: number | null;
} {
  if (frame?.profile && frame.profile.status !== undefined && frame.profile.status !== 'valid') {
    return { levels: [], gaps: [], modelTerrainM: null, surfacePressureHpa: null };
  }
  const prof = frame?.profile as {
    readonly modelTerrainM?: number | null;
    readonly surfacePressureHpa?: number | null;
    readonly levels?: ReadonlyArray<{
      readonly heightM: number | null;
      readonly uWindMps: number | null;
      readonly vWindMps: number | null;
      readonly omegaPaS: number | null;
      readonly temperatureC: number | null;
      readonly dewPointC: number | null;
      readonly pressureHpa: number | null;
    }>;
  } | undefined;
  const raw = prof?.levels;
  const modelTerrainM = prof?.modelTerrainM !== null && prof?.modelTerrainM !== undefined && Number.isFinite(prof.modelTerrainM)
    ? prof.modelTerrainM
    : null;
  const surfacePressureHpa = prof?.surfacePressureHpa !== null && prof?.surfacePressureHpa !== undefined && Number.isFinite(prof.surfacePressureHpa)
    ? prof.surfacePressureHpa
    : null;
  const out: VerticalWindLevel[] = [];
  const gaps: Array<readonly [number, number]> = [];
  if (raw?.length) {
    let sawMissingSinceLast = false;
    let lastValidH: number | null = null;
    for (const lv of raw) {
      if (lv.heightM === null || !Number.isFinite(lv.heightM)) {
        sawMissingSinceLast = true;
        continue;
      }
      if (lv.uWindMps === null || lv.vWindMps === null || !Number.isFinite(lv.uWindMps) || !Number.isFinite(lv.vWindMps)) {
        sawMissingSinceLast = true;
        continue;
      }
      if (lastValidH !== null && (sawMissingSinceLast || lv.heightM - lastValidH > 1_200)) {
        gaps.push([lastValidH, lv.heightM]);
      }
      sawMissingSinceLast = false;
      lastValidH = lv.heightM;
      out.push({
        heightM: lv.heightM,
        u: lv.uWindMps,
        v: lv.vWindMps,
        w: omegaToVerticalMps(lv.omegaPaS, lv.pressureHpa, lv.temperatureC),
        rh: relativeHumidity(lv.temperatureC, lv.dewPointC),
        tempC: lv.temperatureC !== null && Number.isFinite(lv.temperatureC) ? lv.temperatureC : null,
        pressureHpa: lv.pressureHpa !== null && Number.isFinite(lv.pressureHpa) ? lv.pressureHpa : null
      });
    }
  }
  return { levels: out, gaps, modelTerrainM, surfacePressureHpa };
}

function windAtHeight(levels: readonly VerticalWindLevel[], targetM: number): [number, number] {
  if (!levels.length) return [0, 0];
  if (targetM <= levels[0]!.heightM) return [levels[0]!.u, levels[0]!.v];
  const last = levels[levels.length - 1]!;
  if (targetM >= last.heightM) return [last.u, last.v];
  for (let i = 0; i + 1 < levels.length; i++) {
    const a = levels[i]!, b = levels[i + 1]!;
    if (targetM >= a.heightM && targetM <= b.heightM) {
      const t = (targetM - a.heightM) / Math.max(1, b.heightM - a.heightM);
      return [a.u + (b.u - a.u) * t, a.v + (b.v - a.v) * t];
    }
  }
  return [levels[0]!.u, levels[0]!.v];
}

function hash3(ix: number, iy: number, iz: number): number {
  let n = ix * 374761393 + iy * 668265263 + iz * 2147483647;
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function valueNoise3(x: number, y: number, z: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);
  const c000 = hash3(ix, iy, iz), c100 = hash3(ix + 1, iy, iz);
  const c010 = hash3(ix, iy + 1, iz), c110 = hash3(ix + 1, iy + 1, iz);
  const c001 = hash3(ix, iy, iz + 1), c101 = hash3(ix + 1, iy, iz + 1);
  const c011 = hash3(ix, iy + 1, iz + 1), c111 = hash3(ix + 1, iy + 1, iz + 1);
  const x00 = c000 + (c100 - c000) * ux, x10 = c010 + (c110 - c010) * ux;
  const x01 = c001 + (c101 - c001) * ux, x11 = c011 + (c111 - c011) * ux;
  const y0 = x00 + (x10 - x00) * uy, y1 = x01 + (x11 - x01) * uy;
  return y0 + (y1 - y0) * uz;
}

function fbm3(x: number, y: number, z: number): number {
  return valueNoise3(x, y, z) * 0.56
    + valueNoise3(x * 2.13 + 13.1, y * 2.13 + 7.4, z * 2.13 + 3.9) * 0.29
    + valueNoise3(x * 4.31 + 5.2, y * 4.31 + 19.8, z * 4.31 + 11.3) * 0.15;
}

/**
 * Multi-turret cellular Worley Cumulus cluster field across the 30 km basin.
 * Each thermal cell has a primary core plus two asymmetric cauliflower shoulder lobes.
 */
function cumulusClusterField(
  x: number,
  z: number,
  footRadius: number
): { envelope: number; turretScale: number } {
  const ix = Math.floor(x), iz = Math.floor(z);
  let bestEnv = 0;
  let bestScale = 0.65;
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = ix + dx, cz = iz + dz;
      const jx = hash3(cx, 17, cz);
      const jz = hash3(cx, 53, cz);
      const h0 = hash3(cx, 97, cz);
      const ang = hash3(cx, 131, cz) * Math.PI * 2;
      const px = cx + 0.18 + jx * 0.64;
      const pz = cz + 0.18 + jz * 0.64;

      const lobes = [
        [px, pz, footRadius, 0.72 + 0.50 * h0],
        [px + Math.cos(ang) * footRadius * 0.52, pz + Math.sin(ang) * footRadius * 0.52, footRadius * 0.74, 0.52 + 0.38 * jx],
        [px - Math.sin(ang) * footRadius * 0.46, pz + Math.cos(ang) * footRadius * 0.46, footRadius * 0.66, 0.46 + 0.34 * jz]
      ] as const;

      for (const [lx, lz, lr, lScale] of lobes) {
        const dist = Math.hypot(lx - x, lz - z);
        if (dist < lr) {
          const t = 1 - dist / Math.max(0.08, lr);
          const env = t * t * (3 - 2 * t);
          if (env > bestEnv) {
            bestEnv = env;
            bestScale = lScale;
          }
        }
      }
    }
  }
  return { envelope: bestEnv, turretScale: bestScale };
}

export function bilerpGrid(grid: Float32Array, side: number, u01: number, v01: number): number {
  const gx = Math.max(0, Math.min(side - 1.0001, u01 * (side - 1)));
  const gy = Math.max(0, Math.min(side - 1.0001, v01 * (side - 1)));
  const x0 = Math.floor(gx), y0 = Math.floor(gy);
  const fx = gx - x0, fy = gy - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const i00 = y0 * side + x0;
  const a = grid[i00]!, b = grid[i00 + 1]!;
  const c = grid[i00 + side]!, d = grid[i00 + side + 1]!;
  return (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy;
}

function normCover(raw: number | null | undefined): number {
  if (raw === null || raw === undefined || !Number.isFinite(raw)) return 0;
  return raw > 1.01 ? Math.max(0, Math.min(1, raw / 100)) : Math.max(0, Math.min(1, raw));
}

function validLayerValue(cell: { readonly status?: string; readonly value?: number | null } | undefined): number | null {
  return cell?.status === 'valid' && cell.value !== null && cell.value !== undefined && Number.isFinite(cell.value)
    ? cell.value
    : null;
}

function hasUsableLayer(layers: Record<string, { readonly status?: string }> | undefined): boolean {
  if (!layers) return false;
  for (const cell of Object.values(layers)) {
    if (cell?.status === 'valid' || cell?.status === 'no-usable-lift') return true;
  }
  return false;
}

function diffuseMasked8(values: Float32Array, validMask: Float32Array): void {
  const filled = Float32Array.from(validMask);
  for (let pass = 0; pass < 4; pass++) {
    const nextFilled = Float32Array.from(filled);
    for (let y = 0; y < LIFT_SAMPLE_SIDE; y++) {
      for (let x = 0; x < LIFT_SAMPLE_SIDE; x++) {
        const idx = y * LIFT_SAMPLE_SIDE + x;
        if (filled[idx]! > 0.5) continue;
        let sum = 0, count = 0;
        for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= LIFT_SAMPLE_SIDE || ny >= LIFT_SAMPLE_SIDE) continue;
          const nIdx = ny * LIFT_SAMPLE_SIDE + nx;
          if (filled[nIdx]! > 0.5) {
            sum += values[nIdx]!;
            count++;
          }
        }
        if (count > 0) {
          values[idx] = sum / count;
          nextFilled[idx] = 1;
        }
      }
    }
    filled.set(nextFilled);
  }
}

/**
 * Builds one frame's 3D lift field (`pilotCeiling`-capped), multi-regime `96 x 96 x 56` `RG8` volumetric cloud & valley-fog field, and wind field.
 * Regimes (`G` channel):
 * - `0.08` (`20`): Valley fog / saturated low stratus
 * - `0.38` (`97`): Scattered / broken fair-weather Cumulus (flat LCL base + discrete turrets)
 * - `0.62`–`0.74`: Non-convective stratus / deep Congestus / mid-level Altocumulus deck
 * - `0.94` (`240`): High-altitude wind-streaked Cirrus veil
 */
export function buildSnowglobeFrameData(
  frameId: string,
  validMs: number,
  terrain: SnowglobeTerrain,
  batch: MultiPointSampleResponse | null,
  pointFrame: PointFrame | undefined,
  spatialWind: SpatialWindGrid | null,
  profileAtCenter = false
): SnowglobeFrameData {
  const lift8 = new Float32Array(LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE);
  const dryLift8 = new Float32Array(LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE);
  const mask8 = new Float32Array(LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE);
  const rawLcl8 = new Float32Array(LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE);
  const rawLclMask8 = new Float32Array(LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE);
  const supportedLcl8 = new Float32Array(LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE);
  const supCloudMask8 = new Float32Array(LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE);
  const coverLow8 = new Float32Array(LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE);
  const climb8 = new Float32Array(LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE);
  const cappedClimb8 = new Float32Array(LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE);
  const support8 = new Uint16Array(LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE);

  const fallbackLayers = pointFrame?.layers;
  const fallbackLift = fallbackLayers?.['usable-lift-msl'];
  const fallbackLcl = fallbackLayers?.['surface-lcl-msl'];
  const fallbackCoverLow = fallbackLayers?.['cloud-cover-low'];
  const fallbackClimb = fallbackLayers?.['thermal-velocity'];
  const rawFallbackTotal = validLayerValue(fallbackLayers?.['cloud-cover-total']);
  const rawFallbackMid = validLayerValue(fallbackLayers?.['cloud-cover-mid']);
  const rawFallbackHigh = validLayerValue(fallbackLayers?.['cloud-cover-high']);
  const fallbackCoverTotal = normCover(rawFallbackTotal);
  const fallbackCoverMid = normCover(rawFallbackMid);
  const fallbackCoverHigh = normCover(rawFallbackHigh);
  const fallbackGust10 = validLayerValue(fallbackLayers?.['wind-gust-10m']);
  const fallbackTempC = validLayerValue(fallbackLayers?.['sfc-temp-c']);
  const fallbackDewC = validLayerValue(fallbackLayers?.['sfc-dewpoint-c']);
  const pointVisibilityM = validLayerValue(fallbackLayers?.visibility);

  let anyValidSample = hasUsableLayer(fallbackLayers);
  let hasLowLayer = validLayerValue(fallbackCoverLow) !== null;
  for (let i = 0; i < LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE; i++) {
    const col = i % LIFT_SAMPLE_SIDE;
    const row = Math.floor(i / LIFT_SAMPLE_SIDE);
    const eastM = ((col / (LIFT_SAMPLE_SIDE - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M;
    const northM = ((row / (LIFT_SAMPLE_SIDE - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M;
    const cellGndM = terrain.elevAt(eastM, northM);

    const ptLayers = batch?.points[i]?.sample.frames[0]?.layers;
    if (hasUsableLayer(ptLayers)) anyValidSample = true;
    const liftCell = ptLayers?.['usable-lift-msl'] ?? fallbackLift;
    const lclCell = ptLayers?.['surface-lcl-msl'] ?? fallbackLcl;
    const covCell = ptLayers?.['cloud-cover-low'] ?? fallbackCoverLow;
    const clmCell = ptLayers?.['thermal-velocity'] ?? fallbackClimb;

    const dryLiftVal = validLayerValue(liftCell);
    const sup = (liftCell?.support ?? 0) | (clmCell?.support ?? 0) | (lclCell?.support ?? 0);
    support8[i] = sup;

    const lclVal = validLayerValue(lclCell);
    if (lclVal !== null && lclVal > 40) {
      rawLcl8[i] = lclVal;
      rawLclMask8[i] = 1;
    }
    const supportedBase = cloudBaseM(lclVal, sup);
    if (supportedBase !== null && supportedBase > 40) {
      supportedLcl8[i] = supportedBase;
      supCloudMask8[i] = 1;
    }
    const covVal = validLayerValue(covCell);
    if (covVal !== null) hasLowLayer = true;
    coverLow8[i] = normCover(covVal);

    const ceil = pilotCeiling(dryLiftVal, supportedBase);
    const cappedTop = ceil ? ceil.m : null;
    const usableAboveGnd = cappedTop !== null && cappedTop > cellGndM;
    mask8[i] = usableAboveGnd ? 1 : 0;
    lift8[i] = usableAboveGnd ? cappedTop! : cellGndM;
    dryLift8[i] = dryLiftVal !== null && dryLiftVal > cellGndM ? dryLiftVal : cellGndM;

    const rawClm = validLayerValue(clmCell);
    climb8[i] = usableAboveGnd && rawClm !== null ? Math.max(0, rawClm) : 0;
    const cappedClm = usableAboveGnd && rawClm !== null && rawClm > 0.02
      ? cappedPeakNetClimbMps(
        rawClm,
        dryLiftVal,
        dryLiftVal !== null ? Math.max(0, dryLiftVal - cellGndM) : null,
        supportedBase
      )
      : null;
    cappedClimb8[i] = cappedClm !== null && cappedClm > 0 ? cappedClm : 0;
  }

  diffuseMasked8(lift8, mask8);
  diffuseMasked8(dryLift8, mask8);
  diffuseMasked8(supportedLcl8, supCloudMask8);
  diffuseMasked8(rawLcl8, rawLclMask8);

  const liftMsl64 = new Float32Array(FIELD_TEX_SIDE * FIELD_TEX_SIDE);
  const dryLiftMsl64 = new Float32Array(FIELD_TEX_SIDE * FIELD_TEX_SIDE);
  const liftMask64 = new Float32Array(FIELD_TEX_SIDE * FIELD_TEX_SIDE);
  const climb64 = new Float32Array(FIELD_TEX_SIDE * FIELD_TEX_SIDE);
  const cappedClimb64 = new Float32Array(FIELD_TEX_SIDE * FIELD_TEX_SIDE);
  const lclMsl64 = new Float32Array(FIELD_TEX_SIDE * FIELD_TEX_SIDE);
  let maxLiftM = terrain.maxElevM + 800;

  for (let r = 0; r < FIELD_TEX_SIDE; r++) {
    const v = r / (FIELD_TEX_SIDE - 1);
    for (let c = 0; c < FIELD_TEX_SIDE; c++) {
      const u = c / (FIELD_TEX_SIDE - 1);
      const outIdx = r * FIELD_TEX_SIDE + c;
      const m = bilerpGrid(mask8, LIFT_SAMPLE_SIDE, u, v);
      const h = bilerpGrid(lift8, LIFT_SAMPLE_SIDE, u, v);
      const supMask = bilerpGrid(supCloudMask8, LIFT_SAMPLE_SIDE, u, v);
      const supLcl = supMask >= 0.5 ? bilerpGrid(supportedLcl8, LIFT_SAMPLE_SIDE, u, v) : 0;
      liftMask64[outIdx] = m;
      liftMsl64[outIdx] = h;
      dryLiftMsl64[outIdx] = Math.max(h, bilerpGrid(dryLift8, LIFT_SAMPLE_SIDE, u, v));
      climb64[outIdx] = bilerpGrid(climb8, LIFT_SAMPLE_SIDE, u, v);
      cappedClimb64[outIdx] = bilerpGrid(cappedClimb8, LIFT_SAMPLE_SIDE, u, v);
      lclMsl64[outIdx] = supLcl;
      if (m > 0.4 && h > maxLiftM) maxLiftM = h;
    }
  }

  let effSpatialWind = spatialWind;
  if (!effSpatialWind && fallbackLayers) {
    const pfU10 = validLayerValue(fallbackLayers['wind-10m-u']);
    const pfV10 = validLayerValue(fallbackLayers['wind-10m-v']);
    const rawUBl = validLayerValue(fallbackLayers['bl-mean-wind-u']);
    const rawVBl = validLayerValue(fallbackLayers['bl-mean-wind-v']);
    const u0 = pfU10 ?? rawUBl;
    const v0 = pfV10 ?? rawVBl;
    if (u0 !== null && v0 !== null) {
      const n = WIND_GRID_SIDE * WIND_GRID_SIDE;
      effSpatialWind = {
        windValid: true,
        u10: new Float32Array(n).fill(u0),
        v10: new Float32Array(n).fill(v0),
        gust10: new Float32Array(n).fill(fallbackGust10 ?? NaN),
        hasGustLayer: fallbackGust10 !== null,
        uBl: new Float32Array(n).fill(rawUBl ?? u0),
        vBl: new Float32Array(n).fill(rawVBl ?? v0),
        coverTotal: new Float32Array(n).fill(fallbackCoverTotal),
        coverMid: new Float32Array(n).fill(fallbackCoverMid),
        coverHigh: new Float32Array(n).fill(fallbackCoverHigh),
        hasMidLayer: rawFallbackMid !== null,
        hasHighLayer: rawFallbackHigh !== null,
        tempC: new Float32Array(n).fill(fallbackTempC ?? NaN),
        dewC: new Float32Array(n).fill(fallbackDewC ?? NaN)
      };
    }
  }

  const { levels, gaps: profileGaps, modelTerrainM: profileTerrainM, surfacePressureHpa } = extractLevels(pointFrame);
  const centerGridTemp = spatialWind ? bilerpGrid(spatialWind.tempC, WIND_GRID_SIDE, 0.5, 0.5) : NaN;
  const profileSfcTempC = fallbackTempC ?? (profileAtCenter && Number.isFinite(centerGridTemp) ? centerGridTemp : null);
  const elevRange = Math.max(200, terrain.maxElevM - terrain.minElevM);

  const lowBandTopM = Math.max(terrain.minElevM + 1_600, terrain.centerElevM + 1_200);
  let lowMoistAltM = terrain.minElevM + 620;
  let bestLowRh = 0;
  let midPeakAltM = Math.max(terrain.maxElevM + 1350, 3100);
  let bestMidRh = 0;
  let bestHighRh = 0;
  for (const lv of levels) {
    if (lv.heightM >= terrain.minElevM + 160 && lv.heightM < lowBandTopM) {
      if (lv.rh > bestLowRh) {
        bestLowRh = lv.rh;
        lowMoistAltM = lv.heightM;
      }
    } else if (lv.heightM >= lowBandTopM && lv.heightM <= terrain.maxElevM + 4_200) {
      if (lv.rh > bestMidRh) {
        bestMidRh = lv.rh;
        midPeakAltM = lv.heightM;
      }
    } else if (lv.heightM > terrain.maxElevM + 4_200 && lv.rh > bestHighRh) {
      bestHighRh = lv.rh;
    }
  }
  const hasMidLayer = spatialWind ? spatialWind.hasMidLayer : rawFallbackMid !== null;
  const hasHighLayer = spatialWind ? spatialWind.hasHighLayer : rawFallbackHigh !== null;
  const profileLowFallback = !hasLowLayer && bestLowRh >= 78 ? Math.min(0.92, (bestLowRh - 72) / 26) : 0;
  const profileMidFallback = !hasMidLayer && bestMidRh >= 78 ? Math.min(0.88, (bestMidRh - 72) / 26) : 0;
  const profileHighFallback = !hasHighLayer && bestHighRh >= 75 ? Math.min(0.82, (bestHighRh - 70) / 28) : 0;

  let lowestActiveM = Infinity;
  let highestActiveM = -Infinity;
  const lowPointVis = pointVisibilityM !== null && pointVisibilityM < 2_000;

  for (let i = 0; i < LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE; i++) {
    const col = i % LIFT_SAMPLE_SIDE;
    const row = Math.floor(i / LIFT_SAMPLE_SIDE);
    const u01 = col / (LIFT_SAMPLE_SIDE - 1);
    const v01 = row / (LIFT_SAMPLE_SIDE - 1);
    const eastM = (u01 * 2 - 1) * SNOWGLOBE_RADIUS_M;
    const northM = (v01 * 2 - 1) * SNOWGLOBE_RADIUS_M;
    const cellGndM = terrain.elevAt(eastM, northM);
    const locTotal = spatialWind ? bilerpGrid(spatialWind.coverTotal, WIND_GRID_SIDE, u01, v01) : fallbackCoverTotal;
    const capTotal = locTotal > 0 ? locTotal : 1;
    const locLow = hasLowLayer ? coverLow8[i]! : Math.min(capTotal, profileLowFallback);
    const locRawLcl = rawLclMask8[i]! > 0.5 ? rawLcl8[i]! : 0;
    const locSupLcl = supCloudMask8[i]! > 0.5 ? supportedLcl8[i]! : 0;
    const sup = support8[i]!;
    const locMid = hasMidLayer
      ? (spatialWind ? bilerpGrid(spatialWind.coverMid, WIND_GRID_SIDE, u01, v01) : fallbackCoverMid)
      : Math.min(capTotal, profileMidFallback);
    const locHigh = hasHighLayer
      ? (spatialWind ? bilerpGrid(spatialWind.coverHigh, WIND_GRID_SIDE, u01, v01) : fallbackCoverHigh)
      : Math.min(capTotal, profileHighFallback);
    const locT = spatialWind ? bilerpGrid(spatialWind.tempC, WIND_GRID_SIDE, u01, v01) : fallbackTempC;
    const locTd = spatialWind ? bilerpGrid(spatialWind.dewC, WIND_GRID_SIDE, u01, v01) : fallbackDewC;
    const dSpread = locT !== null && locTd !== null && Number.isFinite(locT) && Number.isFinite(locTd)
      ? Math.max(0, locT - locTd)
      : 99;

    const hasFog = (dSpread <= 2.0 && (locLow >= 0.14 || lowPointVis))
      || (locLow >= 0.45 && locRawLcl > 40 && locRawLcl - cellGndM <= 180);
    if (hasFog) {
      const fTop = locRawLcl > 40 && locRawLcl - cellGndM <= 360
        ? Math.max(terrain.minElevM + 180, locRawLcl + 120)
        : terrain.minElevM + 320;
      lowestActiveM = Math.min(lowestActiveM, terrain.minElevM);
      highestActiveM = Math.max(highestActiveM, fTop + 90);
    }

    const hasCu = (sup & CLOUD_SUPPORT_MASK) !== 0 && locSupLcl > 80;
    if (hasCu) {
      const cBase = locSupLcl;
      const isCellOd = (sup & SUPPORT_OVERDEVELOPED) !== 0;
      const cTop = cBase + (isCellOd ? 1850 : 650 + locLow * 950) * 1.25;
      lowestActiveM = Math.min(lowestActiveM, cBase - 70);
      highestActiveM = Math.max(highestActiveM, cTop + 90);
    } else if (!hasFog && locLow >= 0.35) {
      const sBase = locRawLcl > 40
        ? Math.max(cellGndM + 220, Math.min(cellGndM + 1700, locRawLcl))
        : (bestLowRh >= 78 ? Math.max(cellGndM + 240, lowMoistAltM - 140) : cellGndM + 650);
      const sTop = sBase + 260 + locLow * 420;
      lowestActiveM = Math.min(lowestActiveM, sBase - 50);
      highestActiveM = Math.max(highestActiveM, sTop + 80);
    }

    if (locMid >= 0.20) {
      lowestActiveM = Math.min(lowestActiveM, midPeakAltM - 300);
      highestActiveM = Math.max(highestActiveM, midPeakAltM + 480);
    }
    if (locHigh >= 0.20) {
      const cirTop = Math.max(highestActiveM > 0 ? highestActiveM + 750 : 0, terrain.maxElevM + 3400);
      lowestActiveM = Math.min(lowestActiveM, cirTop - 420);
      highestActiveM = Math.max(highestActiveM, cirTop);
    }
  }

  const cloudMinAltM = Number.isFinite(lowestActiveM)
    ? Math.max(0, lowestActiveM - 25)
    : Math.max(0, terrain.minElevM);
  const cloudMaxAltM = Number.isFinite(highestActiveM)
    ? Math.max(cloudMinAltM + 580, Math.min(terrain.maxElevM + 5200, highestActiveM + 90))
    : Math.max(cloudMinAltM + 800, maxLiftM + 600);

  const [upperU, upperV] = windAtHeight(levels, cloudMaxAltM - 200);
  const upperSpd = Math.hypot(upperU, upperV) || 1;
  const cirDirX = upperU / upperSpd, cirDirZ = upperV / upperSpd;

  const cloudVolume = new Uint8Array(CLOUD_VOL_XZ * CLOUD_VOL_XZ * CLOUD_VOL_Y * 2);
  let nonZeroVoxels = 0;

  for (let iz = 0; iz < CLOUD_VOL_XZ; iz++) {
    const v01 = iz / (CLOUD_VOL_XZ - 1);
    const northM = (v01 * 2 - 1) * SNOWGLOBE_RADIUS_M;
    for (let ix = 0; ix < CLOUD_VOL_XZ; ix++) {
      const u01 = ix / (CLOUD_VOL_XZ - 1);
      const eastM = (u01 * 2 - 1) * SNOWGLOBE_RADIUS_M;
      const radial = Math.hypot(eastM, northM) / SNOWGLOBE_RADIUS_M;
      if (radial > 0.97) continue;

      const groundM = terrain.elevAt(eastM, northM);
      const ridgeBias = Math.max(0, Math.min(1, (groundM - terrain.minElevM) / elevRange));
      const rawMask = bilerpGrid(rawLclMask8, LIFT_SAMPLE_SIDE, u01, v01);
      const supMask = bilerpGrid(supCloudMask8, LIFT_SAMPLE_SIDE, u01, v01);
      const localRawLclM = rawMask >= 0.5 ? bilerpGrid(rawLcl8, LIFT_SAMPLE_SIDE, u01, v01) : 0;
      const localSupLclM = supMask >= 0.5 ? bilerpGrid(supportedLcl8, LIFT_SAMPLE_SIDE, u01, v01) : 0;
      const localTotal = spatialWind ? bilerpGrid(spatialWind.coverTotal, WIND_GRID_SIDE, u01, v01) : fallbackCoverTotal;
      const capTotal = localTotal > 0 ? localTotal : 1;
      const localLow = hasLowLayer
        ? bilerpGrid(coverLow8, LIFT_SAMPLE_SIDE, u01, v01)
        : Math.min(capTotal, profileLowFallback);
      const localClimb = bilerpGrid(climb8, LIFT_SAMPLE_SIDE, u01, v01);
      const localMid = hasMidLayer
        ? (spatialWind ? bilerpGrid(spatialWind.coverMid, WIND_GRID_SIDE, u01, v01) : fallbackCoverMid)
        : Math.min(capTotal, profileMidFallback);
      const localHigh = hasHighLayer
        ? (spatialWind ? bilerpGrid(spatialWind.coverHigh, WIND_GRID_SIDE, u01, v01) : fallbackCoverHigh)
        : Math.min(capTotal, profileHighFallback);
      const localT = spatialWind ? bilerpGrid(spatialWind.tempC, WIND_GRID_SIDE, u01, v01) : fallbackTempC;
      const localTd = spatialWind ? bilerpGrid(spatialWind.dewC, WIND_GRID_SIDE, u01, v01) : fallbackDewC;
      const dewSpread = localT !== null && localTd !== null && Number.isFinite(localT) && Number.isFinite(localTd)
        ? Math.max(0, localT - localTd)
        : 99;

      const nearX = Math.min(LIFT_SAMPLE_SIDE - 1, Math.round(u01 * (LIFT_SAMPLE_SIDE - 1)));
      const nearY = Math.min(LIFT_SAMPLE_SIDE - 1, Math.round(v01 * (LIFT_SAMPLE_SIDE - 1)));
      const sup = support8[nearY * LIFT_SAMPLE_SIDE + nearX]!;
      const isOd = (sup & SUPPORT_OVERDEVELOPED) !== 0;

      // 1. Valley fog & saturated low stratus (near-surface saturation or LCL <= 180 m AGL)
      const visCorrob = lowPointVis && dewSpread <= 2.0
        ? Math.max(0.45, Math.min(0.92, 1 - (pointVisibilityM ?? 2000) / 2200))
        : 0;
      const spreadFog = dewSpread <= 2.0 && localLow >= 0.14
        ? Math.min(0.95, (1 - dewSpread / 2.3) * Math.max(0.55, localLow * 1.15))
        : 0;
      const lowDeckFog = localLow >= 0.45 && localRawLclM > 40 && localRawLclM - groundM <= 180
        ? Math.min(0.92, localLow)
        : 0;
      const fogStrength = Math.max(visCorrob, spreadFog, lowDeckFog);
      const fogTopM = localRawLclM > 40 && localRawLclM - groundM <= 360
        ? Math.max(terrain.minElevM + 180, localRawLclM + 115)
        : terrain.minElevM + 310;

      // 2. Convective Cumulus & Congestus (gated on CLOUD_SUPPORT_MASK & diffused supported LCL mask)
      const cuActive = supMask >= 0.5 && localSupLclM > 80;
      const cuBaseM = cuActive ? localSupLclM : groundM + 4000;
      const cuCover = cuActive
        ? Math.min(0.95, Math.max(localLow, isOd ? 0.66 : 0.34))
        : 0;
      const ridgeTrigger = ridgeBias * 0.07 + Math.min(0.08, localClimb * 0.025);
      const footRadius = Math.min(0.76, 0.24 + 0.50 * Math.pow(cuCover, 0.58) + ridgeTrigger);
      const cluster = cumulusClusterField(u01 * 8.8 + 1.4, v01 * 8.8 + 2.9, footRadius);
      const overcastBridge = cuCover > 0.84 ? ((cuCover - 0.84) / 0.16) * 0.62 : 0;
      const cellEnv = Math.max(cluster.envelope, overcastBridge);
      const baseDepthM = isOd ? 1550 : 620 + cuCover * 720;
      const cuTopM = cuActive ? cuBaseM + baseDepthM * cluster.turretScale : 0;

      // 2b. Non-convective stratus / stratocumulus deck (overcast or frontal rain without thermal lift)
      const stratusActive = !cuActive && fogStrength <= 0.12 && localLow >= 0.35;
      const stratusBaseM = localRawLclM > 40
        ? Math.max(groundM + 220, Math.min(groundM + 1700, localRawLclM))
        : (bestLowRh >= 78 ? Math.max(groundM + 240, lowMoistAltM - 140) : groundM + 650);
      const stratusTopM = stratusActive ? stratusBaseM + 260 + localLow * 420 : 0;
      const lowCloudTopM = cuActive ? cuTopM : stratusTopM;

      // 3. Mid-level Altocumulus deck
      const midDistinct = localMid >= 0.20 && (!cuActive || Math.abs(midPeakAltM - cuBaseM) > 650) && (!stratusActive || midPeakAltM > stratusTopM + 260);
      const midBaseM = lowCloudTopM > 0 ? Math.max(lowCloudTopM + 260, midPeakAltM - 210) : midPeakAltM - 210;
      const midTopM = midBaseM + 340 + localMid * 260;

      // 4. High wind-streaked Cirrus veil
      const cirrusActive = localHigh >= 0.20 && cloudMaxAltM > lowCloudTopM + 380;
      const cirrusBaseM = cloudMaxAltM - 300;

      const rimFade = radial > 0.82 ? Math.max(0, (0.97 - radial) / 0.15) : 1;

      for (let iy = 0; iy < CLOUD_VOL_Y; iy++) {
        const altM = cloudMinAltM + (iy / (CLOUD_VOL_Y - 1)) * (cloudMaxAltM - cloudMinAltM);
        if (altM < groundM - 12) continue;

        let bestD = 0;
        let bestRegime = 0.38;

        if (fogStrength > 0.10 && groundM < fogTopM - 18 && altM <= fogTopM + 45) {
          const ripple = (valueNoise3(u01 * 6.5 + 3.2, 0.5, v01 * 6.5 + 8.1) - 0.5) * 48;
          const lidM = fogTopM + ripple;
          if (altM <= lidM && groundM < lidM - 14) {
            const topSoft = Math.max(0, Math.min(1, (lidM - altM) / 68));
            const patchNoise = fbm3(u01 * 4.2 + 1.1, (altM - cloudMinAltM) / 260, v01 * 4.2 + 2.7);
            const patchMask = fogStrength >= 0.44
              ? 0.82 + 0.18 * patchNoise
              : Math.max(0, Math.min(1, (patchNoise - (0.58 - fogStrength * 0.72)) * 3.4));
            const dFog = Math.min(1, fogStrength * topSoft * patchMask * 1.28);
            if (dFog > bestD) {
              bestD = dFog;
              bestRegime = 0.08;
            }
          }
        }

        if (cuActive && cuCover > 0.03 && cellEnv > 0.04 && altM >= cuBaseM - 8 && altM <= cuTopM) {
          const hNorm = Math.max(0, (altM - cuBaseM) / Math.max(110, cuTopM - cuBaseM));
          const flatBase = Math.max(0, Math.min(1, (altM - (cuBaseM - 6)) / 24));
          const taper = Math.max(0.22, 1 - hNorm * (isOd ? 0.44 : 0.58));
          const billow = fbm3(u01 * 10.5 + 2.1, hNorm * 2.8 + 1.3, v01 * 10.5 + 4.7);
          const coreDensity = cellEnv * taper * (0.62 + 0.56 * billow);
          if (coreDensity > 0.24) {
            const domeCap = Math.max(0, Math.min(1, (1 - hNorm) / 0.20));
            const dCu = Math.min(1, ((coreDensity - 0.24) / 0.52) * flatBase * domeCap * 1.22);
            if (dCu > bestD) {
              bestD = dCu;
              bestRegime = isOd ? 0.62 : 0.38;
            }
          }
        } else if (stratusActive && altM >= stratusBaseM - 10 && altM <= stratusTopM) {
          const sh = Math.max(0, Math.min(1, (altM - stratusBaseM) / Math.max(90, stratusTopM - stratusBaseM)));
          const slab = Math.sin(sh * Math.PI);
          const sheet = fbm3(u01 * 6.4 + 3.7, sh * 1.5 + 2.2, v01 * 6.4 + 5.1);
          const sThresh = Math.max(0.08, 0.66 - localLow * 0.54);
          if (sheet > sThresh) {
            const dSt = Math.min(1, ((sheet - sThresh) / (1 - sThresh)) * slab * (0.72 + localLow * 0.36));
            if (dSt > bestD) {
              bestD = dSt;
              bestRegime = 0.62;
            }
          }
        }

        if (midDistinct && altM >= midBaseM && altM <= midTopM) {
          const mh = (altM - midBaseM) / Math.max(80, midTopM - midBaseM);
          const slab = Math.sin(Math.max(0, Math.min(1, mh)) * Math.PI);
          const mack = fbm3(u01 * 8.2 + 9.4, mh * 1.6 + 4.2, v01 * 8.2 + 6.1);
          const mThresh = 0.72 - localMid * 0.46;
          if (mack > mThresh) {
            const dMid = ((mack - mThresh) / (1 - mThresh)) * slab * 0.88;
            if (dMid > bestD) {
              bestD = dMid;
              bestRegime = 0.74;
            }
          }
        }

        if (cirrusActive && altM >= cirrusBaseM) {
          const ch = (altM - cirrusBaseM) / Math.max(60, cloudMaxAltM - cirrusBaseM);
          const veil = Math.sin(Math.max(0, Math.min(1, ch)) * Math.PI);
          const along = u01 * cirDirX + v01 * cirDirZ;
          const across = -u01 * cirDirZ + v01 * cirDirX;
          const streak = fbm3(along * 2.8 + 4.1, ch * 1.4 + 8.3, across * 11.5 + 1.9);
          const cThresh = 0.70 - localHigh * 0.38;
          if (streak > cThresh) {
            const dCir = ((streak - cThresh) / (1 - cThresh)) * veil * 0.64;
            if (dCir > bestD) {
              bestD = dCir;
              bestRegime = 0.94;
            }
          }
        }

        bestD *= rimFade;
        if (bestD > 0.018) {
          const voxelOffset = (ix + iz * CLOUD_VOL_XZ + iy * CLOUD_VOL_XZ * CLOUD_VOL_XZ) * 2;
          cloudVolume[voxelOffset] = Math.max(1, Math.min(255, Math.round(Math.min(1, bestD) * 255)));
          cloudVolume[voxelOffset + 1] = Math.round(bestRegime * 255);
          nonZeroVoxels++;
        }
      }
    }
  }

  if (nonZeroVoxels > 40) {
    const rowScratch = new Uint8Array(CLOUD_VOL_XZ);
    const sliceStride = CLOUD_VOL_XZ * CLOUD_VOL_XZ;
    for (let iy = 0; iy < CLOUD_VOL_Y; iy++) {
      const yBase = iy * sliceStride;
      for (let iz = 0; iz < CLOUD_VOL_XZ; iz++) {
        const zBase = yBase + iz * CLOUD_VOL_XZ;
        for (let ix = 0; ix < CLOUD_VOL_XZ; ix++) {
          const a = cloudVolume[(zBase + Math.max(0, ix - 1)) * 2]!;
          const b = cloudVolume[(zBase + ix) * 2]!;
          const c = cloudVolume[(zBase + Math.min(CLOUD_VOL_XZ - 1, ix + 1)) * 2]!;
          rowScratch[ix] = (a + (b << 1) + c + 2) >> 2;
        }
        for (let ix = 0; ix < CLOUD_VOL_XZ; ix++) cloudVolume[(zBase + ix) * 2] = rowScratch[ix]!;
      }
      for (let ix = 0; ix < CLOUD_VOL_XZ; ix++) {
        for (let iz = 0; iz < CLOUD_VOL_XZ; iz++) {
          const a = cloudVolume[(yBase + Math.max(0, iz - 1) * CLOUD_VOL_XZ + ix) * 2]!;
          const b = cloudVolume[(yBase + iz * CLOUD_VOL_XZ + ix) * 2]!;
          const c = cloudVolume[(yBase + Math.min(CLOUD_VOL_XZ - 1, iz + 1) * CLOUD_VOL_XZ + ix) * 2]!;
          rowScratch[iz] = (a + (b << 1) + c + 2) >> 2;
        }
        for (let iz = 0; iz < CLOUD_VOL_XZ; iz++) cloudVolume[(yBase + iz * CLOUD_VOL_XZ + ix) * 2] = rowScratch[iz]!;
      }
    }
  }

  const centerMask = bilerpGrid(mask8, LIFT_SAMPLE_SIDE, 0.5, 0.5);
  const centerLift = centerMask > 0.4 ? bilerpGrid(lift8, LIFT_SAMPLE_SIDE, 0.5, 0.5) : null;
  const centerDryLift = centerMask > 0.4 ? bilerpGrid(dryLift8, LIFT_SAMPLE_SIDE, 0.5, 0.5) : null;
  const centerSupMask = bilerpGrid(supCloudMask8, LIFT_SAMPLE_SIDE, 0.5, 0.5);
  const rawCenterSupLcl = centerSupMask >= 0.5
    ? bilerpGrid(supportedLcl8, LIFT_SAMPLE_SIDE, 0.5, 0.5)
    : 0;
  const centerLcl = rawCenterSupLcl > 40 ? rawCenterSupLcl : null;
  const rawCenterWStar = bilerpGrid(climb8, LIFT_SAMPLE_SIDE, 0.5, 0.5);
  const centerClimb = centerMask > 0.4 && rawCenterWStar > 0.02
    ? cappedPeakNetClimbMps(
      rawCenterWStar,
      centerDryLift,
      centerDryLift !== null ? Math.max(0, centerDryLift - terrain.centerElevM) : null,
      centerLcl
    )
    : null;

  return {
    frameId,
    validMs,
    spatialReady: batch !== null,
    hasForecastData: anyValidSample || Boolean(effSpatialWind?.windValid) || levels.length > 0,
    liftMsl64,
    dryLiftMsl64,
    liftMask64,
    climb64,
    cappedClimb64,
    lclMsl64,
    cloudVolume,
    cloudMinAltM,
    cloudMaxAltM,
    hasClouds: nonZeroVoxels > 40,
    centerLiftMslM: centerLift,
    centerDryLiftMslM: centerDryLift,
    centerLclMslM: centerLcl,
    centerClimbMps: centerClimb,
    levels,
    profileGaps,
    profileTerrainM,
    profileSfcTempC,
    surfacePressureHpa,
    spatialWind: effSpatialWind
  };
}

function buildGridPoints(terrain: SnowglobeTerrain, side: number): GeoPoint[] {
  const pts: GeoPoint[] = [];
  for (let row = 0; row < side; row++) {
    const northM = ((row / (side - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M;
    for (let col = 0; col < side; col++) {
      const eastM = ((col / (side - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M;
      const g = localToLatLon(terrain.center, terrain.metresPerLon, eastM, northM);
      pts.push({ lat: Math.round(g.lat * 1e4) / 1e4, lon: Math.round(g.lon * 1e4) / 1e4 });
    }
  }
  return pts;
}

/** Loads daylight 3D spatial frames through `ApiClient` (`samples` & `profile`), skipping speculative warming on constrained links. */
export async function loadSnowglobeDayFrames(options: {
  readonly api: ForecastApiSeam;
  readonly build: PinnedBuild;
  readonly terrain: SnowglobeTerrain;
  readonly daylight: ReadonlyArray<Pick<DaylightFrameInfo, 'id' | 'validMs'>>;
  readonly priorityFrameId: string;
  readonly pointSeries?: PointSeries | null | undefined;
  readonly isCached?: (frameId: string) => boolean;
  readonly signal: AbortSignal;
  readonly onFrame: (frame: SnowglobeFrameData) => void;
}): Promise<void> {
  const { api, build, terrain, daylight, priorityFrameId, pointSeries, isCached, signal, onFrame } = options;
  if (!daylight.length) return;

  const available = new Set<LayerId>(build.manifest.layers);
  const liftLayers: readonly LayerId[] = (['usable-lift-msl', 'thermal-velocity', 'surface-lcl-msl', 'cloud-cover-low'] as const)
    .filter(id => available.has(id));
  const mesoLayers: readonly LayerId[] = ([
    'wind-10m-u', 'wind-10m-v', 'wind-gust-10m', 'bl-mean-wind-u', 'bl-mean-wind-v',
    'cloud-cover-total', 'cloud-cover-mid', 'cloud-cover-high', 'sfc-temp-c', 'sfc-dewpoint-c'
  ] as const).filter(id => available.has(id));
  const hasGustLayer = available.has('wind-gust-10m');
  const hasMidLayer = available.has('cloud-cover-mid');
  const hasHighLayer = available.has('cloud-cover-high');

  const samplePoints64 = buildGridPoints(terrain, LIFT_SAMPLE_SIDE);
  const mesoPoints16 = buildGridPoints(terrain, WIND_GRID_SIDE);

  const profileByFrame = new Map<string, PointFrame>();
  if (pointSeries?.frames) {
    for (const f of pointSeries.frames) profileByFrame.set(f.id, f);
  }

  const nativeSurface = build.manifest.surfaces.find(s => s.kind === 'native' && s.profiles);
  const profileProbeLayer = nativeSurface?.layers.includes('sfc-temp-c')
    ? 'sfc-temp-c'
    : nativeSurface?.layers[0];
  const centerProfileFrames = new Set<string>();
  const isOffline = online.peek() === false;
  const canReadProfiles = !isOffline || Boolean(build.fromDevice);
  const canReadSamples = !isOffline;
  const isConstrained = isOffline || constrainedNetwork();

  const first = daylight.find(d => d.id === priorityFrameId) ?? daylight[0]!;
  const rest = isConstrained
    ? []
    : daylight
      .filter(d => d.id !== first.id && !isCached?.(d.id))
      .sort((a, b) => Math.abs(a.validMs - first.validMs) - Math.abs(b.validMs - first.validMs))
      .slice(0, MAX_WARM_DAYLIGHT_FRAMES);
  const orderedFrames = [first, ...rest];

  const missingProfiles = profileProbeLayer
    ? orderedFrames.map(d => d.id).filter(id => !profileByFrame.get(id)?.profile?.levels?.length)
    : [];

  const batchesByFrame = new Map<string, { readonly info: Pick<DaylightFrameInfo, 'id' | 'validMs'>; readonly batch: MultiPointSampleResponse | null }>();
  const emittedWithoutProfile = new Set<string>();
  const windByFrame = new Map<string, SpatialWindGrid>();

  const rebuildIfProfileArrived = (fid: string) => {
    if (signal.aborted || !emittedWithoutProfile.has(fid)) return;
    const pf = profileByFrame.get(fid);
    const saved = batchesByFrame.get(fid);
    if (!pf?.profile?.levels?.length || !saved) return;
    emittedWithoutProfile.delete(fid);
    const updated = buildSnowglobeFrameData(
      saved.info.id,
      saved.info.validMs,
      terrain,
      saved.batch,
      pf,
      windByFrame.get(fid) ?? null,
      centerProfileFrames.has(fid)
    );
    onFrame(updated);
  };

  const fetchProfilesPromise = (async () => {
    if (!profileProbeLayer || !missingProfiles.length || !canReadProfiles) return;
    for (let i = 0; i < missingProfiles.length; i += 6) {
      if (signal.aborted) return;
      const slice = missingProfiles.slice(i, i + 6);
      const res = await api.profile(build, {
        lat: terrain.center.lat,
        lon: terrain.center.lon,
        frames: slice,
        layers: [profileProbeLayer],
        signal,
        priority: i === 0 ? 'foreground' : 'background'
      }).catch(() => null);
      if (res?.frames) {
        for (const f of res.frames) {
          centerProfileFrames.add(f.id);
          profileByFrame.set(f.id, f);
          rebuildIfProfileArrived(f.id);
        }
      }
    }
  })();

  const fetchMesoBatch = async (frameIds: readonly string[], priority: 'foreground' | 'background') => {
    if (!mesoLayers.length || !frameIds.length || signal.aborted || !canReadSamples) return;
    const res = await api.samples(build, {
      points: mesoPoints16,
      frames: frameIds,
      layers: mesoLayers,
      signal,
      priority
    }).catch(() => null);
    if (!res) return;
    for (const fid of frameIds) {
      const n = WIND_GRID_SIDE * WIND_GRID_SIDE;
      const u10 = new Float32Array(n).fill(NaN), v10 = new Float32Array(n).fill(NaN);
      const gust10 = new Float32Array(n).fill(NaN);
      const uBl = new Float32Array(n).fill(NaN), vBl = new Float32Array(n).fill(NaN);
      const coverTotal = new Float32Array(n), coverMid = new Float32Array(n), coverHigh = new Float32Array(n);
      const tempC = new Float32Array(n).fill(NaN), dewC = new Float32Array(n).fill(NaN);
      let validCount = 0;
      for (let p = 0; p < n; p++) {
        const frame = res.points[p]?.sample.frames.find(fr => fr.id === fid);
        const u0 = validLayerValue(frame?.layers['wind-10m-u']);
        const v0 = validLayerValue(frame?.layers['wind-10m-v']);
        const g0 = validLayerValue(frame?.layers['wind-gust-10m']);
        const rawUb = validLayerValue(frame?.layers['bl-mean-wind-u']);
        const rawVb = validLayerValue(frame?.layers['bl-mean-wind-v']);
        const ub = rawUb ?? u0;
        const vb = rawVb ?? v0;
        if (u0 !== null && v0 !== null) {
          u10[p] = u0;
          v10[p] = v0;
          validCount++;
        }
        if (g0 !== null && g0 >= 0) gust10[p] = g0;
        if (ub !== null && vb !== null) {
          uBl[p] = ub;
          vBl[p] = vb;
        }
        coverTotal[p] = normCover(validLayerValue(frame?.layers['cloud-cover-total']));
        coverMid[p] = normCover(validLayerValue(frame?.layers['cloud-cover-mid']));
        coverHigh[p] = normCover(validLayerValue(frame?.layers['cloud-cover-high']));
        const tVal = validLayerValue(frame?.layers['sfc-temp-c']);
        const tdVal = validLayerValue(frame?.layers['sfc-dewpoint-c']);
        tempC[p] = tVal ?? NaN;
        dewC[p] = tdVal ?? NaN;
      }
      if (validCount === n) {
        for (let p = 0; p < n; p++) {
          if (!Number.isFinite(uBl[p]!)) { uBl[p] = u10[p]!; vBl[p] = v10[p]!; }
        }
      }
      windByFrame.set(fid, {
        windValid: validCount === n,
        u10,
        v10,
        gust10,
        hasGustLayer,
        uBl,
        vBl,
        coverTotal,
        coverMid,
        coverHigh,
        hasMidLayer,
        hasHighLayer,
        tempC,
        dewC
      });
    }
  };

  const fetchOneSpatialFrame = async (
    info: Pick<DaylightFrameInfo, 'id' | 'validMs'>,
    priority: 'foreground' | 'background'
  ): Promise<SnowglobeFrameData | null> => {
    const batch = liftLayers.length && canReadSamples
      ? await api.samples(build, {
        points: samplePoints64,
        frames: [info.id],
        layers: liftLayers,
        signal,
        priority
      }).catch(() => null)
      : null;
    if (signal.aborted) return null;
    if (priority === 'background') {
      await new Promise<void>(r => setTimeout(r, 0));
      if (signal.aborted) return null;
    }
    batchesByFrame.set(info.id, { info, batch });
    const pf = profileByFrame.get(info.id);
    if (!pf?.profile?.levels?.length) emittedWithoutProfile.add(info.id);
    return buildSnowglobeFrameData(
      info.id,
      info.validMs,
      terrain,
      batch,
      pf,
      windByFrame.get(info.id) ?? null,
      centerProfileFrames.has(info.id)
    );
  };

  await Promise.all([
    fetchMesoBatch([first.id], 'foreground'),
    Promise.race([fetchProfilesPromise, new Promise<void>(r => setTimeout(r, 320))])
  ]);
  if (signal.aborted) return;

  const firstData = await fetchOneSpatialFrame(first, 'foreground');
  if (signal.aborted) return;
  if (firstData) onFrame(firstData);

  if (isConstrained || !rest.length) {
    await fetchProfilesPromise;
    return;
  }

  const maxValues = build.manifest.descriptors.maxSampleValues ?? 256;
  const maxFramesPerMesoCall = mesoLayers.length > 0
    ? Math.max(1, Math.floor(maxValues / (WIND_GRID_SIDE * WIND_GRID_SIDE * mesoLayers.length)))
    : 2;

  let cursor = 0;
  const worker = async () => {
    while (cursor < rest.length && !signal.aborted) {
      const start = cursor;
      cursor += maxFramesPerMesoCall;
      const slice = rest.slice(start, start + maxFramesPerMesoCall);
      await fetchMesoBatch(slice.map(d => d.id), 'background');
      for (const info of slice) {
        if (signal.aborted) return;
        const data = await fetchOneSpatialFrame(info, 'background');
        if (!signal.aborted && data) onFrame(data);
      }
    }
  };
  await Promise.all([worker(), worker()]);
  await fetchProfilesPromise;
}
