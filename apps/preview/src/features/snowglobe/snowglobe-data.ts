import {
  zoneDateKey,
  type ApiClient,
  type GeoPoint,
  type PinnedBuild,
  type PointFrame,
  type PointSeries
} from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import type { MultiPointSampleResponse } from '@av/contracts/point-products';
import { peakNetClimbMps } from '@av/contracts/units';
import { solarPosition } from '@av/solar';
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
/** High-definition 3D volumetric cloud `RG8` texture dimensions (`96 x 96 x 56`, `R = density`, `G = regime`). */
export const CLOUD_VOL_XZ = 96;
export const CLOUD_VOL_Y = 56;

const DEG_TO_RAD = Math.PI / 180;
const SUPPORT_CUMULUS = 32;
const SUPPORT_OVERDEVELOPED = 64;
const SUPPORT_CLOUD_CAPPED = 128;

export type ForecastApiSeam = Pick<ApiClient, 'samples' | 'profile'>;

export interface VerticalWindLevel {
  readonly heightM: number;
  readonly u: number;
  readonly v: number;
  readonly w: number;
  readonly rh: number;
}

export interface SpatialWindGrid {
  readonly u10: Float32Array;
  readonly v10: Float32Array;
  readonly uBl: Float32Array;
  readonly vBl: Float32Array;
  readonly coverMid: Float32Array;
  readonly coverHigh: Float32Array;
  readonly tempC: Float32Array;
  readonly dewC: Float32Array;
}

export interface SnowglobeFrameData {
  readonly frameId: string;
  readonly validMs: number;
  readonly spatialReady: boolean;
  readonly liftMsl64: Float32Array;
  readonly liftMask64: Float32Array;
  readonly climb64: Float32Array;
  /** `64 x 64 x 44 x 2` `RG8` (`Uint8Array`) 3D cloud volume: `R` = density, `G` = regime (`fog/cu/od/cirrus`). */
  readonly cloudVolume: Uint8Array;
  readonly cloudMinAltM: number;
  readonly cloudMaxAltM: number;
  readonly hasClouds: boolean;
  readonly centerLiftMslM: number | null;
  readonly centerLclMslM: number | null;
  readonly centerWStarMps: number | null;
  readonly centerClimbMps: number | null;
  readonly centerCloudCapped: boolean;
  readonly levels: readonly VerticalWindLevel[];
  readonly spatialWind: SpatialWindGrid | null;
  readonly wind50U: number;
  readonly wind50V: number;
}

interface DaylightFrameInfo {
  readonly id: string;
  readonly validTime: string;
  readonly validMs: number;
  readonly sunElevationDeg: number;
  readonly sunAzimuthDeg: number;
}

/** Daylight frames (`sunElevationDeg > -3`) for the local day containing `anchorMs`. */
export function resolveDaylightFrames(
  build: PinnedBuild,
  at: GeoPoint,
  anchorMs: number | null,
  timeZone: string
): readonly DaylightFrameInfo[] {
  const frames = build.manifest.frames;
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
  const es = Math.exp((17.625 * tempC) / (243.04 + tempC));
  const e = Math.exp((17.625 * dewC) / (243.04 + dewC));
  return Math.max(0, Math.min(100, (e / es) * 100));
}

function omegaToVerticalMps(omegaPaS: number | null, pressureHpa: number | null, tempC: number | null): number {
  if (omegaPaS === null || !Number.isFinite(omegaPaS)) return 0;
  const pPa = (pressureHpa !== null && pressureHpa > 50 ? pressureHpa : 850) * 100;
  const tK = (tempC !== null && Number.isFinite(tempC) ? tempC : 8) + 273.15;
  const rho = pPa / (287.05 * tK);
  return Math.max(-6, Math.min(6, -omegaPaS / (rho * 9.80665)));
}

function extractLevels(frame: PointFrame | undefined, fallbackGroundM: number): VerticalWindLevel[] {
  const raw = frame?.profile?.levels;
  const out: VerticalWindLevel[] = [];
  if (raw?.length) {
    for (const lv of raw) {
      if (lv.heightM === null || lv.uWindMps === null || lv.vWindMps === null) continue;
      out.push({
        heightM: lv.heightM,
        u: lv.uWindMps,
        v: lv.vWindMps,
        w: omegaToVerticalMps(lv.omegaPaS, lv.pressureHpa, lv.temperatureC),
        rh: relativeHumidity(lv.temperatureC, lv.dewPointC)
      });
    }
  }
  if (!out.length && frame) {
    const u10 = frame.layers['wind-10m-u']?.value ?? null;
    const v10 = frame.layers['wind-10m-v']?.value ?? null;
    const uBl = frame.layers['bl-mean-wind-u']?.value ?? u10;
    const vBl = frame.layers['bl-mean-wind-v']?.value ?? v10;
    if (u10 !== null && v10 !== null) {
      out.push(
        { heightM: fallbackGroundM + 10, u: u10, v: v10, w: 0, rh: 45 },
        { heightM: fallbackGroundM + 800, u: uBl ?? u10, v: vBl ?? v10, w: 0, rh: 52 },
        { heightM: fallbackGroundM + 2200, u: (uBl ?? u10) * 1.15, v: (vBl ?? v10) * 1.15, w: 0, rh: 55 }
      );
    }
  }
  return out;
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
 * Multi-turret cellular Worley Cumulus cluster field (`7 x 7` thermal cells across the 24 km snowglobe).
 * Each thermal cell has a primary core plus two satellite cauliflower lobes so individual Cumulus clouds
 * have lumpy multi-turret silhouettes separated by clear blue-sky sink lanes.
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

      // Primary turret + 2 asymmetric cauliflower shoulder lobes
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

/**
 * Builds one frame's 3D canopy, multi-regime `RG8` volumetric cloud & valley-fog field, and wind field.
 * Regimes (`G` channel):
 * - `0.08` (`20`): Valley fog / inversion stratus sea (flat laminar top pooling in low valleys below ridges)
 * - `0.38` (`97`): Scattered / broken fair-weather Cumulus (flat dark LCL base + discrete cauliflower turrets)
 * - `0.68` (`173`): Deep Overdeveloped Congestus / mid-level Altocumulus deck
 * - `0.94` (`240`): High-altitude wind-streaked Cirrus veil
 */
export function buildSnowglobeFrameData(
  frameId: string,
  validMs: number,
  terrain: SnowglobeTerrain,
  batch: MultiPointSampleResponse | null,
  pointFrame: PointFrame | undefined,
  spatialWind: SpatialWindGrid | null
): SnowglobeFrameData {
  const lift8 = new Float32Array(LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE);
  const mask8 = new Float32Array(LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE);
  const lcl8 = new Float32Array(LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE);
  const coverLow8 = new Float32Array(LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE);
  const climb8 = new Float32Array(LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE);
  const support8 = new Uint16Array(LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE);

  const fallbackLift = pointFrame?.layers['usable-lift-msl'];
  const fallbackLcl = pointFrame?.layers['surface-lcl-msl'];
  const fallbackCoverLow = pointFrame?.layers['cloud-cover-low'];
  const fallbackClimb = pointFrame?.layers['thermal-velocity'];
  const fallbackCoverMid = normCover(pointFrame?.layers['cloud-cover-mid']?.value);
  const fallbackCoverHigh = normCover(pointFrame?.layers['cloud-cover-high']?.value);
  const fallbackTempC = pointFrame?.layers['sfc-temp-c']?.value ?? null;
  const fallbackDewC = pointFrame?.layers['sfc-dewpoint-c']?.value ?? null;
  const pointVisibilityM = pointFrame?.layers.visibility?.status === 'valid' ? pointFrame.layers.visibility.value : null;

  for (let i = 0; i < LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE; i++) {
    const ptLayers = batch?.points[i]?.sample.frames[0]?.layers;
    const liftCell = ptLayers?.['usable-lift-msl'] ?? fallbackLift;
    const lclCell = ptLayers?.['surface-lcl-msl'] ?? fallbackLcl;
    const covCell = ptLayers?.['cloud-cover-low'] ?? fallbackCoverLow;
    const clmCell = ptLayers?.['thermal-velocity'] ?? fallbackClimb;

    const liftValid = liftCell?.status === 'valid' && liftCell.value !== null && Number.isFinite(liftCell.value);
    mask8[i] = liftValid ? 1 : 0;
    lift8[i] = liftValid ? liftCell!.value! : terrain.centerElevM;
    support8[i] = liftCell?.support ?? 0;

    const lclValid = lclCell?.status === 'valid' && lclCell.value !== null && Number.isFinite(lclCell.value);
    lcl8[i] = lclValid ? lclCell!.value! : 0;
    coverLow8[i] = normCover(covCell?.status === 'valid' ? covCell.value : 0);

    const rawClm = clmCell?.status === 'valid' && clmCell.value !== null && Number.isFinite(clmCell.value) ? clmCell.value : 0;
    climb8[i] = Math.max(0, rawClm);
  }

  for (let pass = 0; pass < 4; pass++) {
    for (let y = 0; y < LIFT_SAMPLE_SIDE; y++) {
      for (let x = 0; x < LIFT_SAMPLE_SIDE; x++) {
        const idx = y * LIFT_SAMPLE_SIDE + x;
        if (mask8[idx]! > 0.5) continue;
        let sum = 0, count = 0;
        for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= LIFT_SAMPLE_SIDE || ny >= LIFT_SAMPLE_SIDE) continue;
          const nIdx = ny * LIFT_SAMPLE_SIDE + nx;
          if (mask8[nIdx]! > 0.5) { sum += lift8[nIdx]!; count++; }
        }
        if (count > 0) lift8[idx] = sum / count;
      }
    }
  }

  const liftMsl64 = new Float32Array(FIELD_TEX_SIDE * FIELD_TEX_SIDE);
  const liftMask64 = new Float32Array(FIELD_TEX_SIDE * FIELD_TEX_SIDE);
  const climb64 = new Float32Array(FIELD_TEX_SIDE * FIELD_TEX_SIDE);
  let maxLiftM = terrain.maxElevM + 800;

  for (let r = 0; r < FIELD_TEX_SIDE; r++) {
    const v = r / (FIELD_TEX_SIDE - 1);
    for (let c = 0; c < FIELD_TEX_SIDE; c++) {
      const u = c / (FIELD_TEX_SIDE - 1);
      const outIdx = r * FIELD_TEX_SIDE + c;
      const m = bilerpGrid(mask8, LIFT_SAMPLE_SIDE, u, v);
      const h = bilerpGrid(lift8, LIFT_SAMPLE_SIDE, u, v);
      liftMask64[outIdx] = m;
      liftMsl64[outIdx] = h;
      climb64[outIdx] = bilerpGrid(climb8, LIFT_SAMPLE_SIDE, u, v);
      if (m > 0.4 && h > maxLiftM) maxLiftM = h;
    }
  }

  const levels = extractLevels(pointFrame, terrain.centerElevM);
  let [wind50U, wind50V] = windAtHeight(levels, terrain.centerElevM + 50);
  if (wind50U === 0 && wind50V === 0 && spatialWind) {
    wind50U = bilerpGrid(spatialWind.u10, WIND_GRID_SIDE, 0.5, 0.5);
    wind50V = bilerpGrid(spatialWind.v10, WIND_GRID_SIDE, 0.5, 0.5);
  }

  const elevRange = Math.max(200, terrain.maxElevM - terrain.minElevM);

  // Mid-deck reference altitude: profile RH peak well above valley floor, or elevated altocumulus level
  let midPeakAltM = Math.max(terrain.maxElevM + 1350, 3100);
  let bestMidRh = 0;
  for (const lv of levels) {
    if (lv.heightM >= terrain.minElevM + 1200 && lv.heightM <= terrain.maxElevM + 4200 && lv.rh > bestMidRh) {
      bestMidRh = lv.rh;
      midPeakAltM = lv.heightM;
    }
  }

  // Tight vertical slab sizing around actually active cloud/fog regimes so all 56 vertical slices
  // concentrate right inside the active valley fog or Cumulus/Cirrus layers instead of empty sky!
  let lowestActiveM = Infinity;
  let highestActiveM = -Infinity;
  const visFogGlobal = pointVisibilityM !== null && pointVisibilityM < 8000
    ? Math.max(0.38, Math.min(0.96, 1 - pointVisibilityM / 8500))
    : 0;

  for (let i = 0; i < LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE; i++) {
    const u01 = (i % LIFT_SAMPLE_SIDE) / (LIFT_SAMPLE_SIDE - 1);
    const v01 = Math.floor(i / LIFT_SAMPLE_SIDE) / (LIFT_SAMPLE_SIDE - 1);
    const locLow = coverLow8[i]!;
    const locLcl = lcl8[i]!;
    const locLift = lift8[i]!;
    const locMask = mask8[i]!;
    const sup = support8[i]!;
    const locMid = spatialWind ? bilerpGrid(spatialWind.coverMid, WIND_GRID_SIDE, u01, v01) : fallbackCoverMid;
    const locHigh = spatialWind ? bilerpGrid(spatialWind.coverHigh, WIND_GRID_SIDE, u01, v01) : fallbackCoverHigh;
    const locT = spatialWind ? bilerpGrid(spatialWind.tempC, WIND_GRID_SIDE, u01, v01) : fallbackTempC;
    const locTd = spatialWind ? bilerpGrid(spatialWind.dewC, WIND_GRID_SIDE, u01, v01) : fallbackDewC;
    const dSpread = locT !== null && locTd !== null && Number.isFinite(locT) && Number.isFinite(locTd)
      ? Math.max(0, locT - locTd)
      : 99;

    const hasFog = visFogGlobal > 0.08
      || (dSpread <= 2.4 && locLow >= 0.14)
      || (locLow >= 0.28 && locLcl > 40 && locLcl < terrain.minElevM + elevRange * 0.76);
    if (hasFog) {
      const fTop = locLcl > 40
        ? Math.max(terrain.minElevM + 220, Math.min(locLcl + 180, terrain.minElevM + elevRange * 0.82))
        : terrain.minElevM + 340;
      lowestActiveM = Math.min(lowestActiveM, terrain.minElevM);
      highestActiveM = Math.max(highestActiveM, fTop + 90);
    }

    const lclCov = locLcl >= 2000 ? Math.max(locLow, locMid * 0.92) : locLow;
    const hasCu = (sup & (SUPPORT_CUMULUS | SUPPORT_OVERDEVELOPED | SUPPORT_CLOUD_CAPPED)) !== 0
      || (locMask > 0.35 && locLcl > 80 && locLift >= locLcl - 240)
      || (locMask > 0.35 && lclCov >= 0.08)
      || (locLow >= 0.25 && !hasFog);
    if (hasCu && lclCov >= 0.04) {
      const cBase = locLcl > 80 ? locLcl : Math.max(terrain.minElevM + 450, locLift);
      const isCellOd = (sup & SUPPORT_OVERDEVELOPED) !== 0;
      const cTop = cBase + (isCellOd ? 1850 : 650 + lclCov * 950) * 1.25;
      lowestActiveM = Math.min(lowestActiveM, cBase - 70);
      highestActiveM = Math.max(highestActiveM, cTop + 90);
    }

    if (locMid >= 0.20 && locLcl < 2100) {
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

  // Upper-level wind direction for orienting wispy cirrus streaks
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
      const localLiftM = bilerpGrid(lift8, LIFT_SAMPLE_SIDE, u01, v01);
      const localMask = bilerpGrid(mask8, LIFT_SAMPLE_SIDE, u01, v01);
      const localLclM = bilerpGrid(lcl8, LIFT_SAMPLE_SIDE, u01, v01);
      const localLow = bilerpGrid(coverLow8, LIFT_SAMPLE_SIDE, u01, v01);
      const localClimb = bilerpGrid(climb8, LIFT_SAMPLE_SIDE, u01, v01);
      const localMid = spatialWind ? bilerpGrid(spatialWind.coverMid, WIND_GRID_SIDE, u01, v01) : fallbackCoverMid;
      const localHigh = spatialWind ? bilerpGrid(spatialWind.coverHigh, WIND_GRID_SIDE, u01, v01) : fallbackCoverHigh;
      const localT = spatialWind ? bilerpGrid(spatialWind.tempC, WIND_GRID_SIDE, u01, v01) : fallbackTempC;
      const localTd = spatialWind ? bilerpGrid(spatialWind.dewC, WIND_GRID_SIDE, u01, v01) : fallbackDewC;
      const dewSpread = localT !== null && localTd !== null && Number.isFinite(localT) && Number.isFinite(localTd)
        ? Math.max(0, localT - localTd)
        : 99;

      const nearX = Math.min(LIFT_SAMPLE_SIDE - 1, Math.round(u01 * (LIFT_SAMPLE_SIDE - 1)));
      const nearY = Math.min(LIFT_SAMPLE_SIDE - 1, Math.round(v01 * (LIFT_SAMPLE_SIDE - 1)));
      const sup = support8[nearY * LIFT_SAMPLE_SIDE + nearX]!;
      const hasCuFlag = (sup & (SUPPORT_CUMULUS | SUPPORT_OVERDEVELOPED | SUPPORT_CLOUD_CAPPED)) !== 0;
      const isOd = (sup & SUPPORT_OVERDEVELOPED) !== 0;

      // High-altitude LCL (>= 2,000 m MSL, e.g. Rockies, Andes, Valle de Bravo) lives in WMO `cloud-cover-mid` (< 800 hPa)!
      const lclCover = localLclM >= 2000 ? Math.max(localLow, localMid * 0.92) : localLow;

      // 1. VALLEY FOG & LOW INVERSION STRATUS SEA
      const spreadFog = dewSpread <= 2.4 && (localLow >= 0.14 || visFogGlobal > 0)
        ? Math.min(0.95, (1 - dewSpread / 2.7) * Math.max(0.55, localLow * 1.15))
        : 0;
      // Low stratus / inversion cloud sea sitting in valley relief below mountain crests (e.g. Interlaken / Swiss Mittelland)
      const stratusSea = localLow >= 0.28 && localLclM > 40 && localLclM < terrain.minElevM + elevRange * 0.76
        ? Math.min(0.94, localLow * 1.08)
        : 0;
      const fogStrength = Math.max(visFogGlobal, spreadFog, stratusSea);
      const fogTopM = localLclM > 40
        ? Math.max(terrain.minElevM + 220, Math.min(localLclM + 175, terrain.minElevM + elevRange * 0.80))
        : terrain.minElevM + 330;

      // 2. DISCRETE SCULPTED CUMULUS & OVERDEVELOPED CONGESTUS TOWERS
      const nearLcl = localMask > 0.35 && localLclM > 80 && localLiftM >= localLclM - 240;
      const cuActive = hasCuFlag || nearLcl || (localMask > 0.35 && lclCover >= 0.08) || (localLow >= 0.25 && fogStrength < 0.35);
      const cuBaseM = localLclM > 80 ? localLclM : Math.max(groundM + 400, localLiftM);
      const cuCover = Math.min(0.95, Math.max(
        lclCover,
        isOd ? 0.66 : hasCuFlag ? 0.34 : nearLcl ? 0.22 : 0
      ));
      // Area-calibrated cellular footprint across the 30 km panorama (~3.4 km thermal cell spacing, >10 voxels per Cu cell)
      const ridgeTrigger = ridgeBias * 0.07 + Math.min(0.08, localClimb * 0.025);
      const footRadius = Math.min(0.76, 0.24 + 0.50 * Math.pow(cuCover, 0.58) + ridgeTrigger);
      const cluster = cumulusClusterField(u01 * 8.8 + 1.4, v01 * 8.8 + 2.9, footRadius);
      // Only overcast stratocumulus (`cuCover > 0.84`) bridges blue-sky lanes between discrete thermal cells
      const overcastBridge = cuCover > 0.84 ? ((cuCover - 0.84) / 0.16) * 0.62 : 0;
      const cellEnv = Math.max(cluster.envelope, overcastBridge);
      const baseDepthM = isOd ? 1550 : hasCuFlag ? 980 : 580 + cuCover * 780;
      const cuTopM = cuBaseM + baseDepthM * cluster.turretScale;

      // 3. SEPARATE MID-LEVEL ALTOCUMULUS DECK (only when distinct from convective LCL clouds)
      const midDistinct = localMid >= 0.20 && Math.abs(midPeakAltM - cuBaseM) > 700 && localLclM < 2100;
      const midBaseM = Math.max(cuTopM + 280, midPeakAltM - 210);
      const midTopM = midBaseM + 340 + localMid * 260;

      // 4. HIGH WIND-STREAKED CIRRUS VEIL
      const cirrusActive = localHigh >= 0.20 && cloudMaxAltM > cuTopM + 380;
      const cirrusBaseM = cloudMaxAltM - 300;

      const rimFade = radial > 0.82 ? Math.max(0, (0.97 - radial) / 0.15) : 1;

      for (let iy = 0; iy < CLOUD_VOL_Y; iy++) {
        const altM = cloudMinAltM + (iy / (CLOUD_VOL_Y - 1)) * (cloudMaxAltM - cloudMinAltM);
        if (altM < groundM - 12) continue;

        let bestD = 0;
        let bestRegime = 0.38;

        // Regime A: Valley Fog / Low Stratus Sea (pools in valley basins `groundM < lidM`, silky laminar inversion lid)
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

        // Regime B: Discrete Sculpted Flat-Base Cumulus & Towering Congestus
        if (cuActive && cuCover > 0.03 && cellEnv > 0.04 && altM >= cuBaseM - 22 && altM <= cuTopM) {
          const hNorm = Math.max(0, (altM - cuBaseM) / Math.max(110, cuTopM - cuBaseM));
          // Razor-crisp flat condensation shelf right at LCL (`Base`)
          const flatBase = Math.max(0, Math.min(1, (altM - (cuBaseM - 18)) / 38));
          // Turret narrows with height for crisp cauliflower dome separation; gentle upper spread for OD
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
        }

        // Regime C: Separate Mid-Level Altocumulus Sheet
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

        // Regime D: High Wind-Streaked Cirrus Veil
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

  // Fast 1-pass separable [1, 2, 1] horizontal smoothing on density (`R`) so voxel silhouettes never step into square pillars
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
  const rawCenterLcl = bilerpGrid(lcl8, LIFT_SAMPLE_SIDE, 0.5, 0.5);
  const centerLcl = rawCenterLcl > 40 ? rawCenterLcl : null;
  const rawCenterWStar = bilerpGrid(climb8, LIFT_SAMPLE_SIDE, 0.5, 0.5);
  const centerSup = support8[Math.floor(LIFT_SAMPLE_SIDE / 2) * LIFT_SAMPLE_SIDE + Math.floor(LIFT_SAMPLE_SIDE / 2)]!;
  const centerCloudCapped = (centerSup & (SUPPORT_CLOUD_CAPPED | SUPPORT_CUMULUS | SUPPORT_OVERDEVELOPED)) !== 0
    && centerLift !== null && centerLcl !== null && centerLift >= centerLcl - 35;

  return {
    frameId,
    validMs,
    spatialReady: batch !== null,
    liftMsl64,
    liftMask64,
    climb64,
    cloudVolume,
    cloudMinAltM,
    cloudMaxAltM,
    hasClouds: nonZeroVoxels > 40,
    centerLiftMslM: centerLift,
    centerLclMslM: centerLcl,
    centerWStarMps: rawCenterWStar > 0.02 ? rawCenterWStar : null,
    centerClimbMps: rawCenterWStar > 0.02 ? peakNetClimbMps(rawCenterWStar) : null,
    centerCloudCapped,
    levels,
    spatialWind,
    wind50U,
    wind50V
  };
}

function buildGridPoints(terrain: SnowglobeTerrain, side: number): GeoPoint[] {
  const pts: GeoPoint[] = [];
  for (let row = 0; row < side; row++) {
    const northM = ((row / (side - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M;
    for (let col = 0; col < side; col++) {
      const eastM = ((col / (side - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M;
      pts.push(localToLatLon(terrain.center, terrain.metresPerLon, eastM, northM));
    }
  }
  return pts;
}

/** Loads and caches daylight 3D spatial frames strictly through `@av/client` `ApiClient` (`samples` & `profile`). */
export async function loadSnowglobeDayFrames(options: {
  readonly api: ForecastApiSeam;
  readonly build: PinnedBuild;
  readonly terrain: SnowglobeTerrain;
  readonly daylight: readonly DaylightFrameInfo[];
  readonly priorityFrameId: string;
  readonly pointSeries: PointSeries | null | undefined;
  readonly signal: AbortSignal;
  readonly onFrame: (frame: SnowglobeFrameData) => void;
}): Promise<void> {
  const { api, build, terrain, daylight, priorityFrameId, pointSeries, signal, onFrame } = options;
  if (!daylight.length) return;

  const available = new Set<LayerId>(build.manifest.layers);
  const liftLayers: readonly LayerId[] = (['usable-lift-msl', 'thermal-velocity', 'surface-lcl-msl', 'cloud-cover-low'] as const)
    .filter(id => available.has(id));
  const mesoLayers: readonly LayerId[] = ([
    'wind-10m-u', 'wind-10m-v', 'bl-mean-wind-u', 'bl-mean-wind-v',
    'cloud-cover-mid', 'cloud-cover-high', 'sfc-temp-c', 'sfc-dewpoint-c'
  ] as const).filter(id => available.has(id));

  const samplePoints64 = buildGridPoints(terrain, LIFT_SAMPLE_SIDE);
  const mesoPoints16 = buildGridPoints(terrain, WIND_GRID_SIDE);

  const profileByFrame = new Map<string, PointFrame>();
  if (pointSeries?.frames) {
    for (const f of pointSeries.frames) profileByFrame.set(f.id, f);
  }

  const nativeSurface = build.manifest.surfaces.find(s => s.kind === 'native' && s.profiles);
  const profileProbeLayer = nativeSurface?.layers[0];
  const missingProfiles = profileProbeLayer
    ? daylight.map(d => d.id).filter(id => !profileByFrame.get(id)?.profile?.levels?.length)
    : [];

  const fetchProfilesPromise = (async () => {
    if (!profileProbeLayer || !missingProfiles.length) return;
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
        for (const f of res.frames) profileByFrame.set(f.id, f);
      }
    }
  })();

  // Spatial 4 x 4 wind + mid/high cloud + temp/dewpoint grid (`16 pts x 2 frames x 8 layers = 256 <= MAX_SAMPLE_VALUES`)
  const windByFrame = new Map<string, SpatialWindGrid>();
  const fetchMesoBatch = async (frameIds: readonly string[], priority: 'foreground' | 'background') => {
    if (!mesoLayers.length || !frameIds.length || signal.aborted) return;
    const res = await api.samples(build, {
      points: mesoPoints16,
      frames: frameIds,
      layers: mesoLayers,
      signal,
      priority
    }).catch(() => null);
    if (!res) return;
    for (let fIdx = 0; fIdx < frameIds.length; fIdx++) {
      const fid = frameIds[fIdx]!;
      const n = WIND_GRID_SIDE * WIND_GRID_SIDE;
      const u10 = new Float32Array(n), v10 = new Float32Array(n);
      const uBl = new Float32Array(n), vBl = new Float32Array(n);
      const coverMid = new Float32Array(n), coverHigh = new Float32Array(n);
      const tempC = new Float32Array(n).fill(NaN), dewC = new Float32Array(n).fill(NaN);
      for (let p = 0; p < n; p++) {
        const frame = res.points[p]?.sample.frames.find(fr => fr.id === fid);
        const u0 = frame?.layers['wind-10m-u']?.value ?? 0;
        const v0 = frame?.layers['wind-10m-v']?.value ?? 0;
        u10[p] = u0;
        v10[p] = v0;
        uBl[p] = frame?.layers['bl-mean-wind-u']?.value ?? u0;
        vBl[p] = frame?.layers['bl-mean-wind-v']?.value ?? v0;
        coverMid[p] = normCover(frame?.layers['cloud-cover-mid']?.value);
        coverHigh[p] = normCover(frame?.layers['cloud-cover-high']?.value);
        const tVal = frame?.layers['sfc-temp-c']?.value;
        const tdVal = frame?.layers['sfc-dewpoint-c']?.value;
        tempC[p] = tVal !== null && tVal !== undefined ? tVal : NaN;
        dewC[p] = tdVal !== null && tdVal !== undefined ? tdVal : NaN;
      }
      windByFrame.set(fid, { u10, v10, uBl, vBl, coverMid, coverHigh, tempC, dewC });
    }
  };

  const fetchOneSpatialFrame = async (
    info: DaylightFrameInfo,
    priority: 'foreground' | 'background'
  ): Promise<SnowglobeFrameData | null> => {
    const batch = liftLayers.length
      ? await api.samples(build, {
        points: samplePoints64,
        frames: [info.id],
        layers: liftLayers,
        signal,
        priority
      }).catch(() => null)
      : null;
    if (signal.aborted) return null;
    return buildSnowglobeFrameData(
      info.id,
      info.validMs,
      terrain,
      batch,
      profileByFrame.get(info.id),
      windByFrame.get(info.id) ?? null
    );
  };

  const first = daylight.find(d => d.id === priorityFrameId) ?? daylight[0]!;
  await Promise.all([
    fetchMesoBatch([first.id], 'foreground'),
    Promise.race([fetchProfilesPromise, new Promise<void>(r => setTimeout(r, 320))])
  ]);
  if (signal.aborted) return;

  const firstData = await fetchOneSpatialFrame(first, 'foreground');
  if (signal.aborted) return;
  if (firstData) onFrame(firstData);

  // Radiate outward from the active hour (`+1h, -1h, +2h, -2h...`) so scrubbing `#clock` hits warmed frames immediately!
  const rest = daylight
    .filter(d => d.id !== first.id)
    .sort((a, b) => Math.abs(a.validMs - first.validMs) - Math.abs(b.validMs - first.validMs));
  const maxFramesPerMesoCall = mesoLayers.length > 0
    ? Math.max(1, Math.floor(256 / (WIND_GRID_SIDE * WIND_GRID_SIDE * mesoLayers.length)))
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
