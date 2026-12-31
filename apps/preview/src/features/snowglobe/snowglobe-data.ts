import type { ApiClient, GeoPoint, PinnedBuild, PointFrame } from '@av/client';
import { cumulativeM, decodeRoute, DEFAULT_SPEED_KMH, flightMs, nearestFrame, type RouteFrame, type SpeedSpan, type Turnpoint } from '@av/client/route/model';
import { CLOUD_SUPPORT_MASK, SUPPORT_OVERDEVELOPED, type LayerId } from '@av/contracts/layers';
import type { MultiPointSampleResponse } from '@av/contracts/point-products';
import { renderedFrames } from '@av/contracts/publication';
import { KPH_PER_MPS, cappedPeakNetClimbMps, cloudBaseM, pilotCeiling } from '@av/contracts/units';
import { solarPosition } from '@av/solar';
import { THERMODYNAMIC_CONSTANTS, effectiveCloudHumidityPercent } from '@av/thermodynamics';
import { online } from '../../platform/network';
import { FIELD_TEX_SIDE, localToLatLon, SNOWGLOBE_RADIUS_M, type SnowglobeTerrain } from './snowglobe-tiles';
import { BASIN_LIFT_MASK, LCL_FLOOR_MSL_M, LOCAL_LIFT_MASK_MIN, MIN_CLIMB_MPS } from './snowglobe-thresholds';

// These floors apply to absolute LCL values. Drawing cumulus requires a higher base.
const CU_FLOOR_MSL_M = 80, LCL_MASK_MIN = 0.5;
const LIFT_SAMPLE_SIDE = 8;
export const WIND_GRID_SIDE = 4;
/** 3D volumetric cloud `RG8` texture dimensions (`64 x 64 x 48`, `R = density`, `G = regime`). */
export const CLOUD_VOL_XZ = 64;
export const CLOUD_VOL_Y = 48;
const EMPTY_CLOUD_VOLUME = new Uint8Array(0);
const DEG_TO_RAD = Math.PI / 180;

export type ForecastApiSeam = Pick<ApiClient, 'samples' | 'profile'> & Partial<Pick<ApiClient, 'pointSeries'>>;

export interface VerticalWindLevel {
  readonly heightM: number; readonly u: number; readonly v: number; readonly w: number;
  readonly rh: number; readonly tempC: number | null; readonly pressureHpa: number | null;
}

export interface SpatialWindGrid {
  readonly windValid: boolean;
  readonly u10: Float32Array; readonly v10: Float32Array;
  readonly gust10: Float32Array; readonly hasGustLayer: boolean;
  readonly uBl: Float32Array; readonly vBl: Float32Array;
  readonly coverTotal: Float32Array; readonly coverMid: Float32Array; readonly coverHigh: Float32Array;
  readonly hasMidLayer: boolean; readonly hasHighLayer: boolean;
  readonly tempC: Float32Array; readonly dewC: Float32Array;
}

export interface SnowglobeFrameData {
  readonly frameId: string; readonly validMs: number;
  readonly spatialReady: boolean; readonly hasForecastData: boolean; readonly profileResolved: boolean;
  readonly liftMsl64: Float32Array; readonly dryLiftMsl64: Float32Array; readonly liftMask64: Float32Array;
  readonly climb64: Float32Array; readonly cappedClimb64: Float32Array; readonly lclMsl64: Float32Array;
  readonly cloudVolume: Uint8Array; readonly cloudMinAltM: number; readonly cloudMaxAltM: number; readonly hasClouds: boolean;
  readonly centerLiftMslM: number | null; readonly centerDryLiftMslM: number | null;
  readonly centerLclMslM: number | null; readonly centerClimbMps: number | null;
  readonly levels: readonly VerticalWindLevel[];
  readonly profileGaps: ReadonlyArray<readonly [number, number]>;
  readonly profileTerrainM: number | null; readonly profileSfcTempC: number | null; readonly surfacePressureHpa: number | null;
  readonly spatialWind: SpatialWindGrid | null;
  readonly pendingLiftBatch?: MultiPointSampleResponse | null;
}

/** Sun unit vector `[x=east, y=up, z=-north, elDeg]` in WebGL world space. */
export function sunDirectionWorld(at: GeoPoint, validMs: number): [number, number, number, number] {
  const sun = solarPosition(at.lat, at.lon, validMs);
  const elDeg = Number.isFinite(sun.elevationDeg) ? Math.max(-8, sun.elevationDeg) : 35;
  const az = (Number.isFinite(sun.azimuthDeg) ? sun.azimuthDeg : 180) * DEG_TO_RAD;
  const el = elDeg * DEG_TO_RAD, cosEl = Math.cos(el);
  const east = cosEl * Math.sin(az), up = Math.sin(el), north = cosEl * Math.cos(az);
  const len = Math.hypot(east, up, north) || 1;
  return [east / len, up / len, -north / len, elDeg];
}

function relativeHumidity(tempC: number | null, dewC: number | null): number {
  if (tempC === null || dewC === null || !Number.isFinite(tempC) || !Number.isFinite(dewC)) return 0;
  const rh = effectiveCloudHumidityPercent(tempC, dewC);
  return Number.isFinite(rh) ? rh : 0;
}

// Particle animation uses a representative lower-air level when part of the profile is missing.
const PARTICLE_WIND = { minHpa: 50, fallbackHpa: 850, fallbackC: 8, maxVerticalMps: 6 } as const;
const MAX_CONTIGUOUS_GAP_M = 1_200;

function omegaToVerticalMps(omegaPaS: number | null, pressureHpa: number | null, tempC: number | null): number {
  if (omegaPaS === null || !Number.isFinite(omegaPaS)) return 0;
  const { minHpa, fallbackHpa, fallbackC, maxVerticalMps } = PARTICLE_WIND;
  const { pascalsPerHectopascal, kelvinOffset, dryAirGasConstantJkgK, gravityMps2 } = THERMODYNAMIC_CONSTANTS;
  const pPa = (pressureHpa !== null && pressureHpa > minHpa ? pressureHpa : fallbackHpa) * pascalsPerHectopascal;
  const tK = (tempC !== null && Number.isFinite(tempC) ? tempC : fallbackC) + kelvinOffset;
  const w = -omegaPaS / ((pPa / (dryAirGasConstantJkgK * tK)) * gravityMps2);
  return Math.max(-maxVerticalMps, Math.min(maxVerticalMps, w));
}

/** Extracts model sounding levels from `/profile` (`status === 'valid'`) and records missing-wind gaps. */
export function extractLevels(frame: PointFrame | undefined): {
  readonly levels: VerticalWindLevel[]; readonly gaps: Array<readonly [number, number]>;
  readonly modelTerrainM: number | null; readonly surfacePressureHpa: number | null;
} {
  if (frame?.profile && frame.profile.status !== undefined && frame.profile.status !== 'valid') {
    return { levels: [], gaps: [], modelTerrainM: null, surfacePressureHpa: null };
  }
  const prof = frame?.profile as {
    readonly modelTerrainM?: number | null; readonly surfacePressureHpa?: number | null;
    readonly levels?: ReadonlyArray<{
      readonly heightM: number | null; readonly uWindMps: number | null; readonly vWindMps: number | null;
      readonly omegaPaS: number | null; readonly temperatureC: number | null; readonly dewPointC: number | null; readonly pressureHpa: number | null;
    }>;
  } | undefined;
  const modelTerrainM = prof?.modelTerrainM != null && Number.isFinite(prof.modelTerrainM) ? prof.modelTerrainM : null;
  const surfacePressureHpa = prof?.surfacePressureHpa != null && Number.isFinite(prof.surfacePressureHpa) ? prof.surfacePressureHpa : null;
  const levels: VerticalWindLevel[] = [], gaps: Array<readonly [number, number]> = [];
  if (prof?.levels?.length) {
    let sawMissing = false, lastValidH: number | null = null;
    for (const lv of prof.levels) {
      if (lv.heightM === null || !Number.isFinite(lv.heightM) || lv.uWindMps === null || lv.vWindMps === null || !Number.isFinite(lv.uWindMps) || !Number.isFinite(lv.vWindMps)) {
        sawMissing = true; continue;
      }
      if (lastValidH !== null && (sawMissing || lv.heightM - lastValidH > MAX_CONTIGUOUS_GAP_M)) gaps.push([lastValidH, lv.heightM]);
      sawMissing = false; lastValidH = lv.heightM;
      levels.push({
        heightM: lv.heightM, u: lv.uWindMps, v: lv.vWindMps,
        w: omegaToVerticalMps(lv.omegaPaS, lv.pressureHpa, lv.temperatureC),
        rh: relativeHumidity(lv.temperatureC, lv.dewPointC),
        tempC: lv.temperatureC !== null && Number.isFinite(lv.temperatureC) ? lv.temperatureC : null,
        pressureHpa: lv.pressureHpa !== null && Number.isFinite(lv.pressureHpa) ? lv.pressureHpa : null
      });
    }
  }
  return { levels, gaps, modelTerrainM, surfacePressureHpa };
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

function hash2(ix: number, iz: number, seed = 0): number {
  let n = (Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(seed, 2147483647)) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function valueNoise2(x: number, z: number, seed = 0): number {
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
  const x0 = hash2(ix, iz, seed) + (hash2(ix + 1, iz, seed) - hash2(ix, iz, seed)) * ux;
  const x1 = hash2(ix, iz + 1, seed) + (hash2(ix + 1, iz + 1, seed) - hash2(ix, iz + 1, seed)) * ux;
  return x0 + (x1 - x0) * uz;
}

const fbm2 = (x: number, z: number, seed = 0): number =>
  valueNoise2(x, z, seed) * 0.56 + valueNoise2(x * 2.13 + 13.1, z * 2.13 + 3.9, seed + 19) * 0.29 + valueNoise2(x * 4.31 + 5.2, z * 4.31 + 11.3, seed + 47) * 0.15;

function cumulusClusterField(x: number, z: number, footRadius: number): { envelope: number; turretScale: number } {
  const ix = Math.floor(x), iz = Math.floor(z);
  let bestEnv = 0, bestScale = 0.65;
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = ix + dx, cz = iz + dz;
      const jx = hash2(cx, cz, 17), jz = hash2(cx, cz, 53), h0 = hash2(cx, cz, 97), ang = hash2(cx, cz, 131) * Math.PI * 2;
      const px = cx + 0.18 + jx * 0.64, pz = cz + 0.18 + jz * 0.64;
      for (const [lx, lz, lr, lScale] of [
        [px, pz, footRadius, 0.72 + 0.50 * h0],
        [px + Math.cos(ang) * footRadius * 0.52, pz + Math.sin(ang) * footRadius * 0.52, footRadius * 0.74, 0.52 + 0.38 * jx],
        [px - Math.sin(ang) * footRadius * 0.46, pz + Math.cos(ang) * footRadius * 0.46, footRadius * 0.66, 0.46 + 0.34 * jz]
      ] as const) {
        const dist = Math.hypot(lx - x, lz - z);
        if (dist < lr) {
          const t = 1 - dist / Math.max(0.08, lr), env = t * t * (3 - 2 * t);
          if (env > bestEnv) { bestEnv = env; bestScale = lScale; }
        }
      }
    }
  }
  return { envelope: bestEnv, turretScale: bestScale };
}

export function bilerpGrid(grid: Float32Array, side: number, u01: number, v01: number): number {
  const gx = Math.max(0, Math.min(side - 1.0001, u01 * (side - 1)));
  const gy = Math.max(0, Math.min(side - 1.0001, v01 * (side - 1)));
  const x0 = Math.floor(gx), y0 = Math.floor(gy), fx = gx - x0, fy = gy - y0;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy), i00 = y0 * side + x0;
  return (grid[i00]! * (1 - sx) + grid[i00 + 1]! * sx) * (1 - sy) + (grid[i00 + side]! * (1 - sx) + grid[i00 + side + 1]! * sx) * sy;
}

const normCover = (raw: number | null | undefined): number =>
  raw == null || !Number.isFinite(raw) ? 0 : Math.max(0, Math.min(1, raw > 1.01 ? raw / 100 : raw));

const validLayerValue = (cell: { readonly status?: string; readonly value?: number | null } | undefined): number | null =>
  cell?.status === 'valid' && cell.value != null && Number.isFinite(cell.value) ? cell.value : null;

function hasUsableLayer(layers: Record<string, { readonly status?: string }> | undefined): boolean {
  if (!layers) return false;
  for (const cell of Object.values(layers)) if (cell?.status === 'valid' || cell?.status === 'no-usable-lift') return true;
  return false;
}

// Both the volume bounds and the voxels use the 3D cloud cues from #1560.
// A low deck can establish fog. A higher LCL can still locate its top once
// surface moisture and low cover or poor visibility establish fog independently.
const FOG_VISIBILITY_M = 2_000, FOG_SPREAD_C = 2, FOG_LOW_COVER = 0.14;
const FOG_DECK_COVER = 0.45, FOG_DECK_AGL_M = 180, FOG_TOP_LCL_AGL_M = 360;
const STRATUS_COVER = 0.35, MID_HIGH_COVER = 0.20;
const LOW_MID_RH_PERCENT = 78, HIGH_RH_PERCENT = 75;

const fogDeck = (cover: number, lclM: number, groundM: number): boolean =>
  cover >= FOG_DECK_COVER && lclM > LCL_FLOOR_MSL_M && lclM - groundM <= FOG_DECK_AGL_M;

const fogTopUsesLcl = (lclM: number, groundM: number): boolean =>
  lclM > LCL_FLOOR_MSL_M && lclM - groundM <= FOG_TOP_LCL_AGL_M;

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
          if (filled[nIdx]! > 0.5) { sum += values[nIdx]!; count++; }
        }
        if (count > 0) { values[idx] = sum / count; nextFilled[idx] = 1; }
      }
    }
    filled.set(nextFilled);
  }
}

/** Synthesizes one hour's `pilotCeiling`-capped 3D lift field, `64 x 64 x 48` `RG8` cloud volume, and 3D wind field. */
export function buildSnowglobeFrameData(
  frameId: string,
  validMs: number,
  terrain: SnowglobeTerrain,
  batch: MultiPointSampleResponse | null,
  pointFrame: PointFrame | undefined,
  spatialWind: SpatialWindGrid | null,
  profileAtCenter = false,
  includeClouds = true
): SnowglobeFrameData {
  const N8 = LIFT_SAMPLE_SIDE * LIFT_SAMPLE_SIDE;
  const lift8 = new Float32Array(N8), dryLift8 = new Float32Array(N8), mask8 = new Float32Array(N8);
  const rawLcl8 = new Float32Array(N8), rawLclMask8 = new Float32Array(N8);
  const supportedLcl8 = new Float32Array(N8), supCloudMask8 = new Float32Array(N8);
  const coverLow8 = new Float32Array(N8), climb8 = new Float32Array(N8), cappedClimb8 = new Float32Array(N8);
  const support8 = new Uint16Array(N8);

  const fb = pointFrame?.layers;
  const rawFbTotal = validLayerValue(fb?.['cloud-cover-total']);
  const rawFbMid = validLayerValue(fb?.['cloud-cover-mid']), rawFbHigh = validLayerValue(fb?.['cloud-cover-high']);
  const fbCoverTotal = normCover(rawFbTotal), fbCoverMid = normCover(rawFbMid), fbCoverHigh = normCover(rawFbHigh);
  const fbGust10 = validLayerValue(fb?.['wind-gust-10m']);
  const fbTempC = validLayerValue(fb?.['sfc-temp-c']), fbDewC = validLayerValue(fb?.['sfc-dewpoint-c']);
  const pointVisibilityM = validLayerValue(fb?.visibility);

  let anyValidSample = hasUsableLayer(fb), hasLowLayer = validLayerValue(fb?.['cloud-cover-low']) !== null;
  for (let i = 0; i < N8; i++) {
    const col = i % LIFT_SAMPLE_SIDE, row = Math.floor(i / LIFT_SAMPLE_SIDE);
    const cellGndM = terrain.elevAt(((col / (LIFT_SAMPLE_SIDE - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M, ((row / (LIFT_SAMPLE_SIDE - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M);
    const ptLayers = batch?.points[i]?.sample.frames[0]?.layers;
    if (hasUsableLayer(ptLayers)) anyValidSample = true;
    const liftCell = ptLayers?.['usable-lift-msl'] ?? fb?.['usable-lift-msl'];
    const lclCell = ptLayers?.['surface-lcl-msl'] ?? fb?.['surface-lcl-msl'];
    const covCell = ptLayers?.['cloud-cover-low'] ?? fb?.['cloud-cover-low'];
    const clmCell = ptLayers?.['thermal-velocity'] ?? fb?.['thermal-velocity'];

    const dryLiftVal = validLayerValue(liftCell);
    const sup = (liftCell?.support ?? 0) | (clmCell?.support ?? 0) | (lclCell?.support ?? 0);
    support8[i] = sup;

    const lclVal = validLayerValue(lclCell);
    if (lclVal !== null && lclVal > LCL_FLOOR_MSL_M) { rawLcl8[i] = lclVal; rawLclMask8[i] = 1; }
    const supportedBase = cloudBaseM(lclVal, sup);
    if (supportedBase !== null && supportedBase > LCL_FLOOR_MSL_M) { supportedLcl8[i] = supportedBase; supCloudMask8[i] = 1; }
    const covVal = validLayerValue(covCell);
    if (covVal !== null) hasLowLayer = true;
    coverLow8[i] = normCover(covVal);

    const cappedTop = pilotCeiling(dryLiftVal, supportedBase)?.m ?? null;
    const usableAboveGnd = cappedTop !== null && cappedTop > cellGndM;
    mask8[i] = usableAboveGnd ? 1 : 0;
    lift8[i] = usableAboveGnd ? cappedTop! : cellGndM;
    dryLift8[i] = dryLiftVal !== null && dryLiftVal > cellGndM ? dryLiftVal : cellGndM;

    const rawClm = validLayerValue(clmCell);
    climb8[i] = usableAboveGnd && rawClm !== null ? Math.max(0, rawClm) : 0;
    const cappedClm = usableAboveGnd && rawClm !== null && rawClm > MIN_CLIMB_MPS
      ? cappedPeakNetClimbMps(rawClm, dryLiftVal, dryLiftVal !== null ? Math.max(0, dryLiftVal - cellGndM) : null, supportedBase)
      : null;
    cappedClimb8[i] = cappedClm !== null && cappedClm > 0 ? cappedClm : 0;
  }

  diffuseMasked8(lift8, mask8);
  diffuseMasked8(dryLift8, mask8);
  diffuseMasked8(supportedLcl8, supCloudMask8);
  diffuseMasked8(rawLcl8, rawLclMask8);

  const N64 = FIELD_TEX_SIDE * FIELD_TEX_SIDE;
  const liftMsl64 = new Float32Array(N64), dryLiftMsl64 = new Float32Array(N64), liftMask64 = new Float32Array(N64);
  const climb64 = new Float32Array(N64), cappedClimb64 = new Float32Array(N64), lclMsl64 = new Float32Array(N64);
  let maxLiftM = terrain.maxElevM + 800;

  for (let r = 0; r < FIELD_TEX_SIDE; r++) {
    const v = r / (FIELD_TEX_SIDE - 1);
    for (let c = 0; c < FIELD_TEX_SIDE; c++) {
      const u = c / (FIELD_TEX_SIDE - 1), outIdx = r * FIELD_TEX_SIDE + c;
      const m = bilerpGrid(mask8, LIFT_SAMPLE_SIDE, u, v), h = bilerpGrid(lift8, LIFT_SAMPLE_SIDE, u, v);
      liftMask64[outIdx] = m; liftMsl64[outIdx] = h;
      dryLiftMsl64[outIdx] = Math.max(h, bilerpGrid(dryLift8, LIFT_SAMPLE_SIDE, u, v));
      climb64[outIdx] = bilerpGrid(climb8, LIFT_SAMPLE_SIDE, u, v);
      cappedClimb64[outIdx] = bilerpGrid(cappedClimb8, LIFT_SAMPLE_SIDE, u, v);
      lclMsl64[outIdx] = bilerpGrid(supCloudMask8, LIFT_SAMPLE_SIDE, u, v) >= LCL_MASK_MIN ? bilerpGrid(supportedLcl8, LIFT_SAMPLE_SIDE, u, v) : 0;
      if (m > BASIN_LIFT_MASK && h > maxLiftM) maxLiftM = h;
    }
  }

  let effSpatialWind = spatialWind;
  if (!effSpatialWind && fb) {
    const pfU10 = validLayerValue(fb['wind-10m-u']), pfV10 = validLayerValue(fb['wind-10m-v']);
    const rawUBl = validLayerValue(fb['bl-mean-wind-u']), rawVBl = validLayerValue(fb['bl-mean-wind-v']);
    const u0 = pfU10 ?? rawUBl, v0 = pfV10 ?? rawVBl;
    if (u0 !== null && v0 !== null) {
      const n = WIND_GRID_SIDE * WIND_GRID_SIDE;
      effSpatialWind = {
        windValid: true,
        u10: new Float32Array(n).fill(u0), v10: new Float32Array(n).fill(v0),
        gust10: new Float32Array(n).fill(fbGust10 ?? NaN), hasGustLayer: fbGust10 !== null,
        uBl: new Float32Array(n).fill(rawUBl ?? u0), vBl: new Float32Array(n).fill(rawVBl ?? v0),
        coverTotal: new Float32Array(n).fill(fbCoverTotal), coverMid: new Float32Array(n).fill(fbCoverMid), coverHigh: new Float32Array(n).fill(fbCoverHigh),
        hasMidLayer: rawFbMid !== null, hasHighLayer: rawFbHigh !== null,
        tempC: new Float32Array(n).fill(fbTempC ?? NaN), dewC: new Float32Array(n).fill(fbDewC ?? NaN)
      };
    }
  }

  const { levels, gaps: profileGaps, modelTerrainM: profileTerrainM, surfacePressureHpa } = extractLevels(pointFrame);
  const centerGridTemp = spatialWind ? bilerpGrid(spatialWind.tempC, WIND_GRID_SIDE, 0.5, 0.5) : NaN;
  const profileSfcTempC = fbTempC ?? (profileAtCenter && Number.isFinite(centerGridTemp) ? centerGridTemp : null);

  let cloudVolume: Uint8Array = EMPTY_CLOUD_VOLUME;
  let cloudMinAltM = 0, cloudMaxAltM = 0, hasClouds = false;

  if (includeClouds) {
    const elevRange = Math.max(200, terrain.maxElevM - terrain.minElevM);

    const lowBandTopM = Math.max(terrain.minElevM + 1_600, terrain.centerElevM + 1_200);
    let lowMoistAltM = terrain.minElevM + 620, bestLowRh = 0;
    let midPeakAltM = Math.max(terrain.maxElevM + 1350, 3100), bestMidRh = 0, bestHighRh = 0;
    for (const lv of levels) {
      if (lv.heightM >= terrain.minElevM + 160 && lv.heightM < lowBandTopM) {
        if (lv.rh > bestLowRh) { bestLowRh = lv.rh; lowMoistAltM = lv.heightM; }
      } else if (lv.heightM >= lowBandTopM && lv.heightM <= terrain.maxElevM + 4_200) {
        if (lv.rh > bestMidRh) { bestMidRh = lv.rh; midPeakAltM = lv.heightM; }
      } else if (lv.heightM > terrain.maxElevM + 4_200 && lv.rh > bestHighRh) bestHighRh = lv.rh;
    }
    const hasMidLayer = spatialWind ? spatialWind.hasMidLayer : rawFbMid !== null;
    const hasHighLayer = spatialWind ? spatialWind.hasHighLayer : rawFbHigh !== null;
    const profileLowFallback = !hasLowLayer && bestLowRh >= LOW_MID_RH_PERCENT ? Math.min(0.92, (bestLowRh - 72) / 26) : 0;
    const profileMidFallback = !hasMidLayer && bestMidRh >= LOW_MID_RH_PERCENT ? Math.min(0.88, (bestMidRh - 72) / 26) : 0;
    const profileHighFallback = !hasHighLayer && bestHighRh >= HIGH_RH_PERCENT ? Math.min(0.82, (bestHighRh - 70) / 28) : 0;

    let lowestActiveM = Infinity, highestActiveM = -Infinity;
    const lowPointVis = pointVisibilityM !== null && pointVisibilityM < FOG_VISIBILITY_M;
    const stratusBase = (lclM: number, groundM: number): number => lclM > LCL_FLOOR_MSL_M
      ? Math.max(groundM + 220, Math.min(groundM + 1700, lclM))
      : (bestLowRh >= LOW_MID_RH_PERCENT ? Math.max(groundM + 240, lowMoistAltM - 140) : groundM + 650);

    for (let i = 0; i < N8; i++) {
      const u01 = (i % LIFT_SAMPLE_SIDE) / (LIFT_SAMPLE_SIDE - 1), v01 = Math.floor(i / LIFT_SAMPLE_SIDE) / (LIFT_SAMPLE_SIDE - 1);
      const cellGndM = terrain.elevAt((u01 * 2 - 1) * SNOWGLOBE_RADIUS_M, (v01 * 2 - 1) * SNOWGLOBE_RADIUS_M);
      const locTotal = spatialWind ? bilerpGrid(spatialWind.coverTotal, WIND_GRID_SIDE, u01, v01) : fbCoverTotal;
      const capTotal = locTotal > 0 ? locTotal : 1;
      const locLow = hasLowLayer ? coverLow8[i]! : Math.min(capTotal, profileLowFallback);
      const locRawLcl = rawLclMask8[i]! > LCL_MASK_MIN ? rawLcl8[i]! : 0, locSupLcl = supCloudMask8[i]! > LCL_MASK_MIN ? supportedLcl8[i]! : 0;
      const sup = support8[i]!;
      const locMid = hasMidLayer ? (spatialWind ? bilerpGrid(spatialWind.coverMid, WIND_GRID_SIDE, u01, v01) : fbCoverMid) : Math.min(capTotal, profileMidFallback);
      const locHigh = hasHighLayer ? (spatialWind ? bilerpGrid(spatialWind.coverHigh, WIND_GRID_SIDE, u01, v01) : fbCoverHigh) : Math.min(capTotal, profileHighFallback);
      const locT = spatialWind ? bilerpGrid(spatialWind.tempC, WIND_GRID_SIDE, u01, v01) : fbTempC;
      const locTd = spatialWind ? bilerpGrid(spatialWind.dewC, WIND_GRID_SIDE, u01, v01) : fbDewC;
      const dSpread = locT !== null && locTd !== null && Number.isFinite(locT) && Number.isFinite(locTd) ? Math.max(0, locT - locTd) : 99;

      const hasFog = (dSpread <= FOG_SPREAD_C && (locLow >= FOG_LOW_COVER || lowPointVis)) || fogDeck(locLow, locRawLcl, cellGndM);
      if (hasFog) {
        // Allow extra headroom here. The rendered fog lid uses smaller offsets.
        const fTop = fogTopUsesLcl(locRawLcl, cellGndM) ? Math.max(terrain.minElevM + 180, locRawLcl + 120) : terrain.minElevM + 320;
        lowestActiveM = Math.min(lowestActiveM, terrain.minElevM);
        highestActiveM = Math.max(highestActiveM, fTop + 90);
      }
      const hasCu = (sup & CLOUD_SUPPORT_MASK) !== 0 && locSupLcl > CU_FLOOR_MSL_M;
      if (hasCu) {
        lowestActiveM = Math.min(lowestActiveM, locSupLcl - 70);
        highestActiveM = Math.max(highestActiveM, locSupLcl + ((sup & SUPPORT_OVERDEVELOPED) !== 0 ? 1850 : 650 + locLow * 950) * 1.25 + 90);
      } else if (!hasFog && locLow >= STRATUS_COVER) {
        const sBase = stratusBase(locRawLcl, cellGndM);
        lowestActiveM = Math.min(lowestActiveM, sBase - 50);
        highestActiveM = Math.max(highestActiveM, sBase + 340 + locLow * 420);
      }
      if (locMid >= MID_HIGH_COVER) { lowestActiveM = Math.min(lowestActiveM, midPeakAltM - 300); highestActiveM = Math.max(highestActiveM, midPeakAltM + 480); }
      if (locHigh >= MID_HIGH_COVER) {
        const cirTop = Math.max(highestActiveM > 0 ? highestActiveM + 750 : 0, terrain.maxElevM + 3400);
        lowestActiveM = Math.min(lowestActiveM, cirTop - 420); highestActiveM = Math.max(highestActiveM, cirTop);
      }
    }

    cloudMinAltM = Number.isFinite(lowestActiveM) ? Math.max(0, lowestActiveM - 25) : Math.max(0, terrain.minElevM);
    cloudMaxAltM = Number.isFinite(highestActiveM)
      ? Math.max(cloudMinAltM + 580, Math.min(terrain.maxElevM + 5200, highestActiveM + 90))
      : Math.max(cloudMinAltM + 800, maxLiftM + 600);

    const [upperU, upperV] = windAtHeight(levels, cloudMaxAltM - 200);
    const upperSpd = Math.hypot(upperU, upperV);
    const cirDirX = upperSpd > 0.05 ? upperU / upperSpd : 0.866, cirDirZ = upperSpd > 0.05 ? upperV / upperSpd : 0.5;
    const sliceStepM = Math.max(1, cloudMaxAltM - cloudMinAltM) / (CLOUD_VOL_Y - 1), halfSliceM = sliceStepM * 0.5;
    const slabOverlap = (vLo: number, vHi: number, lLo: number, lHi: number): readonly [number, number] | null => {
      const oLo = Math.max(vLo, lLo), oHi = Math.min(vHi, lHi);
      return oHi > oLo ? [Math.min(1, (oHi - oLo) / Math.max(1, Math.min(sliceStepM, lHi - lLo))), (oLo + oHi) * 0.5] : null;
    };
    const totalVoxels = CLOUD_VOL_XZ * CLOUD_VOL_XZ * CLOUD_VOL_Y;
    cloudVolume = new Uint8Array(totalVoxels * 2);
    for (let i = 1; i < cloudVolume.length; i += 2) cloudVolume[i] = 97;
    let nonZeroVoxels = 0;

    for (let iz = 0; iz < CLOUD_VOL_XZ; iz++) {
      const v01 = iz / (CLOUD_VOL_XZ - 1), northM = (v01 * 2 - 1) * SNOWGLOBE_RADIUS_M;
      for (let ix = 0; ix < CLOUD_VOL_XZ; ix++) {
        const u01 = ix / (CLOUD_VOL_XZ - 1), eastM = (u01 * 2 - 1) * SNOWGLOBE_RADIUS_M;
        const radial = Math.hypot(eastM, northM) / SNOWGLOBE_RADIUS_M;
        if (radial > 0.97) continue;

        const groundM = terrain.elevAt(eastM, northM);
        const ridgeBias = Math.max(0, Math.min(1, (groundM - terrain.minElevM) / elevRange));
        const rawMask = bilerpGrid(rawLclMask8, LIFT_SAMPLE_SIDE, u01, v01), supMask = bilerpGrid(supCloudMask8, LIFT_SAMPLE_SIDE, u01, v01);
        const localRawLclM = rawMask >= LCL_MASK_MIN ? bilerpGrid(rawLcl8, LIFT_SAMPLE_SIDE, u01, v01) : 0;
        const localSupLclM = supMask >= LCL_MASK_MIN ? bilerpGrid(supportedLcl8, LIFT_SAMPLE_SIDE, u01, v01) : 0;
        const localTotal = spatialWind ? bilerpGrid(spatialWind.coverTotal, WIND_GRID_SIDE, u01, v01) : fbCoverTotal;
        const capTotal = localTotal > 0 ? localTotal : 1;
        const localLow = hasLowLayer ? bilerpGrid(coverLow8, LIFT_SAMPLE_SIDE, u01, v01) : Math.min(capTotal, profileLowFallback);
        const localClimb = bilerpGrid(climb8, LIFT_SAMPLE_SIDE, u01, v01);
        const localMid = hasMidLayer ? (spatialWind ? bilerpGrid(spatialWind.coverMid, WIND_GRID_SIDE, u01, v01) : fbCoverMid) : Math.min(capTotal, profileMidFallback);
        const localHigh = hasHighLayer ? (spatialWind ? bilerpGrid(spatialWind.coverHigh, WIND_GRID_SIDE, u01, v01) : fbCoverHigh) : Math.min(capTotal, profileHighFallback);
        const localT = spatialWind ? bilerpGrid(spatialWind.tempC, WIND_GRID_SIDE, u01, v01) : fbTempC;
        const localTd = spatialWind ? bilerpGrid(spatialWind.dewC, WIND_GRID_SIDE, u01, v01) : fbDewC;
        const dewSpread = localT !== null && localTd !== null && Number.isFinite(localT) && Number.isFinite(localTd) ? Math.max(0, locTdSpread(localT, localTd)) : 99;

        const nearX = Math.min(LIFT_SAMPLE_SIDE - 1, Math.round(u01 * (LIFT_SAMPLE_SIDE - 1)));
        const nearY = Math.min(LIFT_SAMPLE_SIDE - 1, Math.round(v01 * (LIFT_SAMPLE_SIDE - 1)));
        const isOd = (support8[nearY * LIFT_SAMPLE_SIDE + nearX]! & SUPPORT_OVERDEVELOPED) !== 0;

        const visCorrob = lowPointVis && dewSpread <= FOG_SPREAD_C ? Math.max(0.45, Math.min(0.92, 1 - (pointVisibilityM ?? FOG_VISIBILITY_M) / 2200)) : 0;
        const spreadFog = dewSpread <= FOG_SPREAD_C && localLow >= FOG_LOW_COVER ? Math.min(0.95, (1 - dewSpread / 2.3) * Math.max(0.55, localLow * 1.15)) : 0;
        const lowDeckFog = fogDeck(localLow, localRawLclM, groundM) ? Math.min(0.92, localLow) : 0;
        const fogStrength = Math.max(visCorrob, spreadFog, lowDeckFog);
        const fogTopM = fogTopUsesLcl(localRawLclM, groundM) ? Math.max(terrain.minElevM + 180, localRawLclM + 115) : terrain.minElevM + 310;
        const fogLidM = fogTopM + (valueNoise2(u01 * 6.5 + 3.2, v01 * 6.5 + 8.1, 3) - 0.5) * 48;
        let fogColFactor = 0;
        if (fogStrength > 0.10 && groundM < fogLidM - 14) {
          const patchNoise = fbm2(u01 * 4.2 + 1.1, v01 * 4.2 + 2.7, 11);
          const patchMask = fogStrength >= 0.44 ? 0.82 + 0.18 * patchNoise : Math.max(0, Math.min(1, (patchNoise - (0.58 - fogStrength * 0.72)) * 3.4));
          fogColFactor = fogStrength * patchMask * 1.28;
        }

        const cuActive = supMask >= LCL_MASK_MIN && localSupLclM > CU_FLOOR_MSL_M;
        const cuBaseM = cuActive ? localSupLclM : groundM + 4000;
        const cuCover = cuActive ? Math.min(0.95, Math.max(localLow, isOd ? 0.66 : 0.34)) : 0;
        const footRadius = Math.min(0.76, 0.24 + 0.50 * Math.pow(cuCover, 0.58) + ridgeBias * 0.07 + Math.min(0.08, localClimb * 0.025));
        const cluster = cuActive ? cumulusClusterField(u01 * 8.8 + 1.4, v01 * 8.8 + 2.9, footRadius) : { envelope: 0, turretScale: 0.65 };
        const cellEnv = Math.max(cluster.envelope, cuCover > 0.84 ? ((cuCover - 0.84) / 0.16) * 0.62 : 0);
        const cuTopM = cuActive ? cuBaseM + (isOd ? 1550 : 620 + cuCover * 720) * cluster.turretScale : 0;
        const cuColActive = cuActive && cuCover > 0.03 && cellEnv > 0.04 && cuTopM > groundM;
        const cuBillow = cuColActive ? fbm2(u01 * 10.5 + 2.1, v01 * 10.5 + 4.7, 23) : 0;

        const stratusActive = !cuActive && fogStrength <= 0.12 && localLow >= STRATUS_COVER;
        const stratusBaseM = stratusBase(localRawLclM, groundM);
        const stratusTopM = stratusActive ? stratusBaseM + 260 + localLow * 420 : 0;
        let stratusColFactor = 0;
        if (stratusActive) {
          const sheet = fbm2(u01 * 6.4 + 3.7, v01 * 6.4 + 5.1, 37), sThresh = Math.max(0.08, 0.66 - localLow * 0.54);
          if (sheet > sThresh) stratusColFactor = ((sheet - sThresh) / (1 - sThresh)) * (0.72 + localLow * 0.36);
        }
        const lowCloudTopM = cuActive ? cuTopM : stratusTopM;

        const midDistinct = localMid >= MID_HIGH_COVER && (!cuActive || Math.abs(midPeakAltM - cuBaseM) > 650) && (!stratusActive || midPeakAltM > stratusTopM + 260);
        const midBaseM = lowCloudTopM > 0 ? Math.max(lowCloudTopM + 260, midPeakAltM - 210) : midPeakAltM - 210;
        const midTopM = midBaseM + 340 + localMid * 260;
        let midColFactor = 0;
        if (midDistinct) {
          const mack = fbm2(u01 * 8.2 + 9.4, v01 * 8.2 + 6.1, 53), mThresh = 0.72 - localMid * 0.46;
          if (mack > mThresh) midColFactor = ((mack - mThresh) / (1 - mThresh)) * 0.88;
        }

        const cirrusActive = localHigh >= MID_HIGH_COVER && cloudMaxAltM > lowCloudTopM + 380, cirrusBaseM = cloudMaxAltM - 300;
        let cirrusColFactor = 0;
        if (cirrusActive) {
          const along = u01 * cirDirX + v01 * cirDirZ, across = -u01 * cirDirZ + v01 * cirDirX;
          const streak = fbm2(along * 2.8 + 4.1, across * 11.5 + 1.9, 71), cThresh = 0.70 - localHigh * 0.38;
          if (streak > cThresh) cirrusColFactor = ((streak - cThresh) / (1 - cThresh)) * 0.64;
        }

        if (fogColFactor <= 0.01 && !cuColActive && stratusColFactor <= 0.01 && midColFactor <= 0.01 && cirrusColFactor <= 0.01) continue;
        const rimFade = radial > 0.82 ? Math.max(0, (0.97 - radial) / 0.15) : 1;

        for (let iy = 0; iy < CLOUD_VOL_Y; iy++) {
          const altM = cloudMinAltM + iy * sliceStepM, vLo = altM - halfSliceM, vHi = altM + halfSliceM;
          if (vHi <= groundM) continue;
          let bestD = 0, bestRegime = 0.38;

          if (fogColFactor > 0.01) {
            const hit = slabOverlap(vLo, vHi, groundM, fogLidM);
            if (hit) {
              const dFog = Math.min(1, fogColFactor * Math.max(0.25, Math.min(1, (fogLidM - hit[1]) / 68)) * hit[0]);
              if (dFog > bestD) { bestD = dFog; bestRegime = 0.08; }
            }
          }
          if (cuColActive) {
            const hit = slabOverlap(vLo, vHi, Math.max(groundM, cuBaseM - 6), cuTopM);
            if (hit) {
              const [ov, midAltM] = hit;
              const hNorm = Math.max(0, Math.min(1, (midAltM - cuBaseM) / Math.max(110, cuTopM - cuBaseM)));
              const flatBase = Math.max(0.35, Math.min(1, (midAltM - (cuBaseM - 12)) / 28));
              const taper = Math.max(0.22, 1 - hNorm * (isOd ? 0.44 : 0.58));
              const billow = Math.max(0, Math.min(1, cuBillow * (0.88 + 0.24 * Math.sin(hNorm * 7.5 + cuBillow * 6.28))));
              const coreDensity = cellEnv * taper * (0.62 + 0.56 * billow);
              if (coreDensity > 0.24) {
                const dCu = Math.min(1, ((coreDensity - 0.24) / 0.52) * flatBase * Math.max(0.25, Math.min(1, (1 - hNorm) / 0.20)) * 1.22 * ov);
                if (dCu > bestD) { bestD = dCu; bestRegime = isOd ? 0.55 : 0.38; }
              }
            }
          } else if (stratusColFactor > 0.01) {
            const hit = slabOverlap(vLo, vHi, Math.max(groundM, stratusBaseM), stratusTopM);
            if (hit) {
              const sh = Math.max(0, Math.min(1, (hit[1] - stratusBaseM) / Math.max(90, stratusTopM - stratusBaseM)));
              const dSt = Math.min(1, stratusColFactor * Math.max(0.35, Math.sin(sh * Math.PI)) * hit[0]);
              if (dSt > bestD) { bestD = dSt; bestRegime = 0.66; }
            }
          }
          if (midColFactor > 0.01) {
            const hit = slabOverlap(vLo, vHi, Math.max(groundM, midBaseM), midTopM);
            if (hit) {
              const mh = Math.max(0, Math.min(1, (hit[1] - midBaseM) / Math.max(80, midTopM - midBaseM)));
              const dMid = Math.min(1, midColFactor * Math.max(0.35, Math.sin(mh * Math.PI)) * hit[0]);
              if (dMid > bestD) { bestD = dMid; bestRegime = 0.74; }
            }
          }
          if (cirrusColFactor > 0.01) {
            const hit = slabOverlap(vLo, vHi, Math.max(groundM, cirrusBaseM), cloudMaxAltM);
            if (hit) {
              const ch = Math.max(0, Math.min(1, (hit[1] - cirrusBaseM) / Math.max(60, cloudMaxAltM - cirrusBaseM)));
              const dCir = Math.min(1, cirrusColFactor * Math.max(0.4, Math.sin(ch * Math.PI)) * hit[0]);
              if (dCir > bestD) { bestD = dCir; bestRegime = 0.94; }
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

    // Skip smoothing and display for isolated specks.
    hasClouds = nonZeroVoxels > 16;
    if (nonZeroVoxels > 0) {
      const sliceStride = CLOUD_VOL_XZ * CLOUD_VOL_XZ;
      const hasRegime = new Uint8Array(totalVoxels);
      for (let v = 0; v < totalVoxels; v++) if (cloudVolume[v * 2]! > 0) hasRegime[v] = 1;
      const gScratch = new Uint8Array(CLOUD_VOL_XZ), hScratch = new Uint8Array(CLOUD_VOL_XZ);
      const dilateAxis = (outerA: number, stepA: number, outerB: number, stepB: number, len: number, stride: number) => {
        for (let a = 0; a < outerA; a++) {
          for (let b = 0; b < outerB; b++) {
            const base = a * stepA + b * stepB;
            for (let k = 0; k < len; k++) {
              const v = base + k * stride;
              if (hasRegime[v]) { gScratch[k] = cloudVolume[v * 2 + 1]!; hScratch[k] = 1; continue; }
              const lOk = k > 0 && hasRegime[v - stride] === 1, rOk = k + 1 < len && hasRegime[v + stride] === 1;
              if (!lOk && !rOk) { hScratch[k] = 0; continue; }
              const pickL = lOk && (!rOk || cloudVolume[(v - stride) * 2]! >= cloudVolume[(v + stride) * 2]!);
              gScratch[k] = cloudVolume[(pickL ? v - stride : v + stride) * 2 + 1]!;
              hScratch[k] = 1;
            }
            for (let k = 0; k < len; k++) if (hScratch[k]) { const v = base + k * stride; cloudVolume[v * 2 + 1] = gScratch[k]!; hasRegime[v] = 1; }
          }
        }
      };
      const dilateX = () => dilateAxis(CLOUD_VOL_Y, sliceStride, CLOUD_VOL_XZ, CLOUD_VOL_XZ, CLOUD_VOL_XZ, 1);
      const dilateZ = () => dilateAxis(CLOUD_VOL_Y, sliceStride, CLOUD_VOL_XZ, 1, CLOUD_VOL_XZ, CLOUD_VOL_XZ);
      const dilateY = () => dilateAxis(CLOUD_VOL_XZ, CLOUD_VOL_XZ, CLOUD_VOL_XZ, 1, CLOUD_VOL_Y, sliceStride);
      const rowScratch = new Uint8Array(CLOUD_VOL_XZ);
      dilateX();
      if (hasClouds) {
        for (let iy = 0; iy < CLOUD_VOL_Y; iy++) {
          const yBase = iy * sliceStride;
          for (let iz = 0; iz < CLOUD_VOL_XZ; iz++) {
            const zBase = yBase + iz * CLOUD_VOL_XZ;
            for (let ix = 0; ix < CLOUD_VOL_XZ; ix++) {
              rowScratch[ix] = (cloudVolume[(zBase + Math.max(0, ix - 1)) * 2]! + (cloudVolume[(zBase + ix) * 2]! << 1) + cloudVolume[(zBase + Math.min(CLOUD_VOL_XZ - 1, ix + 1)) * 2]! + 2) >> 2;
            }
            for (let ix = 0; ix < CLOUD_VOL_XZ; ix++) cloudVolume[(zBase + ix) * 2] = rowScratch[ix]!;
          }
        }
      }
      dilateZ();
      if (hasClouds) {
        for (let iy = 0; iy < CLOUD_VOL_Y; iy++) {
          const yBase = iy * sliceStride;
          for (let ix = 0; ix < CLOUD_VOL_XZ; ix++) {
            for (let iz = 0; iz < CLOUD_VOL_XZ; iz++) {
              rowScratch[iz] = (cloudVolume[(yBase + Math.max(0, iz - 1) * CLOUD_VOL_XZ + ix) * 2]! + (cloudVolume[(yBase + iz * CLOUD_VOL_XZ + ix) * 2]! << 1) + cloudVolume[(yBase + Math.min(CLOUD_VOL_XZ - 1, iz + 1) * CLOUD_VOL_XZ + ix) * 2]! + 2) >> 2;
            }
            for (let iz = 0; iz < CLOUD_VOL_XZ; iz++) cloudVolume[(yBase + iz * CLOUD_VOL_XZ + ix) * 2] = rowScratch[iz]!;
          }
        }
        dilateX(); dilateZ();
      }
      dilateY();
    }
  }

  const hasCenterLift = bilerpGrid(mask8, LIFT_SAMPLE_SIDE, 0.5, 0.5) > BASIN_LIFT_MASK;
  const centerLift = hasCenterLift ? bilerpGrid(lift8, LIFT_SAMPLE_SIDE, 0.5, 0.5) : null;
  const centerDryLift = hasCenterLift ? bilerpGrid(dryLift8, LIFT_SAMPLE_SIDE, 0.5, 0.5) : null;
  const rawCenterSupLcl = bilerpGrid(supCloudMask8, LIFT_SAMPLE_SIDE, 0.5, 0.5) >= LCL_MASK_MIN ? bilerpGrid(supportedLcl8, LIFT_SAMPLE_SIDE, 0.5, 0.5) : 0;
  const centerLcl = rawCenterSupLcl > LCL_FLOOR_MSL_M ? rawCenterSupLcl : null;
  const rawCenterWStar = bilerpGrid(climb8, LIFT_SAMPLE_SIDE, 0.5, 0.5);
  const centerClimb = hasCenterLift && rawCenterWStar > MIN_CLIMB_MPS
    ? cappedPeakNetClimbMps(rawCenterWStar, centerDryLift, centerDryLift !== null ? Math.max(0, centerDryLift - terrain.centerElevM) : null, centerLcl)
    : null;

  return {
    frameId, validMs, spatialReady: batch !== null, profileResolved: levels.length > 0,
    hasForecastData: anyValidSample || Boolean(effSpatialWind?.windValid) || levels.length > 0,
    liftMsl64, dryLiftMsl64, liftMask64, climb64, cappedClimb64, lclMsl64,
    cloudVolume, cloudMinAltM, cloudMaxAltM, hasClouds,
    centerLiftMslM: centerLift, centerDryLiftMslM: centerDryLift, centerLclMslM: centerLcl, centerClimbMps: centerClimb,
    levels, profileGaps, profileTerrainM, profileSfcTempC, surfacePressureHpa, spatialWind: effSpatialWind
  };
}

const locTdSpread = (t: number, td: number): number => t - td;

function buildGridPoints(terrain: SnowglobeTerrain, side: number): GeoPoint[] {
  const pts: GeoPoint[] = [];
  for (let row = 0; row < side; row++) {
    const northM = ((row / (side - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M;
    for (let col = 0; col < side; col++) {
      const g = localToLatLon(terrain.center, terrain.metresPerLon, ((col / (side - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M, northM);
      pts.push({ lat: Math.round(g.lat * 1e4) / 1e4, lon: Math.round(g.lon * 1e4) / 1e4 });
    }
  }
  return pts;
}

interface LoadSnowglobeFrameOptions {
  readonly api: ForecastApiSeam; readonly build: PinnedBuild; readonly frameId: string; readonly validMs: number;
  readonly terrain: SnowglobeTerrain; readonly pointFrame?: PointFrame | undefined;
  readonly profileAtCenter?: boolean; readonly skipProfileFetch?: boolean; readonly offlineProfileAt?: GeoPoint;
  readonly signal: AbortSignal;
}

function resolveProfileProbeLayer(build: PinnedBuild): LayerId | undefined {
  const nativeSurface = build.manifest.surfaces.find(s => s.kind === 'native' && s.profiles);
  if (!nativeSurface) return undefined;
  return nativeSurface.layers.includes('sfc-temp-c')
    ? 'sfc-temp-c'
    : nativeSurface.layers.includes('wind-10m-u') ? 'wind-10m-u' : nativeSurface.layers[0];
}

/** Loads a single hour's 3D spatial frame on demand (`2` `/samples` calls + `0–1` canonical `terrain.center` `/profile` call). */
export async function loadSnowglobeFrame(options: LoadSnowglobeFrameOptions): Promise<SnowglobeFrameData | null> {
  const { api, build, frameId, validMs, terrain, pointFrame, profileAtCenter = false, skipProfileFetch = false, offlineProfileAt, signal } = options;
  if (signal.aborted) return null;

  const available = new Set<LayerId>(build.manifest.layers);
  const liftLayers: readonly LayerId[] = (['usable-lift-msl', 'thermal-velocity', 'surface-lcl-msl', 'cloud-cover-low'] as const).filter(id => available.has(id));
  const mesoLayers: readonly LayerId[] = ([
    'wind-10m-u', 'wind-10m-v', 'wind-gust-10m', 'bl-mean-wind-u', 'bl-mean-wind-v',
    'cloud-cover-total', 'cloud-cover-mid', 'cloud-cover-high', 'sfc-temp-c', 'sfc-dewpoint-c'
  ] as const).filter(id => available.has(id));

  const isOffline = online.peek() === false;
  const profileProbeLayer = resolveProfileProbeLayer(build);

  const usableProvided = Boolean(pointFrame?.profile?.levels?.length) && (profileAtCenter || isOffline);
  const shouldFetchProfile = Boolean(profileProbeLayer) && !usableProvided && !skipProfileFetch && (!isOffline || Boolean(build.fromDevice));
  const profileTarget = isOffline && offlineProfileAt ? offlineProfileAt : terrain.center;

  const liftPromise = !isOffline && liftLayers.length
    ? api.samples(build, { points: buildGridPoints(terrain, LIFT_SAMPLE_SIDE), frames: [frameId], layers: liftLayers, signal, priority: 'foreground' }).catch(() => null)
    : Promise.resolve(null);

  const mesoPromise: Promise<SpatialWindGrid | null> = !isOffline && mesoLayers.length
    ? api.samples(build, { points: buildGridPoints(terrain, WIND_GRID_SIDE), frames: [frameId], layers: mesoLayers, signal, priority: 'foreground' }).then(res => {
      const n = WIND_GRID_SIDE * WIND_GRID_SIDE;
      const u10 = new Float32Array(n).fill(NaN), v10 = new Float32Array(n).fill(NaN), gust10 = new Float32Array(n).fill(NaN);
      const uBl = new Float32Array(n).fill(NaN), vBl = new Float32Array(n).fill(NaN);
      const coverTotal = new Float32Array(n), coverMid = new Float32Array(n), coverHigh = new Float32Array(n);
      const tempC = new Float32Array(n).fill(NaN), dewC = new Float32Array(n).fill(NaN);
      let validCount = 0;
      for (let p = 0; p < n; p++) {
        const fr = res.points[p]?.sample.frames.find(f => f.id === frameId);
        const u0 = validLayerValue(fr?.layers['wind-10m-u']), v0 = validLayerValue(fr?.layers['wind-10m-v']);
        const g0 = validLayerValue(fr?.layers['wind-gust-10m']);
        const ub = validLayerValue(fr?.layers['bl-mean-wind-u']) ?? u0, vb = validLayerValue(fr?.layers['bl-mean-wind-v']) ?? v0;
        if (u0 !== null && v0 !== null) { u10[p] = u0; v10[p] = v0; validCount++; }
        if (g0 !== null && g0 >= 0) gust10[p] = g0;
        if (ub !== null && vb !== null) { uBl[p] = ub; vBl[p] = vb; }
        coverTotal[p] = normCover(validLayerValue(fr?.layers['cloud-cover-total']));
        coverMid[p] = normCover(validLayerValue(fr?.layers['cloud-cover-mid']));
        coverHigh[p] = normCover(validLayerValue(fr?.layers['cloud-cover-high']));
        tempC[p] = validLayerValue(fr?.layers['sfc-temp-c']) ?? NaN;
        dewC[p] = validLayerValue(fr?.layers['sfc-dewpoint-c']) ?? NaN;
      }
      if (validCount === n) {
        for (let p = 0; p < n; p++) if (!Number.isFinite(uBl[p]!)) { uBl[p] = u10[p]!; vBl[p] = v10[p]!; }
      }
      return {
        windValid: validCount === n, u10, v10, gust10, hasGustLayer: available.has('wind-gust-10m'),
        uBl, vBl, coverTotal, coverMid, coverHigh,
        hasMidLayer: available.has('cloud-cover-mid'), hasHighLayer: available.has('cloud-cover-high'), tempC, dewC
      } satisfies SpatialWindGrid;
    }).catch(() => null)
    : Promise.resolve(null);

  const profilePromise: Promise<PointFrame | null> = shouldFetchProfile && profileProbeLayer
    ? api.profile(build, { lat: profileTarget.lat, lon: profileTarget.lon, frames: [frameId], layers: [profileProbeLayer], signal, priority: 'foreground' })
      .then(res => res?.frames?.find(f => f.id === frameId) ?? res?.frames?.[0] ?? null).catch(() => null)
    : Promise.resolve(null);

  const [liftBatch, spatialWind, fetchedProfile] = await Promise.all([liftPromise, mesoPromise, profilePromise]);
  if (signal.aborted) return null;

  let resolvedPointFrame: PointFrame | undefined, effectiveAtCenter = false;
  if (fetchedProfile) {
    resolvedPointFrame = profileAtCenter && pointFrame
      ? { ...pointFrame, ...fetchedProfile, layers: { ...fetchedProfile.layers, ...pointFrame.layers } }
      : fetchedProfile;
    effectiveAtCenter = !isOffline || !offlineProfileAt || profileAtCenter;
  } else if (profileAtCenter || isOffline) {
    resolvedPointFrame = pointFrame;
    effectiveAtCenter = profileAtCenter;
  }

  const built = buildSnowglobeFrameData(frameId, validMs, terrain, liftBatch, resolvedPointFrame, spatialWind, effectiveAtCenter);
  const spatialComplete = !isOffline && (!liftLayers.length || liftBatch !== null) && (!mesoLayers.length || spatialWind !== null);
  const profileResolved = built.levels.length > 0 || !skipProfileFetch;
  return {
    ...built,
    spatialReady: spatialComplete,
    profileResolved,
    ...(!profileResolved && liftBatch ? { pendingLiftBatch: liftBatch } : {})
  };
}

/** Fetches only canonical `terrain.center` `/profile` (`0` `/samples` calls) when a `skipProfileFetch` frame still needs levels. */
export async function upgradeSnowglobeFrameProfile(options: {
  readonly api: ForecastApiSeam; readonly build: PinnedBuild; readonly hit: SnowglobeFrameData;
  readonly terrain: SnowglobeTerrain; readonly signal: AbortSignal;
}): Promise<SnowglobeFrameData | null> {
  const { api, build, hit, terrain, signal } = options;
  if (signal.aborted) return null;
  const probe = resolveProfileProbeLayer(build);
  const fetched = probe && online.peek() !== false
    ? await api.profile(build, { lat: terrain.center.lat, lon: terrain.center.lon, frames: [hit.frameId], layers: [probe], signal, priority: 'foreground' })
      .then(res => res?.frames?.find(f => f.id === hit.frameId) ?? res?.frames?.[0] ?? null).catch(() => null)
    : null;
  if (signal.aborted) return null;
  const rebuilt = buildSnowglobeFrameData(hit.frameId, hit.validMs, terrain, hit.pendingLiftBatch ?? null, fetched ?? undefined, hit.spatialWind, Boolean(fetched));
  return { ...rebuilt, spatialReady: hit.spatialReady, profileResolved: true };
}

export function sampleLocalSpatial(activeSpatial: SnowglobeFrameData | null, eastM: number, northM: number) {
  if (!activeSpatial) return null;
  const u01 = Math.max(0, Math.min(1, eastM / (2 * SNOWGLOBE_RADIUS_M) + 0.5));
  const v01 = Math.max(0, Math.min(1, northM / (2 * SNOWGLOBE_RADIUS_M) + 0.5));
  const hasLocalLift = bilerpGrid(activeSpatial.liftMask64, FIELD_TEX_SIDE, u01, v01) >= LOCAL_LIFT_MASK_MIN;
  const cappedClm = hasLocalLift ? bilerpGrid(activeSpatial.cappedClimb64, FIELD_TEX_SIDE, u01, v01) : 0;
  const lclVal = bilerpGrid(activeSpatial.lclMsl64, FIELD_TEX_SIDE, u01, v01);
  const sp = activeSpatial.spatialWind?.windValid ? activeSpatial.spatialWind : null;
  const wU = sp ? bilerpGrid(sp.u10, WIND_GRID_SIDE, u01, v01) : null;
  const wV = sp ? bilerpGrid(sp.v10, WIND_GRID_SIDE, u01, v01) : null;
  return {
    liftM: hasLocalLift ? bilerpGrid(activeSpatial.liftMsl64, FIELD_TEX_SIDE, u01, v01) : null,
    dryLiftM: hasLocalLift ? bilerpGrid(activeSpatial.dryLiftMsl64, FIELD_TEX_SIDE, u01, v01) : null,
    rawWStar: hasLocalLift ? bilerpGrid(activeSpatial.climb64, FIELD_TEX_SIDE, u01, v01) : null,
    climb: hasLocalLift && cappedClm > MIN_CLIMB_MPS ? cappedClm : null,
    lclM: Number.isFinite(lclVal) && lclVal > LCL_FLOOR_MSL_M ? lclVal : null,
    wU: wU !== null && Number.isFinite(wU) ? wU : null,
    wV: wV !== null && Number.isFinite(wV) ? wV : null
  };
}

export function resolveSnowglobeRoutePlan(
  liveRoute: {
    readonly points: readonly Turnpoint[]; readonly cumulative?: readonly number[]; readonly startMs?: number;
    readonly speedMps: number; readonly legSpeedMps?: readonly (number | null)[]; readonly speedSpans?: readonly SpeedSpan[];
    readonly blockedAtM?: number | null;
  } | null,
  coldUrlQuery: { readonly route: string | null; readonly routeSpeed: number | null; readonly routeAt: string | null } | null,
  build: PinnedBuild | null,
  validMs: number | null
) {
  let points = liveRoute && liveRoute.points.length >= 2 ? liveRoute.points : null;
  let speedMps = liveRoute?.speedMps ?? (DEFAULT_SPEED_KMH / KPH_PER_MPS);
  let startMs = liveRoute?.startMs;
  if (!points && coldUrlQuery?.route) {
    points = decodeRoute(coldUrlQuery.route);
    if (coldUrlQuery.routeSpeed !== null) speedMps = coldUrlQuery.routeSpeed / KPH_PER_MPS;
  }
  if ((startMs === undefined || !Number.isFinite(startMs)) && coldUrlQuery?.routeAt && Number.isFinite(Date.parse(coldUrlQuery.routeAt))) {
    startMs = Date.parse(coldUrlQuery.routeAt);
  }
  if (!points || points.length < 2) return null;
  const cum = liveRoute?.cumulative && liveRoute.cumulative.length === points.length ? liveRoute.cumulative : cumulativeM(points);
  const totalM = cum[cum.length - 1] ?? 0;
  if (totalM <= 50) return null;

  const rawFrames = build ? renderedFrames(build.manifest) : [];
  const routeFrames: RouteFrame[] = rawFrames.map((fr, idx) => {
    const vMs = Date.parse(fr.validTime), nextMs = idx + 1 < rawFrames.length ? Date.parse(rawFrames[idx + 1]!.validTime) : NaN;
    return { id: fr.id, validMs: vMs, ...(Number.isFinite(nextMs) && nextMs > vMs ? { stepMs: nextMs - vMs } : {}) };
  });
  const baseStartMs = startMs !== undefined && Number.isFinite(startMs) ? startMs : (validMs ?? (routeFrames[0]?.validMs ?? Date.now()));
  const blockedAtM = liveRoute?.blockedAtM ?? null;

  const turnpoints = points.map((pt, i) => {
    const label = pt.name?.trim() || (i === 0 ? 'Start' : i === points!.length - 1 ? 'Goal' : `TP${i}`);
    const atM = cum[i] ?? 0;
    const dtMs = flightMs(cum, atM, Math.max(1, speedMps), liveRoute?.legSpeedMps, liveRoute?.speedSpans);
    const blocked = (blockedAtM !== null && atM > 0 && atM >= blockedAtM - 1e-3) || !Number.isFinite(dtMs);
    const etaMs = !blocked && Number.isFinite(dtMs) ? baseStartMs + dtMs : NaN;
    return { lat: pt.lat, lon: pt.lon, label, frameId: Number.isFinite(etaMs) ? nearestFrame(routeFrames, etaMs) : null, atM, blocked };
  });
  return { turnpoints, totalM };
}
