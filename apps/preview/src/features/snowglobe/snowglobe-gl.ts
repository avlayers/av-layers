import {
  CLIMB_BANDS,
  climbBandForNet,
  KNOTS_PER_MPS,
  peakNetClimbMps,
  WIND_SPEED_KNOT_THRESHOLDS
} from '@av/contracts/units';
import {
  STABLE_NONE,
  STABLE_SLIGHT,
  STABLE_SLIGHT_K,
  STABLE_STRONG,
  STABLE_STRONG_K,
  STABLE_UNKNOWN,
  SURFACE_STABILITY
} from '@av/contracts/wind-data';
import {
  LENSCHOW_F_MAX,
  lenschowNormalizedUpdraft,
  SINK_RATE_MPS,
  usableLiftDepthM
} from '@av/soaring';
import { potentialTemperatureK, THERMODYNAMIC_CONSTANTS } from '@av/thermodynamics';
import type { SnowglobeGlideState } from '../../app/snowglobe-state';
import { glidePath, moveLoss, sinkMs, solveGlide, type Settings as GlideSettings } from '../glide/glide-model';
import type { WindField } from '../glide/glide-wind';
import {
  FACE_SLOPE,
  LEE_CARRY,
  LEE_MIN_MPS,
  RIX_K,
  SINK_MPS as RIDGE_SINK_MPS,
  STABLE_MAX_MPS,
  TOO_STRONG_GUST_MPS,
  TOO_STRONG_MPS,
  WAKE_DROP_M,
  WAKE_MAX_M
} from '../ridge/ridge-rules';
import { FIT_CROSS, FIT_OFF, FIT_ON, FIT_PLAIN, launchFit, STRONG_MPS } from '../sites/launch-fit';
import {
  bilerpGrid,
  CLOUD_VOL_XZ,
  CLOUD_VOL_Y,
  WIND_GRID_SIDE,
  type SnowglobeFrameData,
  type SpatialWindGrid,
  type VerticalWindLevel
} from './snowglobe-data';
import {
  FIELD_TEX_SIDE,
  latLonToLocal,
  localToLatLon,
  SNOWGLOBE_EXAG,
  SNOWGLOBE_RADIUS_M,
  TERRAIN_GRID,
  type SnowglobeAirspaceRing,
  type SnowglobeAirspaceVolume,
  type SnowglobeLaunchPoi,
  type SnowglobeTerrain
} from './snowglobe-tiles';

const GLIDE_TEX_SIDE = 129;
const GLIDE_STEP_M = (2 * SNOWGLOBE_RADIUS_M) / (GLIDE_TEX_SIDE - 1);
const GLIDE_WIND_LEVELS: readonly number[] = [10, 80, 200, 400, 750, 1200, 1800, 2500, 3300, 4200, 5200];
const DEFAULT_GLIDE_SETTINGS: GlideSettings = { extraM: 10, ratio: 8, speedKmh: 36, extraSinkMs: 0, minArrival: 0 };
const IDLE_SLEEP_MS = 12_000;
const WIND_50M_T = Math.log(50 / 10) / Math.log(100 / 10);
const KELVIN_OFFSET = THERMODYNAMIC_CONSTANTS.kelvinOffset;

interface SnowglobeLayersState {
  readonly lift: boolean;
  readonly clouds: boolean;
  readonly wind: boolean;
  readonly ridge: boolean;
  readonly glide?: boolean;
  readonly glideRatio?: number;
  readonly glideSettings?: GlideSettings;
  readonly glideMode?: 'Forecast' | 'Still air';
  readonly glideStartMsl?: number | null;
  readonly airspace?: boolean;
  readonly reducedMotion?: boolean;
  readonly imperial: boolean;
}

export interface SnowglobeRouteTurnpoint {
  readonly lat: number;
  readonly lon: number;
  readonly label: string;
}

interface ScreenAnchor {
  readonly x: number;
  readonly y: number;
  readonly visible: boolean;
}

type WindSpeedTier = 'green' | 'white' | 'amber' | 'red';

interface WindClimbRungAnchor {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  readonly altitudeM: number;
  readonly u: number;
  readonly v: number;
  readonly speedMps: number;
  readonly tier: WindSpeedTier;
}

interface LaunchPoiAnchor {
  readonly idx: number;
  readonly x: number;
  readonly y: number;
}

interface PinnedLzAnchor {
  readonly x: number;
  readonly y: number;
  readonly u: number;
  readonly v: number;
  readonly speedMps: number;
  readonly tier: WindSpeedTier;
  readonly strong: boolean;
}

interface AirspaceLabelAnchor {
  readonly label: string;
  readonly kind: 'ctl' | 'nogo' | 'danger' | 'radio';
  readonly clips: boolean;
  readonly x: number;
  readonly y: number;
}

interface TurnpointLabelAnchor {
  readonly idx: number;
  readonly label: string;
  readonly active: boolean;
  readonly x: number;
  readonly y: number;
}

export interface SnowglobeAnchors {
  readonly lift: ScreenAnchor | null;
  readonly lcl: ScreenAnchor | null;
  readonly glideArrival: ScreenAnchor | null;
  readonly valleyLz: PinnedLzAnchor | null;
  readonly airspaces: readonly AirspaceLabelAnchor[];
  readonly turnpoints: readonly TurnpointLabelAnchor[];
  readonly windRungs: readonly WindClimbRungAnchor[];
  readonly pois: readonly LaunchPoiAnchor[];
  readonly compass: ReadonlyArray<{ readonly label: 'N' | 'E' | 'S' | 'W'; readonly x: number; readonly y: number; readonly visible: boolean }>;
}

interface SnowglobePointFocus {
  readonly eastM: number;
  readonly northM: number;
  readonly siteName?: string;
  readonly liftMslM?: number | null;
  readonly dryLiftMslM?: number | null;
  readonly lclMslM?: number | null;
  readonly climbMps?: number | null;
  readonly rawWStarMps?: number | null;
  readonly noLift?: boolean;
  readonly weatherHazard?: boolean;
  readonly weatherCaution?: boolean;
  readonly windSectors?: number;
  readonly windEstimated?: boolean;
  readonly surfaceWindFromDeg?: number | null;
  readonly surfaceWindMps?: number | null;
  readonly aloftWind?: { readonly mps: number; readonly fromDeg: number } | null;
  readonly launchGustKmh?: number | null;
  readonly pointLevels?: readonly VerticalWindLevel[];
  readonly animate?: boolean;
}

function pointInPartRings(eM: number, nM: number, rings: ReadonlyArray<SnowglobeAirspaceRing>): boolean {
  let inside = false;
  for (const ring of rings) {
    const pts = ring.points;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const a = pts[i]!, b = pts[j]!;
      if ((a[1] > nM) !== (b[1] > nM) && eM < ((b[0] - a[0]) * (nM - a[1])) / (b[1] - a[1]) + a[0]) {
        inside = !inside;
      }
    }
  }
  return inside;
}

function pointInAirspace(vol: SnowglobeAirspaceVolume, eM: number, nM: number): boolean {
  for (const part of vol.parts) {
    if (pointInPartRings(eM, nM, part)) return true;
  }
  return false;
}

function airspaceFloorAt(vol: SnowglobeAirspaceVolume, groundM: number): number {
  if (vol.surfaceFloor) return groundM;
  if (vol.floorAglM !== null) return groundM + vol.floorAglM;
  return vol.floorM;
}

function airspaceCeilingAt(vol: SnowglobeAirspaceVolume, groundM: number, floorM: number): number {
  const raw = vol.ceilingAglM !== null ? groundM + vol.ceilingAglM : vol.ceilingM;
  return Math.max(floorM + 80, raw);
}

type Mat4 = Float32Array;

function windTierId(speedMps: number): WindSpeedTier {
  const kt = speedMps * KNOTS_PER_MPS;
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.greenMaxKt) return 'green';
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt) return 'white';
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.yellowMaxKt) return 'amber';
  return 'red';
}

/** Windmark WMO wind-speed tier RGB (`green < 12.5 kt`, `white < 17.5 kt`, `amber < 27.5 kt`, `red >= 27.5 kt`). */
function windTierRgb(speedMps: number): [number, number, number] {
  const kt = speedMps * KNOTS_PER_MPS;
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.greenMaxKt) return [0.34, 0.91, 0.56];
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt) return [0.96, 0.98, 1.0];
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.yellowMaxKt) return [0.99, 0.76, 0.18];
  return [0.98, 0.36, 0.32];
}

/** Neutral launch wind pointer RGB when `launchFit` returns `FIT_PLAIN` (never emerald green). */
function plainLaunchWindRgb(speedMps: number): [number, number, number] {
  const kt = speedMps * KNOTS_PER_MPS;
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt) return [0.94, 0.97, 1.0];
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.yellowMaxKt) return [0.99, 0.76, 0.18];
  return [0.98, 0.36, 0.32];
}

function hexToRgb01(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16) / 255,
    parseInt(hex.slice(3, 5), 16) / 255,
    parseInt(hex.slice(5, 7), 16) / 255
  ];
}

/** Glide clearance RGB matching Windmark's 2D glide track (`red < 5 m`, `amber < 80 m`, `emerald-cyan >= 80 m`). */
function glideClearanceRgb(aglM: number): [number, number, number] {
  if (aglM <= 5) return [0.95, 0.30, 0.32];
  if (aglM < 80) {
    const t = (aglM - 5) / 75;
    return [0.97 - t * 0.05, 0.56 + t * 0.24, 0.16 + t * 0.06];
  }
  const hi = Math.min(1, (aglM - 80) / 550);
  return [0.22 - hi * 0.06, 0.86 + hi * 0.08, 0.62 + hi * 0.28];
}

/** Atmospheric streamline tint: low valley silver-mist vs upper TOL sky-ice, warming only in strong winds. */
function atmosphericFlowRgb(speedMps: number, highTier: boolean): [number, number, number] {
  const kt = speedMps * KNOTS_PER_MPS;
  if (kt >= WIND_SPEED_KNOT_THRESHOLDS.yellowMaxKt) return [0.98, 0.52, 0.44];
  if (kt >= WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt) return [0.98, 0.84, 0.46];
  return highTier ? [0.70, 0.89, 1.0] : [0.94, 0.97, 1.0];
}

const DEFAULT_MARGINAL_RGB = hexToRgb01(CLIMB_BANDS[0].color);

/** Windgram 6-band net-climb colour (`#3b82c4` marginal -> `#3ec483` light -> `#f2c12e` mod -> `#f58220` good -> `#e5484d` strong -> `#b91c5c` booming). */
function windgramClimbRgb(netClimbMps: number | null): [number, number, number] {
  const band = climbBandForNet(netClimbMps !== null && netClimbMps > 0 ? netClimbMps : 0.05);
  return band ? hexToRgb01(band.color) : DEFAULT_MARGINAL_RGB;
}

/** Evaluates Windgram Lenschow & Stephens (1980) net climb rate (m/s) at `zMsl` inside `[groundM, usableTopM]` using dry $z_i$. */
function lenschowNetClimbAt(
  zMsl: number,
  groundM: number,
  usableTopM: number,
  dryTopM: number,
  wStarMps: number,
  maxNetCapMps: number | null
): number {
  const usableDepthM = usableTopM - groundM;
  if (usableDepthM <= 10 || wStarMps <= 0 || wStarMps * LENSCHOW_F_MAX <= SINK_RATE_MPS) return 0;
  const dryDepthM = Math.max(usableDepthM, dryTopM - groundM);
  const unitCrit = usableLiftDepthM(1, wStarMps);
  const convDepthM = unitCrit !== null && unitCrit > 0 ? Math.max(usableDepthM, dryDepthM / unitCrit) : dryDepthM;
  const zeta = Math.max(0, Math.min(1, (zMsl - groundM) / Math.max(1, convDepthM)));
  const rawNet = Math.max(0, wStarMps * lenschowNormalizedUpdraft(zeta) - SINK_RATE_MPS);
  return maxNetCapMps !== null && maxNetCapMps >= 0 ? Math.min(rawNet, maxNetCapMps) : rawNet;
}

function mat4Perspective(fovRad: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovRad * 0.5);
  const nf = 1 / (near - far);
  const out = new Float32Array(16);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}

function mat4LookAt(ex: number, ey: number, ez: number, tx: number, ty: number, tz: number): Mat4 {
  let zx = ex - tx, zy = ey - ty, zz = ez - tz;
  let len = Math.hypot(zx, zy, zz) || 1;
  zx /= len; zy /= len; zz /= len;
  let xx = zz, xz = -zx;
  const xy = 0;
  len = Math.hypot(xx, xy, xz) || 1;
  xx /= len; xz /= len;
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  const out = new Float32Array(16);
  out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
  out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
  out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
  out[12] = -(xx * ex + xy * ey + xz * ez);
  out[13] = -(yx * ex + yy * ey + yz * ez);
  out[14] = -(zx * ex + zy * ey + zz * ez);
  out[15] = 1;
  return out;
}

function mat4Multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4]!, b1 = b[c * 4 + 1]!, b2 = b[c * 4 + 2]!, b3 = b[c * 4 + 3]!;
    out[c * 4] = a[0]! * b0 + a[4]! * b1 + a[8]! * b2 + a[12]! * b3;
    out[c * 4 + 1] = a[1]! * b0 + a[5]! * b1 + a[9]! * b2 + a[13]! * b3;
    out[c * 4 + 2] = a[2]! * b0 + a[6]! * b1 + a[10]! * b2 + a[14]! * b3;
    out[c * 4 + 3] = a[3]! * b0 + a[7]! * b1 + a[11]! * b2 + a[15]! * b3;
  }
  return out;
}

function mat4Invert(m: Mat4): Mat4 {
  const a00 = m[0]!, a01 = m[1]!, a02 = m[2]!, a03 = m[3]!;
  const a10 = m[4]!, a11 = m[5]!, a12 = m[6]!, a13 = m[7]!;
  const a20 = m[8]!, a21 = m[9]!, a22 = m[10]!, a23 = m[11]!;
  const a30 = m[12]!, a31 = m[13]!, a32 = m[14]!, a33 = m[15]!;
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return new Float32Array(16);
  det = 1 / det;
  const out = new Float32Array(16);
  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return out;
}

function projectToCss(vp: Mat4, wx: number, wy: number, wz: number, cssW: number, cssH: number): ScreenAnchor {
  const cx = vp[0]! * wx + vp[4]! * wy + vp[8]! * wz + vp[12]!;
  const cy = vp[1]! * wx + vp[5]! * wy + vp[9]! * wz + vp[13]!;
  const cw = vp[3]! * wx + vp[7]! * wy + vp[11]! * wz + vp[15]!;
  if (cw <= 0.01) return { x: 0, y: 0, visible: false };
  const ndcX = cx / cw, ndcY = cy / cw;
  const x = (ndcX * 0.5 + 0.5) * cssW;
  const y = (-ndcY * 0.5 + 0.5) * cssH;
  const visible = ndcX >= -0.96 && ndcX <= 0.96 && ndcY >= -0.92 && ndcY <= 0.92;
  return { x, y, visible };
}

function compileProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
  const compile = (type: number, src: string) => {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const info = gl.getShaderInfoLog(sh) ?? 'Shader compile failed';
      gl.deleteShader(sh);
      throw new Error(info);
    }
    return sh;
  };
  const vs = compile(gl.VERTEX_SHADER, vsSrc);
  const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog) ?? 'Program link failed';
    gl.deleteProgram(prog);
    throw new Error(info);
  }
  return prog;
}

const SKY_VS = `#version 300 es
out vec2 vNdc;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vNdc = p * 2.0 - 1.0;
  gl_Position = vec4(vNdc, 0.9999, 1.0);
}`;

const SKY_FS = `#version 300 es
precision highp float;
in vec2 vNdc;
uniform mat4 uInvVP;
uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform float uSunElDeg;
out vec4 fragColor;
void main() {
  vec4 farP = uInvVP * vec4(vNdc, 1.0, 1.0);
  vec3 dir = normalize(farP.xyz / farP.w - uCamPos);
  vec3 sun = normalize(uSunDir);
  float up = clamp(dir.y, -0.45, 1.0);
  float day = smoothstep(-4.0, 26.0, uSunElDeg);
  float golden = smoothstep(24.0, 1.0, uSunElDeg) * smoothstep(-5.0, 2.0, uSunElDeg);
  float mu = max(dot(dir, sun), 0.0);

  vec3 zenith = mix(vec3(0.05, 0.09, 0.19), vec3(0.14, 0.37, 0.73), day);
  zenith = mix(zenith, vec3(0.18, 0.33, 0.61), golden * 0.52);
  vec3 horizon = mix(vec3(0.13, 0.19, 0.29), vec3(0.71, 0.84, 0.96), day);
  horizon = mix(horizon, vec3(0.96, 0.72, 0.50), golden * 0.68);
  // Warm Mie forward-scattered horizon glow toward the sun
  horizon += mix(vec3(0.22, 0.11, 0.04), vec3(0.16, 0.15, 0.12), day) * pow(mu, 4.0) * smoothstep(-3.0, 8.0, uSunElDeg);

  // Distant Rayleigh-hazed alpine earth silhouette below the optical horizon so the 30 km terrain melts into an endless world
  vec3 farFoothills = mix(vec3(0.07, 0.10, 0.16), vec3(0.45, 0.58, 0.74), day);
  farFoothills = mix(farFoothills, vec3(0.56, 0.52, 0.56), golden * 0.38);

  vec3 col = up >= 0.0
    ? mix(horizon, zenith, pow(up, 0.58))
    : mix(horizon, farFoothills, smoothstep(0.0, -0.15, up));

  vec3 sunTint = mix(vec3(1.0, 0.62, 0.32), vec3(1.0, 0.97, 0.90), day);
  float sunAbove = smoothstep(-3.0, 2.0, uSunElDeg) * smoothstep(-0.02, 0.03, dir.y);
  col += sunTint * sunAbove * (pow(mu, 10.0) * 0.13 + pow(mu, 96.0) * 0.34 + smoothstep(0.99935, 0.99985, mu) * 0.85);
  fragColor = vec4(col, 1.0);
}`;

const TERRAIN_VS = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aElevAo; // x: elevM, y: cavity/ridge ambient occlusion
uniform mat4 uVP;
out vec3 vWorld;
out vec3 vNormal;
out float vElevM;
out float vAo;
void main() {
  vWorld = aPos;
  vNormal = aNormal;
  vElevM = aElevAo.x;
  vAo = aElevAo.y;
  gl_Position = uVP * vec4(aPos, 1.0);
}`;

const TERRAIN_FS = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec3 vWorld;
in vec3 vNormal;
in float vElevM;
in float vAo;
uniform float uRadius;
uniform float uMinElevM;
uniform float uMaxElevM;
uniform vec3 uSunDir;
uniform float uSunElDeg;
uniform vec3 uCamPos;
uniform sampler2D uSatTex;
uniform float uSatReady;
uniform sampler2D uLiftTex;
uniform float uShowLift;
uniform sampler2D uGlideTex;
uniform float uShowGlide;
uniform float uGlideReady;
uniform sampler3D uCloudTex;
uniform float uShowClouds;
uniform float uHasClouds;
uniform float uCloudMinM;
uniform float uCloudMaxM;
uniform vec2 uTargetXZ;
uniform vec2 uHoverXZ;
uniform float uHoverActive;
out vec4 fragColor;

vec3 horizonSkyColor(vec3 dir, vec3 sun) {
  float up = clamp(dir.y, -0.45, 1.0);
  float day = smoothstep(-4.0, 26.0, uSunElDeg);
  float golden = smoothstep(24.0, 1.0, uSunElDeg) * smoothstep(-5.0, 2.0, uSunElDeg);
  float mu = max(dot(dir, sun), 0.0);
  vec3 zenith = mix(vec3(0.05, 0.09, 0.19), vec3(0.14, 0.37, 0.73), day);
  zenith = mix(zenith, vec3(0.18, 0.33, 0.61), golden * 0.52);
  vec3 horizon = mix(vec3(0.13, 0.19, 0.29), vec3(0.71, 0.84, 0.96), day);
  horizon = mix(horizon, vec3(0.96, 0.72, 0.50), golden * 0.68);
  horizon += mix(vec3(0.22, 0.11, 0.04), vec3(0.16, 0.15, 0.12), day) * pow(mu, 4.0) * smoothstep(-3.0, 8.0, uSunElDeg);
  vec3 farFoothills = mix(vec3(0.07, 0.10, 0.16), vec3(0.45, 0.58, 0.74), day);
  farFoothills = mix(farFoothills, vec3(0.56, 0.52, 0.56), golden * 0.38);
  return up >= 0.0
    ? mix(horizon, zenith, pow(up, 0.58))
    : mix(horizon, farFoothills, smoothstep(0.0, -0.15, up));
}

// Exact Windgram 6-band net-climb palette in GLSL (CLIMB_BANDS: 0.75 / 1.5 / 2.5 / 3.5 / 4.5 m/s)
vec3 windgramClimbVec(float netClimb) {
  float net = max(0.05, netClimb);
  if (net < 0.75) return vec3(0.231, 0.510, 0.769);
  if (net < 1.50) return vec3(0.243, 0.769, 0.514);
  if (net < 2.50) return vec3(0.949, 0.757, 0.180);
  if (net < 3.50) return vec3(0.961, 0.510, 0.125);
  if (net < 4.50) return vec3(0.898, 0.282, 0.302);
  return vec3(0.725, 0.110, 0.361);
}

vec3 reliefAlbedo(float elevM, float slope) {
  float t = clamp((elevM - uMinElevM) / max(250.0, uMaxElevM - uMinElevM), 0.0, 1.0);
  vec3 valley = vec3(0.22, 0.34, 0.21);
  vec3 meadow = vec3(0.35, 0.44, 0.27);
  vec3 rock = vec3(0.49, 0.47, 0.44);
  vec3 snow = vec3(0.90, 0.93, 0.96);
  vec3 c = mix(valley, meadow, smoothstep(0.0, 0.38, t));
  c = mix(c, rock, smoothstep(0.30, 0.74, t + slope * 0.30));
  c = mix(c, snow, smoothstep(0.76, 0.95, t - slope * 0.14));
  return c;
}

float cloudShadowAt(vec3 worldPos, float elevM) {
  if (uShowClouds < 0.5 || uHasClouds < 0.5 || uSunDir.y <= 0.06) return 1.0;
  vec3 sun = normalize(uSunDir);
  float occ = 0.0;
  for (int i = 1; i <= 6; i++) {
    float distM = float(i) * 410.0;
    float sampleAltM = elevM + sun.y * distM;
    if (sampleAltM < uCloudMinM || sampleAltM > uCloudMaxM) continue;
    float eastM = worldPos.x + sun.x * distM;
    float northM = -worldPos.z - sun.z * distM;
    vec3 uvw = vec3(
      eastM / (2.0 * uRadius) + 0.5,
      northM / (2.0 * uRadius) + 0.5,
      (sampleAltM - uCloudMinM) / max(100.0, uCloudMaxM - uCloudMinM)
    );
    if (all(greaterThanEqual(uvw, vec3(0.0))) && all(lessThanEqual(uvw, vec3(1.0)))) {
      vec2 cg = texture(uCloudTex, uvw).rg;
      float weight = cg.g > 0.84 ? 0.10 : 0.46;
      occ += cg.r * weight;
    }
  }
  return clamp(1.0 - occ, 0.32, 1.0);
}

void main() {
  float r = length(vWorld.xz);
  if (r > uRadius) discard;

  vec2 uv = vec2(vWorld.x / (2.0 * uRadius) + 0.5, -vWorld.z / (2.0 * uRadius) + 0.5);
  vec3 N = normalize(vNormal);
  vec3 sun = normalize(uSunDir);
  vec3 toFrag = vWorld - uCamPos;
  float camDistM = length(toFrag);
  vec3 viewRay = toFrag / max(camDistM, 1.0);

  float slope = 1.0 - clamp(N.y, 0.0, 1.0);
  vec3 baseCol = reliefAlbedo(vElevM, slope);
  float waterMask = 0.0;
  if (uSatReady > 0.5) {
    vec3 sat = texture(uSatTex, uv).rgb;
    // Gentle daylight exposure & natural vibrance lift so dark satellite forests read like real sunlit foliage
    float satLuma = dot(sat, vec3(0.299, 0.587, 0.114));
    vec3 lifted = pow(max(sat, vec3(0.0)), vec3(0.88)) * 1.10;
    lifted = mix(vec3(dot(lifted, vec3(0.299, 0.587, 0.114))), lifted, 1.14);
    baseCol = mix(baseCol, clamp(lifted, 0.0, 1.0), uSatReady);
    waterMask = smoothstep(0.022, 0.004, slope)
      * smoothstep(0.008, 0.045, (sat.b - sat.r) + (sat.g - sat.r) * 0.35)
      * (1.0 - smoothstep(0.32, 0.55, satLuma));
  }

  float daylight = smoothstep(-0.08, 0.16, sun.y);
  float ndl = max(dot(N, sun), 0.0) * daylight;
  float shadow = cloudShadowAt(vWorld, vElevM);
  float skyFill = (mix(0.24, 0.44, daylight) + 0.18 * N.y) * vAo;
  float sunWarm = smoothstep(0.42, 0.05, sun.y);
  vec3 sunCol = mix(vec3(1.06, 1.02, 0.96), vec3(1.14, 0.86, 0.62), sunWarm);
  // Warm ground-bounce on steep sunlit rock cliffs + cool Rayleigh sky dome in shaded canyons
  float bounce = (1.0 - N.y) * 0.14 * daylight;
  vec3 lit = baseCol * (vec3(0.66, 0.80, 0.99) * skyFill + vec3(0.88, 0.78, 0.64) * bounce + sunCol * ndl * 0.94 * shadow);

  // Subtle physical Fresnel sky reflection & sun glint on flat alpine lakes and rivers
  if (waterMask > 0.02) {
    vec3 refl = reflect(viewRay, N);
    float fres = 0.04 + 0.42 * pow(1.0 - max(dot(-viewRay, N), 0.0), 4.0);
    float spec = pow(max(dot(refl, sun), 0.0), 140.0) * shadow * daylight;
    lit = mix(lit, horizonSkyColor(vec3(refl.x, abs(refl.y) * 0.45 + 0.05, refl.z), sun), waterMask * fres * 0.65);
    lit += sunCol * spec * waterMask * 0.65;
  }

  // Subtle Top-of-Lift mountain-slope iso-contour on high peaks reaching pilotCeiling-capped TOL
  if (uShowLift > 0.5) {
    vec4 liftCell = texture(uLiftTex, uv);
    float liftM = liftCell.r;
    float liftMask = liftCell.g;
    float cappedNet = liftCell.b;
    if (liftMask > 0.45 && cappedNet > 0.02) {
      float diffM = vElevM - liftM;
      float aboveTol = smoothstep(0.0, 130.0, diffM);
      float luma = dot(lit, vec3(0.299, 0.587, 0.114));
      lit = mix(lit, mix(vec3(luma), vec3(0.44, 0.54, 0.68), 0.22), aboveTol * 0.22);

      float fwM = max(fwidth(diffM), 2.4);
      float shoreCore = 1.0 - smoothstep(0.0, fwM * 1.25, abs(diffM));
      vec3 climbCol = windgramClimbVec(cappedNet);
      lit = mix(lit, climbCol, shoreCore * 0.72);
    }
  }

  // Full 3D Terrain-Avoiding Reachable Glide Ring draped across valleys & mountain passes
  if (uShowGlide > 0.5 && uGlideReady > 0.5) {
    float glideM = texture(uGlideTex, uv).r;
    float fwG = max(fwidth(glideM), 1.6);
    float outsideMask = 1.0 - smoothstep(-fwG * 1.4, fwG * 0.6, glideM);
    lit *= mix(1.0, 0.89, outsideMask);

    if (glideM > -fwG * 3.0) {
      float lowFrac = smoothstep(8.0, 58.0, max(glideM, 0.0));
      vec3 ringTint = mix(vec3(0.99, 0.64, 0.14), vec3(0.14, 0.94, 0.68), lowFrac);
      float innerRim = smoothstep(-fwG, 0.0, glideM) * exp(-max(glideM, 0.0) / 145.0);
      lit = mix(lit, ringTint, innerRim * 0.24);

      float outerCaseG = 1.0 - smoothstep(fwG * 1.25, fwG * 2.65, abs(glideM));
      float ringLine = 1.0 - smoothstep(0.0, fwG * 1.55, abs(glideM));
      float ringHot = 1.0 - smoothstep(0.0, fwG * 0.65, abs(glideM));
      lit = mix(lit, vec3(0.02, 0.12, 0.11), outerCaseG * 0.58);
      lit = mix(lit, vec3(0.16, 0.96, 0.72), ringLine * 0.94);
      lit = mix(lit, vec3(0.86, 1.0, 0.95), ringHot * 0.62);
    }
  }

  // Terrain hover reticle: solid crosshair inside reachable glide ring, dashed marker ring outside
  if (uHoverActive > 0.5) {
    vec2 hd = vWorld.xz - uHoverXZ;
    float hr = length(hd);
    float distFromLaunch = length(uHoverXZ - uTargetXZ);
    if (hr < 260.0 && distFromLaunch > 120.0) {
      vec3 hoverCol = vec3(0.98, 0.49, 0.12);
      bool isArrivalPin = false;
      if (uShowGlide > 0.5 && uGlideReady > 0.5 && distFromLaunch > 200.0) {
        vec2 hoverUv = vec2(uHoverXZ.x / (2.0 * uRadius) + 0.5, -uHoverXZ.y / (2.0 * uRadius) + 0.5);
        float hGlideM = texture(uGlideTex, hoverUv).r;
        if (hGlideM >= 0.0) {
          isArrivalPin = true;
          hoverCol = hGlideM < 50.0 ? vec3(0.99, 0.68, 0.16) : vec3(0.18, 0.96, 0.74);
        }
      }
      float fwH = max(fwidth(hr), 2.8);
      float hMask = 0.0;
      if (isArrivalPin) {
        float hRing = 1.0 - smoothstep(0.0, fwH * 1.5, abs(hr - 132.0));
        float crossX = (1.0 - smoothstep(0.0, fwH * 1.2, abs(hd.x))) * (1.0 - smoothstep(75.0, 92.0, abs(hd.y)));
        float crossZ = (1.0 - smoothstep(0.0, fwH * 1.2, abs(hd.y))) * (1.0 - smoothstep(75.0, 92.0, abs(hd.x)));
        hMask = clamp(hRing * 0.90 + max(crossX, crossZ) * 0.82, 0.0, 1.0);
      } else {
        float hAng = atan(hd.y, hd.x);
        float hDash = smoothstep(-0.1, 0.2, sin(hAng * 6.0));
        float hRing = (1.0 - smoothstep(0.0, fwH * 1.5, abs(hr - 135.0))) * hDash;
        float hDot = 1.0 - smoothstep(10.0, 22.0, hr);
        hMask = clamp(hRing * 0.86 + hDot * 0.68, 0.0, 1.0);
      }
      lit = mix(lit, hoverCol, hMask);
    }
  }

  // Cased launch marker ring (--av-marker amber-orange with white/dark contrast halo)
  {
    float tr = length(vWorld.xz - uTargetXZ);
    if (tr < 260.0) {
      float ringR = 175.0;
      float fwT = max(fwidth(tr), 2.8);
      float outerCase = 1.0 - smoothstep(fwT * 1.5, fwT * 3.0, abs(tr - ringR));
      float markerBand = 1.0 - smoothstep(0.0, fwT * 1.65, abs(tr - ringR));
      float innerHalo = 1.0 - smoothstep(0.0, fwT * 0.65, abs(tr - ringR));
      float dotCase = 1.0 - smoothstep(20.0, 34.0, tr);
      float centerDot = 1.0 - smoothstep(12.0, 23.0, tr);

      lit = mix(lit, vec3(0.06, 0.09, 0.16), max(outerCase, dotCase) * 0.68);
      lit = mix(lit, vec3(0.98, 0.45, 0.09), clamp(markerBand * 0.96 + centerDot * 0.94, 0.0, 1.0));
      lit = mix(lit, vec3(1.0, 0.97, 0.92), innerHalo * 0.65);
    }
  }

  // Physical Rayleigh + valley-depth aerial perspective melting seamlessly into the endless alpine horizon
  vec3 hazeSky = horizonSkyColor(viewRay, sun);
  float valleyDepth = 1.0 - clamp((vElevM - uMinElevM) / max(300.0, uMaxElevM - uMinElevM), 0.0, 1.0);
  float distFog = (1.0 - exp(-camDistM * 0.000042)) * (0.72 + 0.36 * valleyDepth);
  float rimMelt = smoothstep(uRadius * 0.60, uRadius * 0.996, r);
  float totalHaze = clamp(max(distFog * 0.68, pow(rimMelt, 1.28)), 0.0, 1.0);
  lit = mix(lit, hazeSky, totalHaze);

  fragColor = vec4(lit, 1.0);
}`;

const LINE_VS = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aColor;
uniform mat4 uVP;
out vec4 vColor;
void main() {
  vColor = aColor;
  gl_Position = uVP * vec4(aPos, 1.0);
}`;

const LINE_FS = `#version 300 es
precision mediump float;
in vec4 vColor;
out vec4 fragColor;
void main() {
  fragColor = vColor;
}`;

/**
 * Volumetric Fresnel-feathered 3D wind-drifted thermal column shader:
 * Renders curved, wind-tilted buoyant thermal tubes with soft zero-hard-edge Fresnel silhouette falloff
 * and upward-traveling lift pulse rings whose cadence scales with true net climb rate (m/s).
 */
const THERMAL_VS = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aColor;
layout(location = 3) in vec3 aMeta; // x: heightFrac (0..1), y: baseAlpha, z: pulseSpeed
uniform mat4 uVP;
out vec3 vWorld;
out vec3 vNormal;
out vec3 vColor;
out vec3 vMeta;
void main() {
  vWorld = aPos;
  vNormal = aNormal;
  vColor = aColor;
  vMeta = aMeta;
  gl_Position = uVP * vec4(aPos, 1.0);
}`;

const THERMAL_FS = `#version 300 es
precision highp float;
in vec3 vWorld;
in vec3 vNormal;
in vec3 vColor;
in vec3 vMeta;
uniform vec3 uCamPos;
uniform float uTimeSec;
uniform float uRadius;
out vec4 fragColor;
void main() {
  vec3 V = normalize(uCamPos - vWorld);
  vec3 N = normalize(vNormal);
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float coreProfile = pow(ndv, 1.65);
  float h = vMeta.x;
  float endFeather = smoothstep(0.0, 0.045, h) * (1.0 - 0.30 * smoothstep(0.90, 1.0, h));
  // Upward-pumping buoyant lift rings along the tilted thermal column
  float wave = 0.5 + 0.5 * sin(h * 17.0 - uTimeSec * vMeta.z);
  float liftPulse = pow(wave, 5.5);
  float horizonFade = smoothstep(uRadius * 0.92, uRadius * 0.54, length(vWorld.xz));
  float alpha = vMeta.y * coreProfile * endFeather * (0.76 + 0.40 * liftPulse) * horizonFade;
  if (alpha < 0.004) discard;
  vec3 col = mix(vColor, min(vec3(1.0), vColor * 1.30 + 0.20), liftPulse * 0.58 + pow(ndv, 3.5) * 0.18);
  fragColor = vec4(col, clamp(alpha, 0.0, 0.93));
}`;

/**
 * Atmospheric wind-filament shader:
 * Soft Gaussian core with head-on view-alignment fade (`uCamPos`) and horizon fade
 * so segments aimed along the camera axis attenuate smoothly.
 */
const STREAM_VS = `#version 300 es
layout(location = 0) in vec3 aPrev;
layout(location = 1) in vec3 aCurr;
layout(location = 2) in vec3 aColor;
layout(location = 3) in vec3 aMeta; // x: end (0..1), y: side (-1..1), z: alpha (0..1)
uniform mat4 uVP;
uniform vec2 uViewportCss;
uniform vec3 uCamPos;
uniform float uRadius;
out vec3 vColor;
out float vSideNorm;
out float vAlpha;
void main() {
  if (aMeta.z <= 0.002) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vAlpha = 0.0;
    vSideNorm = 0.0;
    vColor = vec3(1.0);
    return;
  }
  vec3 segVec = aCurr - aPrev;
  float segLen3 = length(segVec);
  vec3 midWorld = mix(aPrev, aCurr, 0.5);
  vec3 viewDir = normalize(midWorld - uCamPos);
  vec3 segDir = segLen3 > 0.1 ? segVec / segLen3 : vec3(1.0, 0.0, 0.0);
  // Anti-laser foreshortening fade: segments pointing straight toward/away from camera fade smoothly to 0
  float sideView = smoothstep(0.18, 0.54, length(cross(segDir, viewDir)));
  float horizonFade = smoothstep(uRadius * 0.94, uRadius * 0.56, length(midWorld.xz));
  float effAlpha = aMeta.z * sideView * horizonFade;
  if (effAlpha <= 0.003) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vAlpha = 0.0;
    vSideNorm = 0.0;
    vColor = vec3(1.0);
    return;
  }
  vec4 c0 = uVP * vec4(aPrev, 1.0);
  vec4 c1 = uVP * vec4(aCurr, 1.0);
  if (c0.w <= 0.1 || c1.w <= 0.1) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vAlpha = 0.0;
    vSideNorm = 0.0;
    vColor = vec3(1.0);
    return;
  }
  vec2 p0 = (c0.xy / c0.w) * 0.5 * uViewportCss;
  vec2 p1 = (c1.xy / c1.w) * 0.5 * uViewportCss;
  vec2 d = p1 - p0;
  float len = length(d);
  // Also fade ultra-short screen-projected segments so foreshortened stubs never stack into bright dots
  float screenFade = smoothstep(0.8, 3.8, len);
  vec2 dir = len > 0.04 ? d / len : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);

  float extPx = 1.45;
  vec4 baseClip = mix(c0, c1, aMeta.x);
  vec2 offsetNdc = (nrm * (aMeta.y * extPx)) / (0.5 * max(uViewportCss, vec2(1.0)));
  gl_Position = vec4(baseClip.xy + offsetNdc * baseClip.w, baseClip.z, baseClip.w);
  vColor = aColor;
  vSideNorm = aMeta.y;
  vAlpha = effAlpha * screenFade;
}`;

const STREAM_FS = `#version 300 es
precision highp float;
in vec3 vColor;
in float vSideNorm;
in float vAlpha;
out vec4 fragColor;
void main() {
  if (vAlpha <= 0.003) discard;
  float d = abs(vSideNorm);
  float mist = exp(-d * d * 3.1) * (1.0 - smoothstep(0.72, 1.0, d));
  float outA = vAlpha * mist;
  if (outA <= 0.003) discard;
  fragColor = vec4(vColor, outA);
}`;

const CLOUD_FS = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 vNdc;
uniform mat4 uInvVP;
uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform float uSunElDeg;
uniform float uRadius;
uniform float uRefElevM;
uniform float uExag;
uniform float uShowClouds;
uniform float uHasClouds;
uniform float uCloudMinM;
uniform float uCloudMaxM;
uniform float uLclM;
uniform float uCloudOnLaunch;
uniform int uSteps;
uniform sampler3D uCloudTex;
uniform sampler2D uTerrainTex;
out vec4 fragColor;

bool intersectCloudCylinder(vec3 ro, vec3 rd, float R, float yMin, float yMax, out float t0, out float t1) {
  float a = dot(rd.xz, rd.xz);
  float tc0 = 0.0, tc1 = 1e9;
  if (a > 1e-6) {
    float b = dot(ro.xz, rd.xz);
    float c = dot(ro.xz, ro.xz) - R * R;
    float h = b * b - a * c;
    if (h < 0.0) return false;
    float s = sqrt(h);
    tc0 = (-b - s) / a;
    tc1 = (-b + s) / a;
  } else if (dot(ro.xz, ro.xz) > R * R) {
    return false;
  }
  float ty0 = -1e9, ty1 = 1e9;
  if (abs(rd.y) > 1e-5) {
    float ya = (yMin - ro.y) / rd.y;
    float yb = (yMax - ro.y) / rd.y;
    ty0 = min(ya, yb);
    ty1 = max(ya, yb);
  } else if (ro.y < yMin || ro.y > yMax) {
    return false;
  }
  t0 = max(0.0, max(tc0, ty0));
  t1 = min(tc1, ty1);
  return t1 > t0;
}

float hash31(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}

float noise3(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash31(i), hash31(i + vec3(1, 0, 0)), f.x),
        mix(hash31(i + vec3(0, 1, 0)), hash31(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hash31(i + vec3(0, 0, 1)), hash31(i + vec3(1, 0, 1)), f.x),
        mix(hash31(i + vec3(0, 1, 1)), hash31(i + vec3(1, 1, 1)), f.x), f.y),
    f.z
  );
}

// Smooth 3-octave FBM puff detail (alias-free rounded billows without sharp stipple creases)
float cauliflowerDetail(vec3 worldPos) {
  vec3 p = worldPos * 0.0019;
  float f1 = noise3(p);
  float f2 = noise3(p * 2.05 + 7.1);
  float f3 = noise3(p * 3.8 + 3.7);
  return f1 * 0.62 + f2 * 0.29 + f3 * 0.09;
}

vec3 cloudHorizonSky(vec3 dir) {
  float up = clamp(dir.y, -0.35, 1.0);
  float day = smoothstep(-4.0, 26.0, uSunElDeg);
  float golden = smoothstep(24.0, 1.0, uSunElDeg) * smoothstep(-5.0, 2.0, uSunElDeg);
  vec3 zenith = mix(vec3(0.06, 0.10, 0.20), vec3(0.15, 0.39, 0.74), day);
  zenith = mix(zenith, vec3(0.19, 0.34, 0.62), golden * 0.55);
  vec3 horizon = mix(vec3(0.12, 0.18, 0.28), vec3(0.66, 0.82, 0.95), day);
  horizon = mix(horizon, vec3(0.95, 0.69, 0.47), golden * 0.68);
  return up >= 0.0 ? mix(horizon, zenith, pow(up, 0.62)) : horizon;
}

vec2 sampleCloudField(vec3 worldPos) {
  float r = length(worldPos.xz);
  if (r > uRadius * 0.94) return vec2(0.0);
  float altM = worldPos.y / uExag + uRefElevM;
  if (altM < uCloudMinM || altM > uCloudMaxM) return vec2(0.0);
  vec2 uv = vec2(worldPos.x / (2.0 * uRadius) + 0.5, -worldPos.z / (2.0 * uRadius) + 0.5);
  float terrM = texture(uTerrainTex, uv).r;
  if (altM <= terrM + 4.0) return vec2(0.0);
  float zNorm = (altM - uCloudMinM) / max(100.0, uCloudMaxM - uCloudMinM);
  vec2 cg = texture(uCloudTex, vec3(uv, zNorm)).rg;
  if (cg.r <= 0.012) return vec2(0.0);

  float detail = cauliflowerDetail(worldPos);
  float erodeStrength = cg.g < 0.20 ? 0.05 : (cg.g > 0.84 ? 0.34 : 0.32);
  float eroded = smoothstep(0.04, 0.82, cg.r - (1.0 - detail) * erodeStrength);
  eroded *= eroded * (3.0 - 2.0 * eroded);
  float rimFade = smoothstep(0.94, 0.62, r / uRadius);
  float groundFeather = smoothstep(4.0, 36.0, altM - terrM);
  return vec2(eroded * groundFeather * rimFade, cg.g);
}

void main() {
  if (uShowClouds < 0.5 || uHasClouds < 0.5) discard;
  vec4 farP = uInvVP * vec4(vNdc, 1.0, 1.0);
  vec3 rd = normalize(farP.xyz / farP.w - uCamPos);
  vec3 ro = uCamPos;

  float yMin = (uCloudMinM - uRefElevM) * uExag;
  float yMax = (uCloudMaxM - uRefElevM) * uExag;
  float ty0, ty1;
  if (!intersectCloudCylinder(ro, rd, uRadius * 0.95, yMin, yMax, ty0, ty1)) discard;
  vec3 sun = normalize(uSunDir);

  vec3 accumCol = vec3(0.0);
  float trans = 1.0;

  if (ty1 > ty0) {
    float maxReach = min(ty1, ty0 + 18500.0);
    // Interleaved gradient noise jitter with progressive 38..155 m raymarch step length
    float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float dtNear = 44.0;
    float t = ty0 + jitter * dtNear;
    vec3 skyHazeCol = cloudHorizonSky(rd);

    float cosTheta = dot(rd, sun);
    // Dual-lobe Henyey-Greenstein Mie forward silver-lining + soft backscatter
    float forwardMie = pow(max(cosTheta, 0.0), 6.0) * 0.85 + pow(max(cosTheta, 0.0), 24.0) * 0.65;
    float backScatter = 0.55 + 0.20 * max(-cosTheta, 0.0);
    float phase = backScatter + forwardMie;

    float sunWarm = smoothstep(0.38, 0.04, sun.y);
    float dayScale = smoothstep(-0.10, 0.14, sun.y);
    float dawnLift = smoothstep(-0.08, 0.04, sun.y);
    vec3 sunLitTop = mix(vec3(0.45, 0.52, 0.64), mix(vec3(1.06, 1.05, 1.05), vec3(1.08, 0.90, 0.74), sunWarm * 0.75), dayScale);
    vec3 cuBaseShade = mix(vec3(0.18, 0.22, 0.31), mix(vec3(0.34, 0.42, 0.55), vec3(0.36, 0.40, 0.52), sunWarm), dayScale);
    vec3 cuFlatBelly = mix(vec3(0.15, 0.19, 0.27), mix(vec3(0.26, 0.34, 0.47), vec3(0.29, 0.33, 0.45), sunWarm), dayScale);
    vec3 odBaseShade = mix(vec3(0.14, 0.18, 0.26), vec3(0.23, 0.30, 0.42), dayScale);
    vec3 fogTopCol = mix(vec3(0.48, 0.55, 0.66), mix(vec3(0.96, 0.98, 1.02), vec3(0.98, 0.91, 0.84), sunWarm * 0.45), dawnLift);
    vec3 fogBellyCol = mix(vec3(0.30, 0.36, 0.46), vec3(0.68, 0.76, 0.86), dawnLift);

    for (int i = 0; i < 140; i++) {
      if (i >= uSteps || t > maxReach || trans < 0.022) break;
      float dt = mix(38.0, 155.0, float(i) / float(max(uSteps, 1)));
      vec3 pos = ro + rd * t;
      vec2 uv = vec2(pos.x / (2.0 * uRadius) + 0.5, -pos.z / (2.0 * uRadius) + 0.5);
      if (all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0)))) {
        float groundY = (texture(uTerrainTex, uv).r - uRefElevM) * uExag;
        if (pos.y < groundY) break;
      }

      vec2 cg = sampleCloudField(pos);
      float camPocket = uCloudOnLaunch > 0.5 ? smoothstep(110.0, 460.0, t) : smoothstep(850.0, 2100.0, t);
      float d = cg.x * camPocket;
      if (d > 0.010) {
        float regime = cg.y;
        float altM = pos.y / uExag + uRefElevM;
        float altFrac = clamp((altM - uCloudMinM) / max(150.0, uCloudMaxM - uCloudMinM), 0.0, 1.0);
        vec3 sampleCol;
        float extCoeff;

        if (regime < 0.20) {
          // Valley Fog / Low Stratus Sea
          float upperOcc = sampleCloudField(pos + vec3(0.0, 95.0, 0.0)).x + sampleCloudField(pos + vec3(0.0, 210.0, 0.0)).x;
          float skyOpen = exp(-upperOcc * 0.85);
          sampleCol = mix(fogBellyCol, fogTopCol, clamp(skyOpen * 0.88 + forwardMie * 0.18, 0.0, 1.05));
          extCoeff = 0.020;
        } else if (regime > 0.84) {
          // High Wind-Streaked Cirrus
          float iceOcc = sampleCloudField(pos + sun * 220.0).x;
          float iceLit = exp(-iceOcc * 0.4);
          sampleCol = mix(vec3(0.76, 0.84, 0.95) * dawnLift, sunLitTop, clamp(iceLit * 0.75 + forwardMie * 0.35, 0.0, 1.08));
          extCoeff = 0.0032;
        } else {
          // Sculpted Flat-Base Cumulus & Congestus: crisp dark flat LCL condensation belly + bright sunlit cauliflower turrets
          float shadowAcc = 0.0;
          shadowAcc += sampleCloudField(pos + sun * 130.0).x * 0.85;
          shadowAcc += sampleCloudField(pos + sun * 310.0).x * 1.0;
          shadowAcc += sampleCloudField(pos + sun * 640.0).x * 1.05;
          shadowAcc += sampleCloudField(pos + sun * 1100.0).x * 0.95;
          float beer = exp(-shadowAcc * 1.35);
          float powder = 1.0 - 0.45 * exp(-d * 3.4);
          float directLight = clamp(beer * powder * phase, 0.0, 1.35);
          float flatBellyMask = uLclM > 60.0 ? (1.0 - smoothstep(14.0, 175.0, altM - uLclM)) : 0.0;
          vec3 darkBelly = regime > 0.52 ? odBaseShade : mix(cuBaseShade, cuFlatBelly, flatBellyMask);
          float litMix = clamp(directLight * (0.90 - flatBellyMask * 0.42) + altFrac * 0.22, 0.0, 1.08);
          sampleCol = mix(darkBelly, sunLitTop, litMix);
          extCoeff = 0.0135;
        }

        // Blend distant 10..14 km clouds gently into alpine horizon haze so horizon clouds look atmospheric and smooth
        float cloudDistHaze = smoothstep(uRadius * 0.54, uRadius * 0.93, length(pos.xz));
        sampleCol = mix(sampleCol, skyHazeCol, cloudDistHaze * 0.58);

        float sigma = d * extCoeff * dt;
        float stepTrans = exp(-sigma);
        accumCol += trans * (1.0 - stepTrans) * sampleCol;
        trans *= stepTrans;
      }
      t += dt;
    }
  }

  float cloudAlpha = 1.0 - trans;
  if (cloudAlpha < 0.008) discard;
  fragColor = vec4(accumCol / max(cloudAlpha, 1e-4), cloudAlpha);
}`;

const STREAM_COUNT_DESKTOP = 220;
const STREAM_COUNT_MOBILE = 130;
const STREAM_SEGS = 16; // 17 nodes -> long 3.5-5.8 km continuous terrain-curved wind-tunnel filaments
const FLOATS_PER_STREAM_VERT = 12; // aPrev(3) + aCurr(3) + aColor(3) + aMeta(3)
const THERMAL_SIDES = 18;
const THERMAL_SLICES = 24;

export class SnowglobeRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly isMobile: boolean;
  private readonly streamCount: number;

  private skyProg!: WebGLProgram;
  private terrainProg!: WebGLProgram;
  private lineProg!: WebGLProgram;
  private thermalProg!: WebGLProgram;
  private streamProg!: WebGLProgram;
  private cloudProg!: WebGLProgram;

  private emptyVao!: WebGLVertexArrayObject;
  private terrainVao: WebGLVertexArrayObject | null = null;
  private terrainVbo: WebGLBuffer | null = null;
  private terrainIbo: WebGLBuffer | null = null;
  private terrainIndexCount = 0;

  private lineVao!: WebGLVertexArrayObject;
  private lineVbo!: WebGLBuffer;
  private lineVertexCount = 0;

  private barVao!: WebGLVertexArrayObject;
  private barVbo!: WebGLBuffer;
  private barVertexCount = 0;

  private thermalVao!: WebGLVertexArrayObject;
  private thermalVbo!: WebGLBuffer;
  private thermalVertexCount = 0;
  private climbRungSpecs: Array<{
    readonly key: string;
    readonly wx: number;
    readonly wy: number;
    readonly wz: number;
    readonly altitudeM: number;
    readonly u: number;
    readonly v: number;
    readonly speedMps: number;
    readonly tier: WindSpeedTier;
  }> = [];

  private streamVao!: WebGLVertexArrayObject;
  private streamVbo!: WebGLBuffer;
  private readonly streamScratch: Float32Array;
  private readonly seedEast: Float32Array;
  private readonly seedNorth: Float32Array;
  private readonly seedMsl: Float32Array;
  private readonly seedTier: Uint8Array;
  private readonly trailPhase: Float32Array;
  private readonly trailAge: Float32Array;
  private readonly trailMaxAge: Float32Array;

  private satTex!: WebGLTexture;
  private satSource: HTMLCanvasElement | null = null;
  private satReady = 0;
  private ridgeSide = 0;
  private ridgeRgba: Uint8Array | null = null;
  private launchPois: readonly SnowglobeLaunchPoi[] = [];
  private airspaceVolumes: readonly SnowglobeAirspaceVolume[] = [];
  private routeTurnpoints: readonly SnowglobeRouteTurnpoint[] = [];
  private activeRouteIdx = 0;
  private valleyLzSpec: {
    readonly wx: number;
    readonly wy: number;
    readonly wz: number;
    readonly u: number;
    readonly v: number;
    readonly speedMps: number;
    readonly tier: WindSpeedTier;
    readonly strong: boolean;
  } | null = null;
  private airspaceLabelSpecs: Array<{
    readonly label: string;
    readonly kind: 'ctl' | 'nogo' | 'danger' | 'radio';
    readonly clips: boolean;
    readonly wx: number;
    readonly wy: number;
    readonly wz: number;
  }> = [];
  private turnpointSpecs: Array<{
    readonly idx: number;
    readonly label: string;
    readonly active: boolean;
    readonly wx: number;
    readonly wy: number;
    readonly wz: number;
  }> = [];
  private terrainHeightTex!: WebGLTexture;
  private liftTex!: WebGLTexture;
  private glideTex!: WebGLTexture;
  private cloudTex!: WebGLTexture;
  private glideReach: ReturnType<typeof solveGlide> | null = null;
  private glideSolveGround: Float32Array | null = null;
  private glideSigned129: Float32Array | null = null;
  private glideOriginE = 0;
  private glideOriginN = 0;
  private glideMinArrival = 0;
  private glideStartMsl = 0;
  private glideReady = 0;
  private glideMissingWind = false;
  private glideSolveKey = '';

  private terrain: SnowglobeTerrain | null = null;
  private frame: SnowglobeFrameData | null = null;
  private glide: SnowglobeGlideState | null = null;
  private glideArrivalWorld: [number, number, number] | null = null;
  private lastFrameId = '';
  private sunDir: [number, number, number, number] = [0.35, 0.72, -0.58, 42];
  private layers: SnowglobeLayersState = { lift: true, clouds: true, wind: true, ridge: false, imperial: false };

  private azimuth = 0.62;
  private elevation = 0.21;
  private distance = 7_800;
  private targetDistance = 7_800;
  private userPitched = false;
  private autoOrbit = true;
  private pointEastM = 0;
  private pointNorthM = 0;
  private pointSiteName = '';
  private selectAge = 10;
  private hoverXZ: [number, number] = [0, 0];
  private hoverActive = false;
  private heroTolWorld: [number, number, number] | null = null;
  private pointLiftMslM: number | null = null;
  private pointDryLiftMslM: number | null = null;
  private pointLclMslM: number | null = null;
  private pointClimbMps: number | null = null;
  private pointRawWStarMps: number | null = null;
  private pointNoLift = false;
  private pointWeatherHazard = false;
  private pointWeatherCaution = false;
  private pointWindSectors = 0;
  private pointWindEstimated = false;
  private pointSurfaceFromDeg: number | null = null;
  private pointSurfaceMps: number | null = null;
  private pointAloftWind: { readonly mps: number; readonly fromDeg: number } | null = null;
  private pointLaunchGustKmh: number | null = null;
  private pointLevels: readonly VerticalWindLevel[] = [];
  private headClearancePx = 98;
  private lastWakeInteractionMs = 0;
  private activePointLiftMsl: number | null = null;
  private activePointLclMsl: number | null = null;
  private focusX = 0;
  private focusY = 420;
  private focusZ = 0;
  private flyStartX = 0;
  private flyStartY = 420;
  private flyStartZ = 0;
  private targetFocusX = 0;
  private targetFocusY = 420;
  private targetFocusZ = 0;
  private flyProgress = 1;
  private hasInitialFocus = false;
  private lastInvVp: Mat4 | null = null;
  private lastCamPos: [number, number, number] = [0, 6_000, 12_000];
  private lastCssSize: [number, number] = [320, 240];
  private rafId = 0;
  private lastNow = 0;
  private lastDrawNow = 0;
  private forceNextRender = true;
  private started = false;
  private contextLost = false;
  private resizeObs: ResizeObserver | null = null;
  private readonly onVisChange = () => {
    if (typeof document !== 'undefined' && document.hidden) {
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = 0;
      }
    } else {
      this.wake();
    }
  };
  private readonly onContextLost = (e: Event) => {
    e.preventDefault();
    this.contextLost = true;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  };
  private readonly onContextRestored = () => {
    if (this.destroyed) return;
    this.contextLost = false;
    this.terrainVao = null;
    this.terrainVbo = null;
    this.terrainIbo = null;
    this.glideSolveKey = '';
    this.initGlResources();
    if (this.terrain) this.setTerrain(this.terrain);
    if (this.satSource) this.setSatelliteCanvas(this.satSource);
    if (this.ridgeRgba && this.ridgeSide > 0) this.setRidgeGrid(this.ridgeSide, this.ridgeRgba);
    if (this.frame) {
      const savedId = this.lastFrameId;
      this.lastFrameId = '';
      this.setFrame(this.frame, this.sunDir);
      this.lastFrameId = savedId;
    }
    this.wake();
  };
  private onAnchors?: (anchors: SnowglobeAnchors) => void;
  private destroyed = false;

  constructor(private readonly canvas: HTMLCanvasElement, isMobile: boolean, onAnchors?: (anchors: SnowglobeAnchors) => void) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 unavailable');
    this.gl = gl;
    this.isMobile = isMobile;
    this.streamCount = isMobile ? STREAM_COUNT_MOBILE : STREAM_COUNT_DESKTOP;
    this.onAnchors = onAnchors;
    if (isMobile) {
      this.distance = 9_200;
      this.targetDistance = 9_200;
    }

    this.seedEast = new Float32Array(this.streamCount);
    this.seedNorth = new Float32Array(this.streamCount);
    this.seedMsl = new Float32Array(this.streamCount);
    this.seedTier = new Uint8Array(this.streamCount);
    this.trailPhase = new Float32Array(this.streamCount);
    this.trailAge = new Float32Array(this.streamCount);
    this.trailMaxAge = new Float32Array(this.streamCount);
    this.streamScratch = new Float32Array(this.streamCount * STREAM_SEGS * 6 * FLOATS_PER_STREAM_VERT);

    this.initGlResources();

    canvas.addEventListener('webglcontextlost', this.onContextLost);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObs = new ResizeObserver(() => this.wake());
      this.resizeObs.observe(canvas);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisChange);
    }
  }

  private initGlResources(): void {
    const { gl } = this;
    this.skyProg = compileProgram(gl, SKY_VS, SKY_FS);
    this.terrainProg = compileProgram(gl, TERRAIN_VS, TERRAIN_FS);
    this.lineProg = compileProgram(gl, LINE_VS, LINE_FS);
    this.thermalProg = compileProgram(gl, THERMAL_VS, THERMAL_FS);
    this.streamProg = compileProgram(gl, STREAM_VS, STREAM_FS);
    this.cloudProg = compileProgram(gl, SKY_VS, CLOUD_FS);

    this.emptyVao = gl.createVertexArray()!;

    this.lineVao = gl.createVertexArray()!;
    this.lineVbo = gl.createBuffer()!;
    gl.bindVertexArray(this.lineVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);

    this.barVao = gl.createVertexArray()!;
    this.barVbo = gl.createBuffer()!;
    gl.bindVertexArray(this.barVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.barVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);

    this.thermalVao = gl.createVertexArray()!;
    this.thermalVbo = gl.createBuffer()!;
    gl.bindVertexArray(this.thermalVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.thermalVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 48, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 48, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 48, 24);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 3, gl.FLOAT, false, 48, 36);

    this.streamVao = gl.createVertexArray()!;
    this.streamVbo = gl.createBuffer()!;
    gl.bindVertexArray(this.streamVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.streamVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.streamScratch.byteLength, gl.DYNAMIC_DRAW);
    const stride = FLOATS_PER_STREAM_VERT * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, stride, 24);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 3, gl.FLOAT, false, stride, 36);
    gl.bindVertexArray(null);

    this.satTex = this.createTex2D(gl.LINEAR, gl.LINEAR);
    this.terrainHeightTex = this.createTex2D(gl.LINEAR, gl.LINEAR);
    this.liftTex = this.createTex2D(gl.LINEAR, gl.LINEAR);
    this.glideTex = this.createTex2D(gl.LINEAR, gl.LINEAR);
    this.cloudTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_3D, this.cloudTex);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
  }

  private createTex2D(minFilter: number, magFilter: number): WebGLTexture {
    const { gl } = this;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, magFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  private mslToWorldY(mslM: number): number {
    const ref = this.terrain?.centerElevM ?? 0;
    return (mslM - ref) * SNOWGLOBE_EXAG;
  }

  private hasValidWind(): boolean {
    const f = this.frame;
    return Boolean(f && (f.levels.length > 0 || f.spatialWind?.windValid));
  }

  /** Strict `Forecast` glide wind readiness: requires spatial boundary-layer winds plus vertical `/profile` levels. */
  private hasValidGlideWind(): boolean {
    const f = this.frame;
    return Boolean(f && f.spatialReady && f.spatialWind?.windValid && f.levels.length >= 2);
  }

  /** Pure `/profile` sounding interpolation without surface/BL mixing or multi-kilometre clamping. */
  private sampleProfileLevelWind(levels: readonly VerticalWindLevel[], mslM: number): [number, number] | null {
    if (!levels.length) return null;
    const first = levels[0]!;
    const last = levels[levels.length - 1]!;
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

  /** Glide solver 3D wind sample: returns `[NaN, NaN]` across unmeasured upper-air gaps so `solveGlide` marks `missingWind`. */
  private sampleWind3DForGlide(eastM: number, northM: number, mslM: number, groundM: number): [number, number] {
    const f = this.frame;
    if (!f || !f.spatialWind?.windValid || f.levels.length < 2) return [NaN, NaN];
    const topM = f.levels[f.levels.length - 1]!.heightM;
    if (mslM > topM + 150) return [NaN, NaN];
    for (const [lo, hi] of f.profileGaps) {
      if (mslM > lo && mslM < hi) return [NaN, NaN];
    }
    const [u, v] = this.sampleWind3D(eastM, northM, mslM, groundM);
    return [u, v];
  }

  /** Spatially & vertically interpolated real 3D wind vector `[u, v, w]` in `m/s` at `(eastM, northM, mslM)`. */
  private sampleWind3D(eastM: number, northM: number, mslM: number, groundM: number): [number, number, number] {
    const f = this.frame;
    if (!f) return [0, 0, 0];
    const levels: readonly VerticalWindLevel[] = f.levels;
    let profU = 0, profV = 0, profW = 0;
    if (levels.length > 0) {
      if (mslM <= levels[0]!.heightM) {
        profU = levels[0]!.u; profV = levels[0]!.v; profW = levels[0]!.w;
      } else {
        const last = levels[levels.length - 1]!;
        if (mslM >= last.heightM) {
          profU = last.u; profV = last.v; profW = last.w;
        } else {
          for (let i = 0; i + 1 < levels.length; i++) {
            const a = levels[i]!, b = levels[i + 1]!;
            if (mslM >= a.heightM && mslM <= b.heightM) {
              const t = (mslM - a.heightM) / Math.max(1, b.heightM - a.heightM);
              profU = a.u + (b.u - a.u) * t;
              profV = a.v + (b.v - a.v) * t;
              profW = a.w + (b.w - a.w) * t;
              break;
            }
          }
        }
      }
    }

    const sp: SpatialWindGrid | null = f.spatialWind;
    if (!sp?.windValid) return levels.length > 0 ? [profU, profV, profW] : [0, 0, 0];

    const u01 = Math.max(0, Math.min(1, eastM / (2 * SNOWGLOBE_RADIUS_M) + 0.5));
    const v01 = Math.max(0, Math.min(1, northM / (2 * SNOWGLOBE_RADIUS_M) + 0.5));
    const aglM = Math.max(0, mslM - groundM);

    // Blend spatial 10 m valley flow near terrain -> spatial BL-mean flow in boundary layer -> radiosonde profile aloft
    if (aglM < 180) {
      const sU = bilerpGrid(sp.u10, WIND_GRID_SIDE, u01, v01);
      const sV = bilerpGrid(sp.v10, WIND_GRID_SIDE, u01, v01);
      const blU = bilerpGrid(sp.uBl, WIND_GRID_SIDE, u01, v01);
      const blV = bilerpGrid(sp.vBl, WIND_GRID_SIDE, u01, v01);
      if (!Number.isFinite(sU + sV + blU + blV)) return levels.length > 0 ? [profU, profV, profW] : [0, 0, 0];
      const w = aglM / 180;
      const mixU = sU * (1 - w) + blU * w;
      const mixV = sV * (1 - w) + blV * w;
      return levels.length ? [mixU * 0.75 + profU * 0.25, mixV * 0.75 + profV * 0.25, profW * 0.5] : [mixU, mixV, 0];
    }

    const blTop = Math.max(groundM + 800, f.centerLiftMslM ?? groundM + 1200);
    if (mslM < blTop && levels.length) {
      const blU = bilerpGrid(sp.uBl, WIND_GRID_SIDE, u01, v01);
      const blV = bilerpGrid(sp.vBl, WIND_GRID_SIDE, u01, v01);
      const centerBlU = bilerpGrid(sp.uBl, WIND_GRID_SIDE, 0.5, 0.5);
      const centerBlV = bilerpGrid(sp.vBl, WIND_GRID_SIDE, 0.5, 0.5);
      if (Number.isFinite(blU + blV + centerBlU + centerBlV)) {
        return [profU + (blU - centerBlU) * 0.85, profV + (blV - centerBlV) * 0.85, profW];
      }
    }

    if (!levels.length) {
      const blU = bilerpGrid(sp.uBl, WIND_GRID_SIDE, u01, v01);
      const blV = bilerpGrid(sp.vBl, WIND_GRID_SIDE, u01, v01);
      return Number.isFinite(blU + blV) ? [blU, blV, 0] : [0, 0, 0];
    }
    return [profU, profV, profW];
  }

  /** Terrain-deflected 3D wind vector: low-level valley flow curves smoothly around steep mountain faces & rides upslope ridges. */
  private sampleDeflectedFlow(eastM: number, northM: number, mslM: number): [number, number, number, number] {
    const t = this.terrain!;
    const groundM = t.elevAt(eastM, northM);
    const [uRaw, vRaw, wRaw] = this.sampleWind3D(eastM, northM, mslM, groundM);
    const aglM = Math.max(0, mslM - groundM);
    if (aglM > 520) return [uRaw, vRaw, wRaw, groundM];

    const eps = 180;
    const gx = (t.elevAt(eastM + eps, northM) - t.elevAt(eastM - eps, northM)) / (2 * eps);
    const gy = (t.elevAt(eastM, northM + eps) - t.elevAt(eastM, northM - eps)) / (2 * eps);
    const slopeMag = Math.hypot(gx, gy);
    const influence = Math.max(0, 1 - aglM / 520);
    // Lateral mountain-face deflection + kinematic upslope lift (`w = u*dh/dx + v*dh/dy`)
    let u = uRaw, v = vRaw;
    if (slopeMag > 0.06) {
      const nx = gx / slopeMag, ny = gy / slopeMag;
      const intoSlope = u * nx + v * ny;
      if (intoSlope > 0) {
        const deflect = Math.min(0.55, slopeMag * 0.85) * influence;
        u -= nx * intoSlope * deflect;
        v -= ny * intoSlope * deflect;
      }
    }
    const wTopo = (u * gx + v * gy) * (0.72 * influence);
    return [u, v, wRaw + wTopo, groundM];
  }

  private respawnStreamline(i: number, randomAge: boolean): void {
    const t = this.terrain;
    if (!t) return;
    // Stratified golden-angle phyllotaxis jitter so filaments span the entire 30 km basin evenly without clumping
    const golden = (i * 2.39996323) + (Math.random() - 0.5) * 0.55;
    const fracR = Math.min(0.96, Math.max(0.05, Math.sqrt((i + Math.random()) / this.streamCount)));
    const rad = fracR * (SNOWGLOBE_RADIUS_M - 850);
    const eastM = Math.cos(golden) * rad;
    const northM = Math.sin(golden) * rad;
    const groundM = t.elevAt(eastM, northM);

    const tolCapM = Math.max(
      t.centerElevM + 950,
      this.frame?.centerLiftMslM ?? t.centerElevM + 1350
    );
    // Two distinct atmospheric tiers:
    // Tier 0 (~56%): low valley & ridge-hugging terrain flow (65-310 m AGL)
    // Tier 1 (~44%): high working thermal band & Top-of-Lift synoptic sky flow
    const highTier = (i % 9) >= 5 ? 1 : 0;
    const mslM = highTier === 0
      ? groundM + 65 + Math.random() * 245
      : Math.max(groundM + 420, tolCapM - 420 + Math.random() * 760);

    this.seedEast[i] = eastM;
    this.seedNorth[i] = northM;
    this.seedMsl[i] = mslM;
    this.seedTier[i] = highTier;
    this.trailPhase[i] = Math.random();
    this.trailMaxAge[i] = 14 + Math.random() * 9;
    this.trailAge[i] = randomAge ? Math.random() * this.trailMaxAge[i]! : 0;
  }

  private resetAndPrewarmWind(): void {
    if (!this.terrain) return;
    for (let i = 0; i < this.streamCount; i++) this.respawnStreamline(i, true);
  }

  /**
   * Builds continuous, terrain-curved two-tier wind-tunnel streamlines across the 30 km basin.
   * Each streamline traces a 3.4–5.8 km terrain-curved path
   * with a smooth downwind-traveling breath wave whose cadence & drift scale linearly with real wind speed.
   */
  private buildStreamlineVertices(dt: number): number {
    const t = this.terrain;
    if (!t || !this.frame || !this.frame.spatialReady || !this.hasValidWind()) return 0;
    const maxR2 = (SNOWGLOBE_RADIUS_M - 350) ** 2;

    const buf = this.streamScratch;
    let ptr = 0;

    for (let i = 0; i < this.streamCount; i++) {
      this.trailAge[i]! += dt;
      let anchorE = this.seedEast[i]!;
      let anchorN = this.seedNorth[i]!;
      let anchorZ = this.seedMsl[i]!;
      const highTier = this.seedTier[i] === 1;

      if (this.trailAge[i]! >= this.trailMaxAge[i]! || anchorE * anchorE + anchorN * anchorN > maxR2) {
        this.respawnStreamline(i, false);
        anchorE = this.seedEast[i]!;
        anchorN = this.seedNorth[i]!;
        anchorZ = this.seedMsl[i]!;
      }

      const [u0, v0, w0, g0] = this.sampleDeflectedFlow(anchorE, anchorN, anchorZ);
      const spd = Math.hypot(u0, v0);
      if (spd < 0.25) continue;

      // Calm physical drift + downwind traveling breath phase proportional to true wind speed (m/s)
      const driftScale = (8 + spd * 11) * dt / spd;
      anchorE += u0 * driftScale;
      anchorN += v0 * driftScale;
      anchorZ += w0 * driftScale * 0.5;
      const minClearance = highTier ? 240 : 52;
      if (anchorZ < g0 + minClearance) anchorZ = g0 + minClearance;
      this.seedEast[i] = anchorE;
      this.seedNorth[i] = anchorN;
      this.seedMsl[i] = anchorZ;
      this.trailPhase[i] = (this.trailPhase[i]! + dt * (0.16 + spd * 0.048)) % 1;

      const lifeFrac = Math.max(0, Math.min(1, this.trailAge[i]! / this.trailMaxAge[i]!));
      const lifeEnv = Math.sin(lifeFrac * Math.PI) ** 0.65;
      if (lifeEnv <= 0.03) continue;

      const [cr, cg, cb] = atmosphericFlowRgb(spd, highTier);
      const baseAlpha = (highTier ? 0.30 : 0.36) * lifeEnv;
      const segLenM = Math.min(350, (highTier ? 195 : 155) + spd * 12);
      const phase = this.trailPhase[i]!;

      // Trace forward along the 3D flow field from the upwind anchor so curves drape smoothly over ridges & valleys
      let curE = anchorE, curN = anchorN, curZ = anchorZ;
      for (let s = 0; s < STREAM_SEGS; s++) {
        const [us, vs, ws] = s === 0 ? [u0, v0, w0] : this.sampleDeflectedFlow(curE, curN, curZ);
        const sMag = Math.hypot(us, vs, ws);
        if (sMag < 0.2) break;
        const step = segLenM / sMag;
        const nextE = curE + us * step;
        const nextN = curN + vs * step;
        let nextZ = curZ + ws * step;
        if (nextE * nextE + nextN * nextN > maxR2) break;
        const gNext = t.elevAt(nextE, nextN);
        if (nextZ < gNext + minClearance) nextZ = gNext + minClearance;

        const wx0 = curE, wy0 = this.mslToWorldY(curZ), wz0 = -curN;
        const wx1 = nextE, wy1 = this.mslToWorldY(nextZ), wz1 = -nextN;

        const u0Seg = s / STREAM_SEGS;
        const u1Seg = (s + 1) / STREAM_SEGS;
        // Soft bell taper at both ends + gentle downwind traveling breath wave (never drops to a sharp dart edge)
        const env0 = Math.sin(u0Seg * Math.PI);
        const env1 = Math.sin(u1Seg * Math.PI);
        const wave0 = 0.44 + 0.56 * (0.5 + 0.5 * Math.cos((u0Seg - phase) * Math.PI * 2));
        const wave1 = 0.44 + 0.56 * (0.5 + 0.5 * Math.cos((u1Seg - phase) * Math.PI * 2));
        const a0 = baseAlpha * env0 * wave0;
        const a1 = baseAlpha * env1 * wave1;

        const writeVert = (end: number, side: number, alpha: number) => {
          buf[ptr] = wx0; buf[ptr + 1] = wy0; buf[ptr + 2] = wz0;
          buf[ptr + 3] = wx1; buf[ptr + 4] = wy1; buf[ptr + 5] = wz1;
          buf[ptr + 6] = cr; buf[ptr + 7] = cg; buf[ptr + 8] = cb;
          buf[ptr + 9] = end; buf[ptr + 10] = side; buf[ptr + 11] = alpha;
          ptr += FLOATS_PER_STREAM_VERT;
        };

        writeVert(0, -1, a0);
        writeVert(0, 1, a0);
        writeVert(1, -1, a1);

        writeVert(1, -1, a1);
        writeVert(0, 1, a0);
        writeVert(1, 1, a1);

        curE = nextE;
        curN = nextN;
        curZ = nextZ;
      }
    }
    return ptr / FLOATS_PER_STREAM_VERT;
  }

  clearTerrain(): void {
    if (this.destroyed) return;
    this.terrain = null;
    this.terrainIndexCount = 0;
    this.satReady = 0;
    this.satSource = null;
    this.ridgeRgba = null;
    this.launchPois = [];
    this.airspaceVolumes = [];
    this.glideReach = null;
    this.glideSolveGround = null;
    this.glideSigned129 = null;
    this.glideReady = 0;
    this.glideMissingWind = false;
    this.glideSolveKey = '';
    this.lineVertexCount = 0;
    this.barVertexCount = 0;
    this.thermalVertexCount = 0;
    this.wake();
  }

  setTerrain(terrain: SnowglobeTerrain): void {
    if (this.destroyed) return;
    const prev = this.terrain;
    this.terrain = terrain;
    if (prev && (prev.center.lat !== terrain.center.lat || prev.center.lon !== terrain.center.lon)) {
      const [shiftE, shiftN] = latLonToLocal(terrain.center, terrain.metresPerLon, prev.center);
      const shiftY = (prev.centerElevM - terrain.centerElevM) * SNOWGLOBE_EXAG;
      this.focusX += shiftE;
      this.focusY += shiftY;
      this.focusZ -= shiftN;
      this.flyStartX += shiftE;
      this.flyStartY += shiftY;
      this.flyStartZ -= shiftN;
      this.pointEastM += shiftE;
      this.pointNorthM += shiftN;
      this.satReady = 0;
      this.satSource = null;
      this.ridgeRgba = null;
      this.launchPois = [];
      this.airspaceVolumes = [];
    }
    this.syncCameraGoal(!this.hasInitialFocus);
    this.hasInitialFocus = true;
    if (this.contextLost) return;
    const { gl } = this;
    const N = TERRAIN_GRID;
    const stepM = (2 * SNOWGLOBE_RADIUS_M) / (N - 1);

    const verts = new Float32Array(N * N * 8);
    for (let r = 0; r < N; r++) {
      const northM = ((r / (N - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M;
      for (let c = 0; c < N; c++) {
        const eastM = ((c / (N - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M;
        const h = terrain.heights[r * N + c]!;
        const hL = terrain.heights[r * N + Math.max(0, c - 1)]!;
        const hR = terrain.heights[r * N + Math.min(N - 1, c + 1)]!;
        const hD = terrain.heights[Math.max(0, r - 1) * N + c]!;
        const hU = terrain.heights[Math.min(N - 1, r + 1) * N + c]!;
        let nx = (hL - hR) * SNOWGLOBE_EXAG;
        let ny = 2 * stepM;
        let nz = (hU - hD) * SNOWGLOBE_EXAG;
        const len = Math.hypot(nx, ny, nz) || 1;
        nx /= len; ny /= len; nz /= len;

        // 2-step (~340 m) valley-cavity vs ridge-crest sky ambient occlusion
        const hL2 = terrain.heights[r * N + Math.max(0, c - 2)]!;
        const hR2 = terrain.heights[r * N + Math.min(N - 1, c + 2)]!;
        const hD2 = terrain.heights[Math.max(0, r - 2) * N + c]!;
        const hU2 = terrain.heights[Math.min(N - 1, r + 2) * N + c]!;
        const curvature = h - 0.25 * (hL2 + hR2 + hD2 + hU2);
        const ao = Math.max(0.58, Math.min(1.14, 0.88 + curvature / 95));

        const base = (r * N + c) * 8;
        verts[base] = eastM;
        verts[base + 1] = (h - terrain.centerElevM) * SNOWGLOBE_EXAG;
        verts[base + 2] = -northM;
        verts[base + 3] = nx;
        verts[base + 4] = ny;
        verts[base + 5] = nz;
        verts[base + 6] = h;
        verts[base + 7] = ao;
      }
    }

    const indices = new Uint32Array((N - 1) * (N - 1) * 6);
    let p = 0;
    for (let r = 0; r < N - 1; r++) {
      for (let c = 0; c < N - 1; c++) {
        const i0 = r * N + c, i1 = i0 + 1, i2 = i0 + N, i3 = i2 + 1;
        indices[p++] = i0; indices[p++] = i2; indices[p++] = i1;
        indices[p++] = i1; indices[p++] = i2; indices[p++] = i3;
      }
    }
    this.terrainIndexCount = indices.length;

    this.terrainVao ??= gl.createVertexArray()!;
    this.terrainVbo ??= gl.createBuffer()!;
    this.terrainIbo ??= gl.createBuffer()!;
    gl.bindVertexArray(this.terrainVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.terrainVbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 32, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 32, 24);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.terrainIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);

    gl.bindTexture(gl.TEXTURE_2D, this.terrainHeightTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, FIELD_TEX_SIDE, FIELD_TEX_SIDE, 0, gl.RED, gl.FLOAT, terrain.heightTex64);

    this.glideSolveKey = '';
    this.updateBasinGlide();

    this.resetAndPrewarmWind();
    this.rebuildBeaconLines();
    this.wake();
  }

  setSatelliteCanvas(source: HTMLCanvasElement): void {
    if (this.destroyed) return;
    this.satSource = source;
    if (this.contextLost) return;
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, this.satTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    if (aniso) {
      const max = gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number;
      gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, max));
    }
    this.satReady = 1;
    this.wake();
  }

  setRidgeGrid(side: number, rgba: Uint8Array): void {
    if (this.destroyed) return;
    this.ridgeSide = side;
    this.ridgeRgba = rgba;
    if (this.contextLost) return;
    if (this.layers.ridge) {
      this.rebuildBeaconLines();
    }
    this.wake();
  }

  setHeadClearancePx(px: number): void {
    if (Number.isFinite(px) && px > 40 && Math.abs(px - this.headClearancePx) > 2) {
      this.headClearancePx = px;
      this.wake();
    }
  }

  setLaunchPois(pois: readonly SnowglobeLaunchPoi[]): void {
    if (this.destroyed) return;
    this.launchPois = pois;
    this.rebuildBeaconLines();
    this.wake();
  }

  setAirspaceVolumes(volumes: readonly SnowglobeAirspaceVolume[]): void {
    if (this.destroyed) return;
    this.airspaceVolumes = volumes;
    if (this.layers.airspace) {
      this.rebuildBeaconLines();
      this.wake();
    }
  }

  setRoute(turnpoints: readonly SnowglobeRouteTurnpoint[], activeIndex: number): void {
    if (this.destroyed) return;
    this.routeTurnpoints = turnpoints;
    this.activeRouteIdx = activeIndex;
    this.rebuildBeaconLines();
    this.wake();
  }

  setFrame(frame: SnowglobeFrameData | null, sunDir: [number, number, number, number]): void {
    if (this.destroyed) return;
    this.sunDir = sunDir;
    if (!frame) {
      this.frame = null;
      this.lastFrameId = '';
      this.glideSolveKey = '';
      this.updateBasinGlide();
      this.rebuildBeaconLines();
      this.wake();
      return;
    }
    const frameChanged = frame.frameId !== this.lastFrameId;
    this.frame = frame;
    this.lastFrameId = frame.frameId;
    if (this.contextLost) return;
    const { gl } = this;

    const packed = new Float32Array(FIELD_TEX_SIDE * FIELD_TEX_SIDE * 4);
    for (let i = 0; i < FIELD_TEX_SIDE * FIELD_TEX_SIDE; i++) {
      packed[i * 4] = frame.liftMsl64[i]!;
      packed[i * 4 + 1] = frame.liftMask64[i]!;
      packed[i * 4 + 2] = frame.cappedClimb64[i]!;
      packed[i * 4 + 3] = 1;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.liftTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, FIELD_TEX_SIDE, FIELD_TEX_SIDE, 0, gl.RGBA, gl.FLOAT, packed);

    gl.bindTexture(gl.TEXTURE_3D, this.cloudTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(
      gl.TEXTURE_3D,
      0,
      gl.RG8,
      CLOUD_VOL_XZ,
      CLOUD_VOL_XZ,
      CLOUD_VOL_Y,
      0,
      gl.RG,
      gl.UNSIGNED_BYTE,
      frame.cloudVolume
    );
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);

    if (frameChanged) {
      this.resetAndPrewarmWind();
    }
    this.updateBasinGlide();
    // Keep default helicopter vantage comfortably below Cloud Base unless the user manually pitched higher
    if (!this.userPitched && this.terrain && frame.centerLclMslM !== null) {
      const lclY = this.mslToWorldY(frame.centerLclMslM);
      const maxCamY = lclY - 140;
      const curCamY = this.targetFocusY + Math.sin(this.elevation) * this.targetDistance;
      if (curCamY > maxCamY && maxCamY > this.targetFocusY + 350) {
        const desiredSin = (maxCamY - this.targetFocusY) / Math.max(1000, this.targetDistance);
        this.elevation = Math.max(0.09, Math.min(0.21, Math.asin(Math.max(0.08, Math.min(0.5, desiredSin)))));
      }
    }
    this.rebuildBeaconLines();
    this.wake();
  }

  setSun(sunDir: [number, number, number, number]): void {
    this.sunDir = sunDir;
    this.wake();
  }

  setLayers(layers: SnowglobeLayersState): void {
    const prev = this.layers;
    this.layers = layers;
    if (layers.reducedMotion) {
      this.flyProgress = 1;
      this.selectAge = 10;
      this.focusX = this.targetFocusX;
      this.focusY = this.targetFocusY;
      this.focusZ = this.targetFocusZ;
    }
    this.updateBasinGlide();
    if (
      prev.lift !== layers.lift ||
      prev.wind !== layers.wind ||
      prev.clouds !== layers.clouds ||
      prev.ridge !== layers.ridge ||
      Boolean(prev.glide) !== Boolean(layers.glide) ||
      Boolean(prev.airspace) !== Boolean(layers.airspace) ||
      prev.imperial !== layers.imperial
    ) {
      this.rebuildBeaconLines();
    }
    this.wake();
  }

  setCameraAngles(azimuthDeg?: number, elevDeg?: number): void {
    if (azimuthDeg !== undefined && Number.isFinite(azimuthDeg)) {
      this.azimuth = (azimuthDeg * Math.PI) / 180;
    }
    if (elevDeg !== undefined && Number.isFinite(elevDeg)) {
      this.elevation = Math.max(0.05, Math.min(1.18, (elevDeg * Math.PI) / 180));
      this.userPitched = true;
    }
    this.wake();
  }

  getCameraAngles(): { readonly azimuthDeg: number; readonly elevDeg: number } {
    return {
      azimuthDeg: (((this.azimuth * 180) / Math.PI) % 360 + 360) % 360,
      elevDeg: Math.round((this.elevation * 180) / Math.PI)
    };
  }

  /** Renders one synchronous frame immediately so `canvas.toBlob` / `drawImage` captures a fresh backbuffer. */
  renderForCapture(): HTMLCanvasElement {
    if (!this.destroyed) {
      this.render(performance.now(), 0.016);
    }
    return this.canvas;
  }

  ensureGlideFraming(): void {
    const minGlideDist = this.isMobile ? 9_800 : 8_600;
    if (this.targetDistance < minGlideDist) {
      this.targetDistance = minGlideDist;
    }
  }

  isGlideMissingWind(): boolean {
    return this.glideMissingWind;
  }

  /**
   * Computes the 30 km terrain-avoiding 3D glide footprint (`129 x 129`) via `solveGlide`
   * (`features/glide/glide-model.ts`) and uploads the signed margin field to `uGlideTex`.
   */
  private updateBasinGlide(): void {
    if (this.destroyed || this.contextLost || !this.layers.glide || !this.terrain) {
      this.glideMissingWind = false;
      return;
    }
    const mode = this.layers.glideMode ?? 'Forecast';
    if (mode !== 'Still air' && !this.hasValidGlideWind()) {
      this.glideReach = null;
      this.glideSolveGround = null;
      this.glideSigned129 = null;
      this.glideReady = 0;
      this.glideMissingWind = true;
      this.glideSolveKey = '';
      return;
    }
    const baseCfg = this.layers.glideSettings ?? DEFAULT_GLIDE_SETTINGS;
    const ratio = Math.max(3, Math.min(18, this.layers.glideRatio ?? baseCfg.ratio));
    const speedKmh = Math.max(18, Math.min(120, baseCfg.speedKmh));
    const extraSinkMs = baseCfg.extraSinkMs ?? 0;
    const minArrival = Math.max(0, baseCfg.minArrival ?? 0);
    const S = GLIDE_TEX_SIDE;
    const half = S >> 1;
    const launchE = this.pointEastM;
    const launchN = this.pointNorthM;
    const launchGnd = this.terrain.elevAt(launchE, launchN);
    const extraM = this.layers.glideStartMsl !== null && this.layers.glideStartMsl !== undefined && Number.isFinite(this.layers.glideStartMsl)
      ? Math.max(0, this.layers.glideStartMsl - launchGnd)
      : Math.max(0, baseCfg.extraM);
    const startMsl = launchGnd + extraM;

    const key = [
      this.terrain.center.lat.toFixed(5),
      this.terrain.center.lon.toFixed(5),
      mode === 'Still air' ? 'still' : `${this.frame?.frameId ?? 'none'}:${this.frame?.spatialReady ? 1 : 0}:${this.frame?.levels.length ?? 0}`,
      Math.round(launchE),
      Math.round(launchN),
      ratio.toFixed(2),
      speedKmh.toFixed(1),
      extraSinkMs.toFixed(2),
      minArrival.toFixed(0),
      Math.round(startMsl)
    ].join(':');
    if (key === this.glideSolveKey) return;
    this.glideSolveKey = key;

    const maxDiscR2 = (SNOWGLOBE_RADIUS_M * 0.985) ** 2;
    // North-first odd square centered on `(launchE, launchN)` (`NaN` outside the 30 km DEM basin blocks flight).
    const ground = new Float32Array(S * S);
    for (let row = 0; row < S; row++) {
      const cellN = launchN + (half - row) * GLIDE_STEP_M;
      for (let col = 0; col < S; col++) {
        const cellE = launchE + (col - half) * GLIDE_STEP_M;
        ground[row * S + col] = cellE * cellE + cellN * cellN <= maxDiscR2
          ? this.terrain.elevAt(cellE, cellN)
          : NaN;
      }
    }
    ground[(half * S) + half] = launchGnd;

    let field: WindField | undefined;
    if (mode !== 'Still air') {
      const wSize = 5;
      const wMid = 2;
      const wStep = 7_500;
      const nLev = GLIDE_WIND_LEVELS.length;
      const east = new Float32Array(nLev * wSize * wSize);
      const north = new Float32Array(nLev * wSize * wSize);
      let maxWindMs = 0.5;
      for (let li = 0; li < nLev; li++) {
        const agl = GLIDE_WIND_LEVELS[li]!;
        for (let r = 0; r < wSize; r++) {
          const wN = launchN + (wMid - r) * wStep;
          for (let c = 0; c < wSize; c++) {
            const wE = launchE + (c - wMid) * wStep;
            const gM = this.terrain.elevAt(wE, wN);
            const [u, v] = this.sampleWind3DForGlide(wE, wN, gM + agl, gM);
            const off = (li * wSize + r) * wSize + c;
            east[off] = u;
            north[off] = v;
            const spd = Math.hypot(u, v);
            if (Number.isFinite(spd) && spd > maxWindMs) maxWindMs = spd;
          }
        }
      }
      field = { size: wSize, stepM: wStep, levels: GLIDE_WIND_LEVELS, east, north, maxWindMs };
    }

    const reach = solveGlide({
      ground,
      size: S,
      stepM: GLIDE_STEP_M,
      extraM,
      ratio,
      speedKmh,
      extraSinkMs,
      minArrival,
      eastMs: 0,
      northMs: 0,
      ...(field ? { field } : {})
    });

    if (reach.missingWind) {
      this.glideReach = null;
      this.glideSolveGround = null;
      this.glideSigned129 = null;
      this.glideReady = 0;
      this.glideMissingWind = true;
      return;
    }
    this.glideMissingWind = false;

    // Build signed field on the launch-centered grid so unreachable blocking cliffs stay `< 0` past cell midpoints.
    const centeredSigned = new Float32Array(S * S).fill(-160);
    for (let i = 0; i < S * S; i++) {
      const arr = reach.arrival[i]!;
      if (Number.isFinite(arr) && arr >= minArrival) {
        centeredSigned[i] = arr - minArrival;
      }
    }
    for (let y = 1; y < S - 1; y++) {
      for (let x = 1; x < S - 1; x++) {
        const i = y * S + x;
        if (centeredSigned[i]! >= 0) continue;
        let maxAdj = -1;
        for (const off of [-1, 1, -S, S]) {
          const v = centeredSigned[i + off]!;
          if (v >= 0 && v > maxAdj) maxAdj = v;
        }
        if (maxAdj >= 0) {
          centeredSigned[i] = -Math.max(36, maxAdj * 1.35);
        }
      }
    }

    // Resample launch-centered north-first grid into basin-centered south-first `uGlideTex` (`uv` in `[0..1]`).
    const signed = new Float32Array(S * S).fill(-160);
    for (let r = 0; r < S; r++) {
      const northM = ((r / (S - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M;
      const gy = (launchN - northM) / GLIDE_STEP_M + half;
      for (let c = 0; c < S; c++) {
        const eastM = ((c / (S - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M;
        const gx = (eastM - launchE) / GLIDE_STEP_M + half;
        if (gx < 0 || gx > S - 1 || gy < 0 || gy > S - 1) continue;
        const x0 = Math.floor(gx), y0 = Math.floor(gy);
        const x1 = Math.min(S - 1, x0 + 1), y1 = Math.min(S - 1, y0 + 1);
        const tx = gx - x0, ty = gy - y0;
        const v00 = centeredSigned[y0 * S + x0]!;
        const v10 = centeredSigned[y0 * S + x1]!;
        const v01 = centeredSigned[y1 * S + x0]!;
        const v11 = centeredSigned[y1 * S + x1]!;
        const top = v00 * (1 - tx) + v10 * tx;
        const bot = v01 * (1 - tx) + v11 * tx;
        signed[r * S + c] = top * (1 - ty) + bot * ty;
      }
    }

    this.glideReach = reach;
    this.glideSolveGround = ground;
    this.glideSigned129 = signed;
    this.glideOriginE = launchE;
    this.glideOriginN = launchN;
    this.glideMinArrival = minArrival;
    this.glideStartMsl = startMsl;
    this.glideReady = 1;

    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, this.glideTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, S, S, 0, gl.RED, gl.FLOAT, signed);
  }

  /** Bilinearly samples the signed 3D glide arrival margin (`>= 0` inside the glide ring, `< 0` outside). */
  private sampleGlideMarginAt(eastM: number, northM: number): number | null {
    if (!this.glideSigned129 || !this.glideReady) return null;
    const u01 = eastM / (2 * SNOWGLOBE_RADIUS_M) + 0.5;
    const v01 = northM / (2 * SNOWGLOBE_RADIUS_M) + 0.5;
    if (u01 < 0 || u01 > 1 || v01 < 0 || v01 > 1) return null;
    return bilerpGrid(this.glideSigned129, GLIDE_TEX_SIDE, u01, v01);
  }

  /** Reconstructs the terrain-avoiding 3D glide flight path via `glidePath` to `(toEastM, toNorthM)` when reachable. */
  solveGlideTarget(toEastM: number, toNorthM: number): {
    readonly arrivalM: number;
    readonly distanceM: number;
    readonly startM: number;
    readonly path: ReadonlyArray<{ readonly lon: number; readonly lat: number; readonly altitude: number; readonly ground: number; readonly distance: number }>;
  } | null {
    const t = this.terrain;
    const reach = this.glideReach;
    const solveGround = this.glideSolveGround;
    if (!t || !reach || !solveGround || !this.glideReady) return null;
    if (Math.hypot(toEastM - this.glideOriginE, toNorthM - this.glideOriginN) < 200) return null;

    const S = GLIDE_TEX_SIDE;
    const half = S >> 1;
    const gx = (toEastM - this.glideOriginE) / GLIDE_STEP_M + half;
    const gy = (this.glideOriginN - toNorthM) / GLIDE_STEP_M + half;
    if (gx < 1 || gx > S - 2 || gy < 1 || gy > S - 2) return null;

    const margin = this.sampleGlideMarginAt(toEastM, toNorthM);
    if (margin === null || margin < 0) return null;

    const rx = Math.round(gx), ry = Math.round(gy);
    const x0 = Math.floor(gx), y0 = Math.floor(gy);
    const candidates = [
      ry * S + rx,
      y0 * S + x0,
      y0 * S + Math.min(S - 1, x0 + 1),
      Math.min(S - 1, y0 + 1) * S + x0,
      Math.min(S - 1, y0 + 1) * S + Math.min(S - 1, x0 + 1)
    ];
    let targetIdx = -1;
    let bestD = Infinity;
    for (const cIdx of candidates) {
      const arr = reach.arrival[cIdx]!;
      if (!Number.isFinite(arr) || arr < this.glideMinArrival) continue;
      const cx = cIdx % S, cy = Math.floor(cIdx / S);
      const d = Math.hypot(cx - gx, cy - gy);
      if (d < bestD) {
        bestD = d;
        targetIdx = cIdx;
      }
    }
    if (targetIdx < 0) return null;

    const pairs = glidePath(reach, targetIdx);
    if (pairs.length < 4) return null;

    const rawPts: Array<{ eastM: number; northM: number; altM: number; gndM: number }> = [];
    for (let i = 0; i + 1 < pairs.length; i += 2) {
      const cell = pairs[i]!;
      const agl = pairs[i + 1]!;
      const cx = cell % S;
      const cy = Math.floor(cell / S);
      const ce = this.glideOriginE + (cx - half) * GLIDE_STEP_M;
      const cn = this.glideOriginN + (half - cy) * GLIDE_STEP_M;
      const gM = solveGround[cell]!;
      rawPts.push({ eastM: ce, northM: cn, altM: gM + agl, gndM: gM });
    }
    const endGround = t.elevAt(toEastM, toNorthM);
    const targetArr = reach.arrival[targetIdx]!;
    const lastNode = rawPts[rawPts.length - 1]!;
    const prevNode = rawPts.length >= 2 ? rawPts[rawPts.length - 2]! : null;
    const distFromPrev = prevNode ? Math.hypot(toEastM - prevNode.eastM, toNorthM - prevNode.northM) : Infinity;
    const usePrevAnchor = prevNode !== null && distFromPrev <= GLIDE_STEP_M * 1.45 && distFromPrev > 1e-3;
    const anchor = usePrevAnchor ? prevNode! : lastNode;
    const dE = toEastM - anchor.eastM;
    const dN = toNorthM - anchor.northM;
    const tailDist = Math.hypot(dE, dN);
    const baseCfg = this.layers.glideSettings ?? DEFAULT_GLIDE_SETTINGS;
    const ratio = Math.max(3, Math.min(18, this.layers.glideRatio ?? baseCfg.ratio));
    const cfg: GlideSettings = { ...baseCfg, ratio };
    const sink = sinkMs(cfg);
    const speedMs = Math.max(5, cfg.speedKmh / 3.6);
    const mode = this.layers.glideMode ?? 'Forecast';
    let tailDrop = 0;
    if (tailDist > 1e-3) {
      if (mode === 'Still air') {
        tailDrop = (tailDist * sink) / speedMs;
      } else {
        const midE = (anchor.eastM + toEastM) * 0.5;
        const midN = (anchor.northM + toNorthM) * 0.5;
        const midG = (anchor.gndM + endGround) * 0.5;
        const [wU, wV] = this.sampleWind3DForGlide(midE, midN, Math.max(midG + 10, anchor.altM), midG);
        if (!Number.isFinite(wU) || !Number.isFinite(wV)) return null;
        tailDrop = moveLoss(
          { east: dE / tailDist, north: dN / tailDist, distanceM: tailDist },
          speedMs,
          sink,
          { eastMs: wU, northMs: wV }
        );
      }
    }
    if (!Number.isFinite(tailDrop)) return null;
    const endAlt = Math.min(anchor.altM, anchor.altM - tailDrop);
    const arrivalM = endAlt - endGround;
    if (!Number.isFinite(arrivalM) || arrivalM < this.glideMinArrival || targetArr < this.glideMinArrival) return null;
    if (usePrevAnchor) {
      rawPts[rawPts.length - 1] = { eastM: toEastM, northM: toNorthM, altM: endAlt, gndM: endGround };
    } else if (tailDist > 18) {
      rawPts.push({ eastM: toEastM, northM: toNorthM, altM: endAlt, gndM: endGround });
    } else {
      rawPts[rawPts.length - 1] = { eastM: toEastM, northM: toNorthM, altM: endGround + Math.max(this.glideMinArrival, arrivalM), gndM: endGround };
    }

    const path: Array<{ lon: number; lat: number; altitude: number; ground: number; distance: number }> = [];
    let distAcc = 0;
    for (let i = 0; i < rawPts.length; i++) {
      const cur = rawPts[i]!;
      if (i > 0) {
        const prev = rawPts[i - 1]!;
        const segD = Math.hypot(cur.eastM - prev.eastM, cur.northM - prev.northM);
        if (segD > 260) {
          const midE = (prev.eastM + cur.eastM) * 0.5;
          const midN = (prev.northM + cur.northM) * 0.5;
          const midG = t.elevAt(midE, midN);
          const midAlt = (prev.altM + cur.altM) * 0.5;
          if (midAlt < midG) return null;
          const midGeo = localToLatLon(t.center, t.metresPerLon, midE, midN);
          path.push({
            lon: midGeo.lon,
            lat: midGeo.lat,
            altitude: midAlt,
            ground: midG,
            distance: distAcc + segD * 0.5
          });
        }
        distAcc += segD;
      }
      const geo = localToLatLon(t.center, t.metresPerLon, cur.eastM, cur.northM);
      path.push({
        lon: geo.lon,
        lat: geo.lat,
        altitude: cur.altM,
        ground: cur.gndM,
        distance: distAcc
      });
    }

    return { arrivalM: Math.max(0, arrivalM), distanceM: distAcc, startM: this.glideStartMsl, path };
  }

  private syncCameraGoal(snap: boolean): void {
    const t = this.terrain;
    let goalE = this.pointEastM;
    let goalN = this.pointNorthM;
    if (this.glide && t) {
      const [fromE, fromN] = latLonToLocal(t.center, t.metresPerLon, this.glide.from);
      if (this.glide.to) {
        const [toE, toN] = latLonToLocal(t.center, t.metresPerLon, this.glide.to);
        goalE = fromE * 0.62 + toE * 0.38;
        goalN = fromN * 0.62 + toN * 0.38;
      } else {
        goalE = fromE;
        goalN = fromN;
      }
    }
    const maxFocusR = SNOWGLOBE_RADIUS_M * 0.88;
    const r = Math.hypot(goalE, goalN);
    if (r > maxFocusR) {
      goalE = (goalE / r) * maxFocusR;
      goalN = (goalN / r) * maxFocusR;
    }
    const groundY = t ? this.mslToWorldY(t.elevAt(goalE, goalN)) : 0;
    const nextX = goalE;
    const nextY = groundY + 420;
    const nextZ = -goalN;
    if (snap) {
      this.focusX = this.flyStartX = this.targetFocusX = nextX;
      this.focusY = this.flyStartY = this.targetFocusY = nextY;
      this.focusZ = this.flyStartZ = this.targetFocusZ = nextZ;
      this.flyProgress = 1;
      return;
    }
    if (Math.hypot(nextX - this.targetFocusX, nextY - this.targetFocusY, nextZ - this.targetFocusZ) > 3) {
      this.flyStartX = this.focusX;
      this.flyStartY = this.focusY;
      this.flyStartZ = this.focusZ;
      this.targetFocusX = nextX;
      this.targetFocusY = nextY;
      this.targetFocusZ = nextZ;
      this.flyProgress = 0;
    }
  }

  /** Updates the selected point's 3D sounding focus and camera framing within the 30 km basin. */
  setPointFocus(focus: SnowglobePointFocus): void {
    const moved = Math.hypot(focus.eastM - this.pointEastM, focus.northM - this.pointNorthM) > 8;
    const nextSiteName = focus.siteName ?? '';
    const nextSectors = focus.windSectors ?? 0;
    const nextEst = Boolean(focus.windEstimated);
    const nextFromDeg = focus.surfaceWindFromDeg ?? null;
    const nextMps = focus.surfaceWindMps ?? null;
    const nextAloft = focus.aloftWind ?? null;
    const nextGust = focus.launchGustKmh ?? null;
    const nextRawWStar = focus.rawWStarMps ?? null;
    const nextDryLift = focus.dryLiftMslM ?? null;
    const nextHazard = Boolean(focus.weatherHazard);
    const nextCaution = Boolean(focus.weatherCaution);
    const nextLevels = focus.pointLevels ?? [];
    const aloftChanged =
      (nextAloft?.mps ?? null) !== (this.pointAloftWind?.mps ?? null) ||
      (nextAloft?.fromDeg ?? null) !== (this.pointAloftWind?.fromDeg ?? null);
    const metaChanged =
      nextSiteName !== this.pointSiteName ||
      (focus.liftMslM ?? null) !== this.pointLiftMslM ||
      nextDryLift !== this.pointDryLiftMslM ||
      (focus.lclMslM ?? null) !== this.pointLclMslM ||
      (focus.climbMps ?? null) !== this.pointClimbMps ||
      nextRawWStar !== this.pointRawWStarMps ||
      Boolean(focus.noLift) !== this.pointNoLift ||
      nextHazard !== this.pointWeatherHazard ||
      nextCaution !== this.pointWeatherCaution ||
      nextSectors !== this.pointWindSectors ||
      nextEst !== this.pointWindEstimated ||
      nextFromDeg !== this.pointSurfaceFromDeg ||
      nextMps !== this.pointSurfaceMps ||
      aloftChanged ||
      nextGust !== this.pointLaunchGustKmh ||
      nextLevels.length !== this.pointLevels.length;
    if (moved && this.hasInitialFocus && !this.layers.reducedMotion && focus.animate !== false) {
      this.selectAge = 0;
    }
    this.pointEastM = focus.eastM;
    this.pointNorthM = focus.northM;
    this.pointSiteName = nextSiteName;
    this.pointLiftMslM = focus.liftMslM ?? null;
    this.pointDryLiftMslM = nextDryLift;
    this.pointLclMslM = focus.lclMslM ?? null;
    this.pointClimbMps = focus.climbMps ?? null;
    this.pointRawWStarMps = nextRawWStar;
    this.pointNoLift = Boolean(focus.noLift);
    this.pointWeatherHazard = nextHazard;
    this.pointWeatherCaution = nextCaution;
    this.pointWindSectors = nextSectors;
    this.pointWindEstimated = nextEst;
    this.pointSurfaceFromDeg = nextFromDeg;
    this.pointSurfaceMps = nextMps;
    this.pointAloftWind = nextAloft;
    this.pointLaunchGustKmh = nextGust;
    this.pointLevels = nextLevels;
    this.updateBasinGlide();
    this.syncCameraGoal(focus.animate === false || Boolean(this.layers.reducedMotion) || !this.hasInitialFocus);
    if (this.terrain) this.hasInitialFocus = true;
    if (moved || metaChanged) {
      this.rebuildBeaconLines();
    }
    this.wake();
  }

  updateHover(cssX: number, cssY: number): boolean {
    const hit = this.pickTerrain(cssX, cssY);
    if (!hit) {
      if (this.hoverActive) {
        this.hoverActive = false;
        this.wake();
      }
      return false;
    }
    this.hoverXZ = [hit.eastM, -hit.northM];
    this.hoverActive = true;
    this.wake();
    return true;
  }

  clearHover(): void {
    if (this.hoverActive) {
      this.hoverActive = false;
      this.wake();
    }
  }

  setGlideFlight(glide: SnowglobeGlideState | null): void {
    this.glide = glide;
    this.syncCameraGoal(false);
    this.rebuildBeaconLines();
    this.wake();
  }

  /** Raycasts a CSS canvas click `(cssX, cssY)` onto the 30 km 3D terrain heightfield (~1.5 m binary-refined accuracy). */
  pickTerrain(cssX: number, cssY: number): { readonly eastM: number; readonly northM: number; readonly elevM: number } | null {
    const t = this.terrain;
    const invVp = this.lastInvVp;
    if (!t || !invVp) return null;
    const [cssW, cssH] = this.lastCssSize;
    if (cssW <= 0 || cssH <= 0) return null;

    const ndcX = (cssX / cssW) * 2 - 1;
    const ndcY = 1 - (cssY / cssH) * 2;
    const unproj = (ndcZ: number): [number, number, number] => {
      const x = invVp[0]! * ndcX + invVp[4]! * ndcY + invVp[8]! * ndcZ + invVp[12]!;
      const y = invVp[1]! * ndcX + invVp[5]! * ndcY + invVp[9]! * ndcZ + invVp[13]!;
      const z = invVp[2]! * ndcX + invVp[6]! * ndcY + invVp[10]! * ndcZ + invVp[14]!;
      const w = invVp[3]! * ndcX + invVp[7]! * ndcY + invVp[11]! * ndcZ + invVp[15]!;
      const invW = Math.abs(w) > 1e-7 ? 1 / w : 1;
      return [x * invW, y * invW, z * invW];
    };
    const [roX, roY, roZ] = this.lastCamPos;
    const [fpX, fpY, fpZ] = unproj(1);
    let rdX = fpX - roX, rdY = fpY - roY, rdZ = fpZ - roZ;
    const rdLen = Math.hypot(rdX, rdY, rdZ);
    if (rdLen < 1e-5) return null;
    rdX /= rdLen; rdY /= rdLen; rdZ /= rdLen;

    const R = SNOWGLOBE_RADIUS_M * 0.99;
    const a = rdX * rdX + rdZ * rdZ;
    let tMin = 80, tMax = 65_000;
    if (a > 1e-7) {
      const b = roX * rdX + roZ * rdZ;
      const c = roX * roX + roZ * roZ - R * R;
      const disc = b * b - a * c;
      if (disc < 0) return null;
      const s = Math.sqrt(disc);
      tMin = Math.max(tMin, (-b - s) / a);
      tMax = Math.min(tMax, (-b + s) / a);
    } else if (roX * roX + roZ * roZ > R * R) {
      return null;
    }
    const yTop = this.mslToWorldY(t.maxElevM + 120);
    const yBot = this.mslToWorldY(t.minElevM - 120);
    if (Math.abs(rdY) > 1e-6) {
      const ty0 = (yTop - roY) / rdY;
      const ty1 = (yBot - roY) / rdY;
      tMin = Math.max(tMin, Math.min(ty0, ty1));
      tMax = Math.min(tMax, Math.max(ty0, ty1));
    }
    if (tMax <= tMin) return null;

    const heightAbove = (dist: number): number => {
      const wx = roX + rdX * dist;
      const wy = roY + rdY * dist;
      const wz = roZ + rdZ * dist;
      return wy - this.mslToWorldY(t.elevAt(wx, -wz));
    };

    const steps = Math.min(320, Math.max(48, Math.ceil((tMax - tMin) / 135)));
    const stepD = (tMax - tMin) / steps;
    let prevT = tMin;
    let prevH = heightAbove(prevT);
    for (let i = 1; i <= steps; i++) {
      const curT = tMin + i * stepD;
      const curH = heightAbove(curT);
      if (curH <= 0 && prevH >= -30) {
        let lo = prevT, hi = curT;
        for (let b = 0; b < 8; b++) {
          const mid = (lo + hi) * 0.5;
          if (heightAbove(mid) > 0) lo = mid;
          else hi = mid;
        }
        const hitT = (lo + hi) * 0.5;
        const eastM = roX + rdX * hitT;
        const northM = -(roZ + rdZ * hitT);
        if (Math.hypot(eastM, northM) > R) return null;
        return { eastM, northM, elevM: t.elevAt(eastM, northM) };
      }
      prevT = curT;
      prevH = curH;
    }
    return null;
  }

  setAutoOrbit(on: boolean): void {
    this.autoOrbit = on;
    if (on) this.wake();
  }

  orbitBy(dAzimuth: number, dElevation: number): void {
    this.azimuth += dAzimuth;
    this.elevation = Math.max(0.05, Math.min(1.18, this.elevation + dElevation));
    if (Math.abs(dElevation) > 0.002) this.userPitched = true;
    this.wake();
  }

  zoomBy(scaleFactor: number): void {
    this.targetDistance = Math.max(2_500, Math.min(24_000, this.targetDistance * scaleFactor));
    this.wake();
  }

  private rebuildBeaconLines(): void {
    const t = this.terrain;
    if (!t) return;
    const f = this.frame;
    const verts: number[] = [];
    const tris: number[] = [];
    const thermalVerts: number[] = [];
    const pushLine = (
      x0: number, y0: number, z0: number,
      x1: number, y1: number, z1: number,
      r: number, g: number, b: number, a: number
    ) => {
      verts.push(x0, y0, z0, r, g, b, a, x1, y1, z1, r, g, b, a);
    };
    const pushTri = (
      x0: number, y0: number, z0: number,
      x1: number, y1: number, z1: number,
      x2: number, y2: number, z2: number,
      r: number, g: number, b: number, a: number
    ) => {
      tris.push(
        x0, y0, z0, r, g, b, a,
        x1, y1, z1, r, g, b, a,
        x2, y2, z2, r, g, b, a
      );
    };
    const pushRingAt = (cx: number, yWorld: number, cz: number, radiusM: number, r: number, g: number, b: number, a: number, dashed = false) => {
      const segs = 44;
      for (let i = 0; i < segs; i++) {
        if (dashed && (i & 1) === 1) continue;
        const a0 = (i / segs) * Math.PI * 2;
        const a1 = ((i + 1) / segs) * Math.PI * 2;
        pushLine(
          cx + Math.cos(a0) * radiusM, yWorld, cz - Math.sin(a0) * radiusM,
          cx + Math.cos(a1) * radiusM, yWorld, cz - Math.sin(a1) * radiusM,
          r, g, b, a
        );
      }
    };

    const px = this.pointEastM;
    const pz = -this.pointNorthM;
    const pGroundM = t.elevAt(this.pointEastM, this.pointNorthM);
    const pGroundY = this.mslToWorldY(pGroundM);
    const pushRing = (yWorld: number, radiusM: number, r: number, g: number, b: number, a: number, dashed = false) =>
      pushRingAt(px, yWorld, pz, radiusM, r, g, b, a, dashed);

    // Helper: builds a curved, wind-drifted 3D volumetric thermal column (`dx/dz = u(z) / w_thermal(z)`)
    const buildDriftedThermalColumn = (
      srcEastM: number,
      srcNorthM: number,
      groundM: number,
      topLiftM: number,
      dryTopM: number,
      wStar: number,
      cappedPeakNet: number | null,
      baseAlpha: number,
      radiusScale: number,
      withTickCollars: boolean
    ): { readonly topWx: number; readonly topWy: number; readonly topWz: number; readonly peakNet: number } => {
      const peakNet = Math.max(0.12, cappedPeakNet ?? peakNetClimbMps(wStar) ?? 0.25);
      const pulseSpeed = 1.6 + Math.min(3.8, peakNet * 0.95);
      const cxArr = new Float32Array(THERMAL_SLICES + 1);
      const cyArr = new Float32Array(THERMAL_SLICES + 1);
      const czArr = new Float32Array(THERMAL_SLICES + 1);
      const radArr = new Float32Array(THERMAL_SLICES + 1);
      const colArr = new Float32Array((THERMAL_SLICES + 1) * 3);

      const dz = (topLiftM - groundM) / THERMAL_SLICES;
      let rawDriftE = 0;
      let rawDriftN = 0;

      for (let k = 0; k <= THERMAL_SLICES; k++) {
        const frac = k / THERMAL_SLICES;
        const alt = groundM + frac * (topLiftM - groundM);
        const net = lenschowNetClimbAt(alt, groundM, topLiftM, dryTopM, wStar, cappedPeakNet);
        const [cr, cg, cb] = windgramClimbRgb(net);

        // Smoothly compress horizontal drift only beyond 2.4 km so extreme gales stay inside frame while preserving exact shear angle
        const rawDist = Math.hypot(rawDriftE, rawDriftN);
        const effDist = rawDist > 2_400 ? 2_400 + (rawDist - 2_400) * 0.28 : rawDist;
        const scale = rawDist > 1e-3 ? effDist / rawDist : 1;
        const curE = srcEastM + rawDriftE * scale;
        const curN = srcNorthM + rawDriftN * scale;

        cxArr[k] = curE;
        cyArr[k] = Math.max(this.mslToWorldY(groundM) + 2, this.mslToWorldY(alt));
        czArr[k] = -curN;
        colArr[k * 3] = cr;
        colArr[k * 3 + 1] = cg;
        colArr[k * 3 + 2] = cb;

        // Physical Lenschow buoyant column silhouette: focused ground trigger -> full thermal bubble core -> gentle TOL cap spread
        const coreSwell = Math.sin(frac * Math.PI) * (46 + Math.min(70, net * 19));
        const capFlare = (frac ** 3.2) * 68;
        radArr[k] = (62 + coreSwell + capFlare) * radiusScale;

        if (k < THERMAL_SLICES) {
          const [u, v] = this.sampleWind3D(curE, curN, alt, groundM);
          // Realistic boundary-layer plume tilt (`dx/dz ~ 0.46 * u / w_air`): ~20 deg lean in moderate wind, steeper in sheared gales
          const wEff = Math.max(1.15, net + SINK_RATE_MPS * 0.92);
          rawDriftE += u * (dz / wEff) * 0.46;
          rawDriftN += v * (dz / wEff) * 0.46;
        }
      }

      const pushTV = (
        x: number, y: number, z: number,
        nx: number, ny: number, nz: number,
        r: number, g: number, b: number,
        hFrac: number
      ) => {
        thermalVerts.push(x, y, z, nx, ny, nz, r, g, b, hFrac, baseAlpha, pulseSpeed);
      };

      for (let sl = 0; sl < THERMAL_SLICES; sl++) {
        const f0 = sl / THERMAL_SLICES, f1 = (sl + 1) / THERMAL_SLICES;
        const x0 = cxArr[sl]!, y0 = cyArr[sl]!, z0 = czArr[sl]!, rad0 = radArr[sl]!;
        const x1 = cxArr[sl + 1]!, y1 = cyArr[sl + 1]!, z1 = czArr[sl + 1]!, rad1 = radArr[sl + 1]!;
        const r0 = colArr[sl * 3]!, g0 = colArr[sl * 3 + 1]!, b0 = colArr[sl * 3 + 2]!;
        const r1 = colArr[(sl + 1) * 3]!, g1 = colArr[(sl + 1) * 3 + 1]!, b1 = colArr[(sl + 1) * 3 + 2]!;

        for (let s = 0; s < THERMAL_SIDES; s++) {
          const a0 = (s / THERMAL_SIDES) * Math.PI * 2;
          const a1 = ((s + 1) / THERMAL_SIDES) * Math.PI * 2;
          const ca0 = Math.cos(a0), sa0 = -Math.sin(a0);
          const ca1 = Math.cos(a1), sa1 = -Math.sin(a1);

          // Outward cylinder normal tilted slightly perpendicular to the curved thermal column
          const slopeX = (x1 - x0) / Math.max(12, y1 - y0);
          const slopeZ = (z1 - z0) / Math.max(12, y1 - y0);
          const ny0 = -(ca0 * slopeX + sa0 * slopeZ), nLen0 = Math.hypot(ca0, ny0, sa0) || 1;
          const ny1 = -(ca1 * slopeX + sa1 * slopeZ), nLen1 = Math.hypot(ca1, ny1, sa1) || 1;
          const nx0 = ca0 / nLen0, nny0 = ny0 / nLen0, nz0 = sa0 / nLen0;
          const nx1 = ca1 / nLen1, nny1 = ny1 / nLen1, nz1 = sa1 / nLen1;

          // CCW outward-facing triangles
          pushTV(x0 + ca0 * rad0, y0, z0 + sa0 * rad0, nx0, nny0, nz0, r0, g0, b0, f0);
          pushTV(x0 + ca1 * rad0, y0, z0 + sa1 * rad0, nx1, nny1, nz1, r0, g0, b0, f0);
          pushTV(x1 + ca0 * rad1, y1, z1 + sa0 * rad1, nx0, nny0, nz0, r1, g1, b1, f1);

          pushTV(x1 + ca0 * rad1, y1, z1 + sa0 * rad1, nx0, nny0, nz0, r1, g1, b1, f1);
          pushTV(x0 + ca1 * rad0, y0, z0 + sa1 * rad0, nx1, nny1, nz1, r0, g0, b0, f0);
          pushTV(x1 + ca1 * rad1, y1, z1 + sa1 * rad1, nx1, nny1, nz1, r1, g1, b1, f1);
        }
      }

      if (withTickCollars) {
        const tickStepM = this.layers.imperial ? 304.8 : 250;
        const firstTickM = Math.ceil((groundM + 60) / tickStepM) * tickStepM;
        for (let alt = firstTickM; alt < topLiftM - 45; alt += tickStepM) {
          const frac = (alt - groundM) / Math.max(1, topLiftM - groundM);
          const idx = Math.min(THERMAL_SLICES - 1, Math.max(0, Math.floor(frac * THERMAL_SLICES)));
          const sub = frac * THERMAL_SLICES - idx;
          const tx = cxArr[idx]! + (cxArr[idx + 1]! - cxArr[idx]!) * sub;
          const ty = cyArr[idx]! + (cyArr[idx + 1]! - cyArr[idx]!) * sub;
          const tz = czArr[idx]! + (czArr[idx + 1]! - czArr[idx]!) * sub;
          const tr = (radArr[idx]! + (radArr[idx + 1]! - radArr[idx]!) * sub) * 0.92;
          pushRingAt(tx, ty, tz, tr, 0.98, 0.99, 1.0, 0.62);
        }
      }

      return {
        topWx: cxArr[THERMAL_SLICES]!,
        topWy: cyArr[THERMAL_SLICES]!,
        topWz: czArr[THERMAL_SLICES]!,
        peakNet
      };
    };

    const u01Pt = Math.max(0, Math.min(1, this.pointEastM / (2 * SNOWGLOBE_RADIUS_M) + 0.5));
    const v01Pt = Math.max(0, Math.min(1, this.pointNorthM / (2 * SNOWGLOBE_RADIUS_M) + 0.5));
    const spatialMaskPt = f ? bilerpGrid(f.liftMask64, FIELD_TEX_SIDE, u01Pt, v01Pt) : 0;
    const spatialLiftPt = f && spatialMaskPt >= 0.45 ? bilerpGrid(f.liftMsl64, FIELD_TEX_SIDE, u01Pt, v01Pt) : null;
    const spatialDryLiftPt = f && spatialMaskPt >= 0.45 ? bilerpGrid(f.dryLiftMsl64, FIELD_TEX_SIDE, u01Pt, v01Pt) : null;
    const spatialWStarPt = f && spatialMaskPt >= 0.45 ? bilerpGrid(f.climb64, FIELD_TEX_SIDE, u01Pt, v01Pt) : 0;
    const spatialCappedClimbPt = f && spatialMaskPt >= 0.45 ? bilerpGrid(f.cappedClimb64, FIELD_TEX_SIDE, u01Pt, v01Pt) : null;

    const liftMsl = this.pointNoLift
      ? null
      : (this.pointLiftMslM !== null ? this.pointLiftMslM : spatialLiftPt);
    const dryLiftMsl = this.pointNoLift
      ? null
      : (this.pointDryLiftMslM ?? spatialDryLiftPt ?? liftMsl);
    const hasLiftBar = liftMsl !== null && liftMsl > pGroundM + 25;
    const lclMsl = this.pointLclMslM;
    this.activePointLiftMsl = hasLiftBar ? liftMsl : null;
    this.activePointLclMsl = lclMsl !== null && lclMsl > pGroundM + 40 ? lclMsl : null;
    this.heroTolWorld = null;

    const topMsl = Math.max(
      pGroundM + 1100,
      liftMsl ?? 0,
      lclMsl ?? 0
    );
    const topY = this.mslToWorldY(topMsl);

    // Vertical sounding plumb mast at `(px, pz)`
    pushLine(px, pGroundY + 6, pz, px, topY + 130, pz, 0.86, 0.92, 1.0, 0.42);

    // 1. Selected point wind-drifted 3D thermal column and drift drop line
    const heroCapClimb = this.pointClimbMps !== null ? this.pointClimbMps : spatialCappedClimbPt;
    const heroWStar = this.pointRawWStarMps !== null && this.pointRawWStarMps > 0
      ? this.pointRawWStarMps
      : heroCapClimb !== null && heroCapClimb > 0
        ? (heroCapClimb + SINK_RATE_MPS) / LENSCHOW_F_MAX
        : spatialWStarPt;
    if (hasLiftBar && this.layers.lift && (heroCapClimb === null || heroCapClimb > 0.02)) {
      const hero = buildDriftedThermalColumn(
        this.pointEastM,
        this.pointNorthM,
        pGroundM,
        liftMsl!,
        Math.max(liftMsl!, dryLiftMsl ?? liftMsl!),
        heroWStar,
        heroCapClimb,
        0.88,
        1.18,
        true
      );
      this.heroTolWorld = [hero.topWx, hero.topWy, hero.topWz];
      const [capRCol, capGCol, capBCol] = windgramClimbRgb(hero.peakNet);
      pushRingAt(hero.topWx, hero.topWy, hero.topWz, 390, capRCol, capGCol, capBCol, 0.95);
      pushRingAt(hero.topWx, hero.topWy, hero.topWz, 260, capRCol, capGCol, capBCol, 0.46);

      // Drift vector at TOL and ground drop marker when drift exceeds 180 m
      const driftDx = hero.topWx - px;
      const driftDz = hero.topWz - pz;
      const driftM = Math.hypot(driftDx, driftDz);
      if (driftM > 180) {
        pushLine(px, hero.topWy, pz, hero.topWx, hero.topWy, hero.topWz, capRCol, capGCol, capBCol, 0.72);
        const tolGroundM = t.elevAt(hero.topWx, -hero.topWz);
        const tolGroundY = this.mslToWorldY(tolGroundM) + 8;
        const dropSteps = 12;
        for (let d = 0; d < dropSteps; d += 2) {
          const yA = tolGroundY + (d / dropSteps) * (hero.topWy - tolGroundY);
          const yB = tolGroundY + ((d + 1) / dropSteps) * (hero.topWy - tolGroundY);
          pushLine(hero.topWx, yA, hero.topWz, hero.topWx, yB, hero.topWz, capRCol, capGCol, capBCol, 0.36);
        }
        pushRingAt(hero.topWx, tolGroundY, hero.topWz, 145, capRCol, capGCol, capBCol, 0.62, true);
      }
    }

    // 1b. Surrounding Basin Wind-Drifted 3D Thermal Columns (only when real 8x8 spatial `/samples` grid loaded)
    if (f && f.spatialReady && this.layers.lift) {
      const sampleLiftAt = (eastM: number, northM: number): { liftM: number; dryLiftM: number; mask: number; wStar: number; cappedNet: number } => {
        const u01 = Math.max(0, Math.min(1, eastM / (2 * SNOWGLOBE_RADIUS_M) + 0.5));
        const v01 = Math.max(0, Math.min(1, northM / (2 * SNOWGLOBE_RADIUS_M) + 0.5));
        return {
          liftM: bilerpGrid(f.liftMsl64, FIELD_TEX_SIDE, u01, v01),
          dryLiftM: bilerpGrid(f.dryLiftMsl64, FIELD_TEX_SIDE, u01, v01),
          mask: bilerpGrid(f.liftMask64, FIELD_TEX_SIDE, u01, v01),
          wStar: bilerpGrid(f.climb64, FIELD_TEX_SIDE, u01, v01),
          cappedNet: bilerpGrid(f.cappedClimb64, FIELD_TEX_SIDE, u01, v01)
        };
      };

      // Dashed TOL datum rings at 5 km and 10 km radius
      for (const [ringR, ringSegs, ringAlpha] of [
        [5_000, 72, 0.22],
        [10_000, 88, 0.16]
      ] as const) {
        for (let i = 0; i < ringSegs; i++) {
          if ((i & 1) === 1) continue;
          const a0 = (i / ringSegs) * Math.PI * 2;
          const a1 = ((i + 1) / ringSegs) * Math.PI * 2;
          const e0 = Math.cos(a0) * ringR, n0 = Math.sin(a0) * ringR;
          const e1 = Math.cos(a1) * ringR, n1 = Math.sin(a1) * ringR;
          const s0 = sampleLiftAt(e0, n0), s1 = sampleLiftAt(e1, n1);
          const g0 = t.elevAt(e0, n0), g1 = t.elevAt(e1, n1);
          if (s0.mask < 0.45 || s1.mask < 0.45 || s0.liftM < g0 + 20 || s1.liftM < g1 + 20) continue;
          const meanNet = (s0.cappedNet + s1.cappedNet) * 0.5;
          if (meanNet <= 0.02) continue;
          const [rr, rg, rb] = windgramClimbRgb(meanNet);
          pushLine(
            e0, this.mslToWorldY(s0.liftM), -n0,
            e1, this.mslToWorldY(s1.liftM), -n1,
            rr, rg, rb, ringAlpha
          );
        }
      }

      // 8 strongest sunlit ridge thermal columns across the valley
      let addedCols = 0;
      for (const [baseR, count, phase] of [[4_200, 4, 0.35], [8_400, 5, 0.78]] as const) {
        for (let k = 0; k < count; k++) {
          if (addedCols >= 8) break;
          const baseAng = phase + (k / count) * Math.PI * 2;
          let bestE = Math.cos(baseAng) * baseR;
          let bestN = Math.sin(baseAng) * baseR;
          let bestG = t.elevAt(bestE, bestN);
          for (const dR of [-900, 0, 900]) {
            for (const dA of [-0.10, 0, 0.10]) {
              const candE = Math.cos(baseAng + dA) * (baseR + dR);
              const candN = Math.sin(baseAng + dA) * (baseR + dR);
              const candG = t.elevAt(candE, candN);
              if (candG > bestG) {
                bestG = candG;
                bestE = candE;
                bestN = candN;
              }
            }
          }
          if (Math.hypot(bestE - this.pointEastM, bestN - this.pointNorthM) < 1_800) continue;
          const s = sampleLiftAt(bestE, bestN);
          if (s.mask < 0.48 || s.liftM < bestG + 140 || s.cappedNet <= 0.05) continue;

          const col = buildDriftedThermalColumn(bestE, bestN, bestG, s.liftM, Math.max(s.liftM, s.dryLiftM), s.wStar, s.cappedNet, 0.36, 1.25, false);
          const [pr, pg, pb] = windgramClimbRgb(col.peakNet);
          pushRingAt(col.topWx, col.topWy, col.topWz, 270, pr, pg, pb, 0.38, true);
          addedCols++;
        }
      }
    }

    // 2. Wind Speeds on the Way Up (strictly from the selected point's real `/profile` sounding levels)
    this.climbRungSpecs = [];
    const nearBasinCenter = Math.hypot(this.pointEastM, this.pointNorthM) < 350;
    const rungLevels = this.pointLevels.length > 0 ? this.pointLevels : (nearBasinCenter && f ? f.levels : []);
    if (f && this.layers.wind && rungLevels.length > 0) {
      const climbTopMsl = hasLiftBar ? liftMsl! : pGroundM + 1200;
      const climbSpanM = Math.max(240, climbTopMsl - pGroundM);
      const rungStepM = Math.max(140, Math.min(280, climbSpanM / 6));
      const hodoTips: Array<{ x: number; y: number; z: number; msl: number; r: number; g: number; b: number; u: number; v: number; spd: number }> = [];

      for (let msl = pGroundM + 45; msl <= topMsl + 220; msl += rungStepM) {
        const uv = this.sampleProfileLevelWind(rungLevels, msl);
        if (!uv) continue;
        const [u, v] = uv;
        const spd = Math.hypot(u, v);
        if (!Number.isFinite(spd) || spd < 0.25) continue;
        const y = this.mslToWorldY(msl);
        const lenM = Math.min(2100, 200 + spd * 115);
        const ux = u / spd, uz = -v / spd;
        const tipX = px + ux * lenM, tipZ = pz + uz * lenM;
        const [cr, cg, cb] = windTierRgb(spd);
        const inClimb = msl <= climbTopMsl + 40;
        const lineA = inClimb ? 0.96 : 0.52;

        pushLine(px, y, pz, tipX, y, tipZ, cr, cg, cb, lineA);
        const headLen = Math.min(210, lenM * 0.24);
        const perpX = -uz, perpZ = ux;
        pushTri(
          tipX, y, tipZ,
          tipX - ux * headLen + perpX * headLen * 0.46, y, tipZ - uz * headLen + perpZ * headLen * 0.46,
          tipX - ux * headLen - perpX * headLen * 0.46, y, tipZ - uz * headLen - perpZ * headLen * 0.46,
          cr, cg, cb, lineA
        );
        hodoTips.push({ x: tipX, y, z: tipZ, msl, r: cr, g: cg, b: cb, u, v, spd });
      }

      if (hasLiftBar) {
        const uvTol = this.sampleProfileLevelWind(rungLevels, liftMsl!);
        const uTol = uvTol ? uvTol[0] : NaN;
        const vTol = uvTol ? uvTol[1] : NaN;
        const spdTol = Math.hypot(uTol, vTol);
        if (Number.isFinite(spdTol) && spdTol >= 0.25) {
          const yTol = this.mslToWorldY(liftMsl!);
          const lenTol = Math.min(2100, 200 + spdTol * 115);
          const ux = uTol / spdTol, uz = -vTol / spdTol;
          const tipX = px + ux * lenTol, tipZ = pz + uz * lenTol;
          const [cr, cg, cb] = windTierRgb(spdTol);
          pushLine(px, yTol, pz, tipX, yTol, tipZ, cr, cg, cb, 1.0);
          hodoTips.push({ x: tipX, y: yTol, z: tipZ, msl: liftMsl!, r: cr, g: cg, b: cb, u: uTol, v: vTol, spd: spdTol });
          hodoTips.sort((a, b) => a.msl - b.msl);
        }
      }

      for (let i = 0; i + 1 < hodoTips.length; i++) {
        const a = hodoTips[i]!, b = hodoTips[i + 1]!;
        const inClimb = b.msl <= climbTopMsl + 60;
        pushLine(a.x, a.y, a.z, b.x, b.y, b.z, 0.56, 0.86, 1.0, inClimb ? 0.88 : 0.42);
        const sailA = inClimb ? 0.22 : 0.07;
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
          this.climbRungSpecs.push({
            key: `w${idx}`,
            wx: px + (p.x - px) * 1.06,
            wy: p.y,
            wz: pz + (p.z - pz) * 1.06,
            altitudeM: p.msl,
            u: p.u,
            v: p.v,
            speedMps: p.spd,
            tier: windTierId(p.spd)
          });
        });
      }
    }

    if (this.activePointLclMsl !== null && this.layers.clouds) {
      const yLcl = this.mslToWorldY(this.activePointLclMsl);
      // Horizontal cloud-base reference disc (720 m radius)
      const discSegs = 32;
      const discR = 720;
      for (let i = 0; i < discSegs; i++) {
        const a0 = (i / discSegs) * Math.PI * 2;
        const a1 = ((i + 1) / discSegs) * Math.PI * 2;
        pushTri(
          px, yLcl, pz,
          px + Math.cos(a0) * discR, yLcl, pz - Math.sin(a0) * discR,
          px + Math.cos(a1) * discR, yLcl, pz - Math.sin(a1) * discR,
          0.74, 0.92, 1.0, 0.11
        );
      }
      pushRing(yLcl, discR, 0.72, 0.93, 1.0, 0.92, true);
      pushRing(yLcl, 4_800, 0.72, 0.93, 1.0, 0.22, true);
    }

    // 2b. Subtle 3D Catalogued Launch POI Ground Markers (quiet warm-white ridge pins on nearby launches)
    for (const poi of this.launchPois) {
      if (Math.hypot(poi.eastM - this.pointEastM, poi.northM - this.pointNorthM) < 220) continue;
      const py = this.mslToWorldY(poi.elevM);
      const pwx = poi.eastM, pwz = -poi.northM;
      pushRingAt(pwx, py + 7, pwz, 62, 0.98, 0.96, 0.90, 0.58);
      pushLine(pwx, py + 7, pwz, pwx, py + 58, pwz, 0.98, 0.96, 0.90, 0.55);
    }

    // 2c. 3D upslope ridge-lift arrows (`ridge-rules.ts` / `surface-stability.ts` / `ridge-field.ts` parity)
    const daylightRidge = this.sunDir[3] > 0;
    const fallbackGustSafe = this.pointLaunchGustKmh !== null && this.pointLaunchGustKmh < TOO_STRONG_GUST_MPS * 3.6;
    if (this.layers.ridge && daylightRidge && this.ridgeRgba && this.ridgeSide > 4 && f && f.levels.length > 0) {
      const side = this.ridgeSide;
      const rgba = this.ridgeRgba;
      const sp = f.spatialWind?.windValid ? f.spatialWind : null;
      const profGroundM = f.profileTerrainM ?? Math.min(t.centerElevM, f.levels[0]!.heightM - 10);
      const prof10 = this.sampleProfileLevelWind(f.levels, profGroundM + 10);
      const prof100 = this.sampleProfileLevelWind(f.levels, profGroundM + 100);
      const profShearU50 = prof10 && prof100 ? (prof100[0] - prof10[0]) * WIND_50M_T : null;
      const profShearV50 = prof10 && prof100 ? (prof100[1] - prof10[1]) * WIND_50M_T : null;
      const prof50Direct = this.sampleProfileLevelWind(f.levels, profGroundM + 50);

      // Select `/profile` level nearest `SURFACE_STABILITY.targetAglM` (100 m) within `[50, 400] m` above model ground
      let stabLevel: VerticalWindLevel | null = null;
      let bestStabDist = Infinity;
      for (const lv of f.levels) {
        const agl = lv.heightM - profGroundM;
        const dist = Math.abs(agl - SURFACE_STABILITY.targetAglM);
        if (agl >= SURFACE_STABILITY.minAglM && agl <= SURFACE_STABILITY.maxAglM && lv.tempC !== null && lv.pressureHpa !== null && dist < bestStabDist) {
          stabLevel = lv;
          bestStabDist = dist;
        }
      }
      const sfcP = f.surfacePressureHpa ?? (f.levels[0]?.pressureHpa !== null && f.levels[0]?.pressureHpa !== undefined
        ? f.levels[0].pressureHpa * Math.exp(Math.max(0, f.levels[0].heightM - profGroundM) / 8_200)
        : NaN);
      const thetaLvl = stabLevel && stabLevel.tempC !== null && stabLevel.pressureHpa !== null
        ? potentialTemperatureK(stabLevel.tempC + KELVIN_OFFSET, stabLevel.pressureHpa)
        : NaN;
      const stabDenom = stabLevel
        ? Math.min(stabLevel.heightM - profGroundM, SURFACE_STABILITY.deepAglM) - 2
        : NaN;

      const evalStabilityClass = (u01: number, v01: number): number => {
        if (!stabLevel || !Number.isFinite(thetaLvl) || !Number.isFinite(sfcP) || !(stabDenom > 0)) return STABLE_UNKNOWN;
        const sfcT = sp ? bilerpGrid(sp.tempC, WIND_GRID_SIDE, u01, v01) : NaN;
        if (!Number.isFinite(sfcT)) return STABLE_UNKNOWN;
        const thetaSfc = potentialTemperatureK(sfcT + KELVIN_OFFSET, sfcP);
        if (!Number.isFinite(thetaSfc)) return STABLE_UNKNOWN;
        const riseK = ((thetaLvl - thetaSfc) * SURFACE_STABILITY.scaleM) / stabDenom;
        if (!Number.isFinite(riseK)) return STABLE_UNKNOWN;
        return riseK <= STABLE_SLIGHT_K ? STABLE_NONE : riseK <= STABLE_STRONG_K ? STABLE_SLIGHT : STABLE_STRONG;
      };

      const candidates: Array<{ eastM: number; northM: number; netRidge: number }> = [];
      const maxDemR = SNOWGLOBE_RADIUS_M * 0.96;

      const evalCell = (row: number, col: number): { eastM: number; northM: number; netRidge: number } | null => {
        const idx = (row * side + col) * 4;
        if (rgba[idx + 3] !== 255) return null;

        const u01 = col / (side - 1);
        const v01 = row / (side - 1);
        const eastM = (u01 * 2 - 1) * SNOWGLOBE_RADIUS_M;
        const northM = (v01 * 2 - 1) * SNOWGLOBE_RADIUS_M;
        if (Math.hypot(eastM, northM) > SNOWGLOBE_RADIUS_M * 0.89) return null;

        // Per-cell 10 m gust check (`< TOO_STRONG_GUST_MPS`), falling back to point gust only when spatial gust layer is absent
        if (sp && sp.hasGustLayer) {
          const locGust = bilerpGrid(sp.gust10, WIND_GRID_SIDE, u01, v01);
          if (!Number.isFinite(locGust) || locGust >= TOO_STRONG_GUST_MPS) return null;
        } else if (!fallbackGustSafe) {
          return null;
        }

        const gnd = t.elevAt(eastM, northM);

        // Terrain-following 50 m AGL slope wind (`ridge-field.ts:27-28, 100-102`)
        let uW = NaN, vW = NaN;
        if (sp) {
          const locU10 = bilerpGrid(sp.u10, WIND_GRID_SIDE, u01, v01);
          const locV10 = bilerpGrid(sp.v10, WIND_GRID_SIDE, u01, v01);
          if (profShearU50 !== null && profShearV50 !== null) {
            uW = locU10 + profShearU50;
            vW = locV10 + profShearV50;
          } else {
            const locUBl = bilerpGrid(sp.uBl, WIND_GRID_SIDE, u01, v01);
            const locVBl = bilerpGrid(sp.vBl, WIND_GRID_SIDE, u01, v01);
            uW = locU10 + (locUBl - locU10) * WIND_50M_T;
            vW = locV10 + (locVBl - locV10) * WIND_50M_T;
          }
        } else if (prof50Direct) {
          uW = prof50Direct[0];
          vW = prof50Direct[1];
        }
        const spd50 = Math.hypot(uW, vW);
        const stClass = evalStabilityClass(u01, v01);
        // `STABLE_UNKNOWN` withholds ridge lift below `STABLE_MAX_MPS[STABLE_STRONG]` (`8.1 m/s`), matching `ridge-render.ts:90`
        const minStableWindMps = stClass === STABLE_UNKNOWN
          ? STABLE_MAX_MPS[STABLE_STRONG]!
          : (STABLE_MAX_MPS[stClass] ?? -1);
        if (!Number.isFinite(spd50) || spd50 <= minStableWindMps || spd50 < 1.2 || spd50 >= TOO_STRONG_MPS) return null;

        const rgE = (rgba[idx]! - 128) / 110;
        const rgN = (rgba[idx + 1]! - 128) / 110;
        const baseLift = uW * rgE + vW * rgN;
        if (baseLift <= FACE_SLOPE * spd50) return null;

        // Upwind ridge/plateau/massif lee-wake suppression (`WAKE_DROP_M`, `1:LEE_CARRY`, `WAKE_MAX_M = 6,000 m`)
        if (spd50 >= LEE_MIN_MPS) {
          const upX = -uW / spd50, upY = -vW / spd50;
          let minBetweenG = gnd;
          for (let dM = 200; dM <= WAKE_MAX_M; dM += 200) {
            const ue = eastM + upX * dM;
            const un = northM + upY * dM;
            if (Math.hypot(ue, un) > maxDemR) {
              // Upwind ray exits the 15 km DEM disc before clearing `WAKE_MAX_M` -> withhold unknown shelter
              if (dM < 2_400) return null;
              break;
            }
            const ug = t.elevAt(ue, un);
            if (ug < minBetweenG) minBetweenG = ug;
            if (ug - minBetweenG >= WAKE_DROP_M && (ug - gnd) > dM / LEE_CARRY) {
              return null;
            }
          }
        }

        const rix = rgba[idx + 2]! / 255;
        const netRidge = Math.exp(-RIX_K * rix) * baseLift - RIDGE_SINK_MPS;
        return netRidge > 0.08 ? { eastM, northM, netRidge } : null;
      };

      const patchStep = 3;
      for (let r0 = 1; r0 < side - 1; r0 += patchStep) {
        for (let c0 = 1; c0 < side - 1; c0 += patchStep) {
          let best: { eastM: number; northM: number; netRidge: number } | null = null;
          for (let dr = 0; dr < patchStep && r0 + dr < side - 1; dr++) {
            for (let dc = 0; dc < patchStep && c0 + dc < side - 1; dc++) {
              const hit = evalCell(r0 + dr, c0 + dc);
              if (hit && (!best || hit.netRidge > best.netRidge)) best = hit;
            }
          }
          if (best) candidates.push(best);
        }
      }
      candidates.sort((a, b) => b.netRidge - a.netRidge);

      const maxArrows = this.isMobile ? 75 : 115;
      for (let i = 0; i < Math.min(maxArrows, candidates.length); i++) {
        const c = candidates[i]!;
        const eps = 130;
        const gx = t.elevAt(c.eastM + eps, c.northM) - t.elevAt(c.eastM - eps, c.northM);
        const gy = t.elevAt(c.eastM, c.northM + eps) - t.elevAt(c.eastM, c.northM - eps);
        const gLen = Math.hypot(gx, gy);
        const upE = gLen > 1 ? gx / gLen : 0;
        const upN = gLen > 1 ? gy / gLen : 1;

        const riseWorld = (90 + Math.min(520, c.netRidge * 240)) * SNOWGLOBE_EXAG;
        const halfW = 14 + Math.min(28, c.netRidge * 12);
        const runM = Math.min(240, 110 + c.netRidge * 48);
        const [cr, cg, cb] = windgramClimbRgb(c.netRidge);

        const e0 = c.eastM - upE * runM, n0 = c.northM - upN * runM;
        const e1 = c.eastM - upE * runM * 0.35, n1 = c.northM - upN * runM * 0.35;
        const e2 = c.eastM + upE * 28, n2 = c.northM + upN * 28;

        const y0 = this.mslToWorldY(t.elevAt(e0, n0)) + 16;
        const y1 = this.mslToWorldY(t.elevAt(e1, n1)) + 26 + riseWorld * 0.24;
        const crestY = this.mslToWorldY(t.elevAt(c.eastM, c.northM)) + 28;
        const tipY = crestY + riseWorld;
        const neckY = tipY - Math.min(135, riseWorld * 0.34);

        const pts: ReadonlyArray<readonly [number, number, number, number]> = [
          [e0, y0, -n0, 0.20],
          [e1, y1, -n1, 0.56],
          [e2, neckY, -n2, 0.88]
        ];

        // Crossed orthogonal vanes (along-ridge + upslope) so arrows stay legible across orbit angles
        const axX = -upN, axZ = -upE; // along ridge crest in world XZ (+X east, +Z -north)
        const bxX = upE, bxZ = -upN;  // upslope normal in world XZ

        for (const [vx, vz, vaneAlpha] of [[axX, axZ, 0.86], [bxX, bxZ, 0.58]] as const) {
          for (let s = 0; s + 1 < pts.length; s++) {
            const pA = pts[s]!, pB = pts[s + 1]!;
            const wA = halfW * (0.72 + s * 0.28);
            const wB = halfW * (0.72 + (s + 1) * 0.28);
            const aSeg = ((pA[3] + pB[3]) * 0.5) * vaneAlpha;
            pushTri(
              pA[0] - vx * wA, pA[1], pA[2] - vz * wA,
              pA[0] + vx * wA, pA[1], pA[2] + vz * wA,
              pB[0] - vx * wB, pB[1], pB[2] - vz * wB,
              cr, cg, cb, aSeg
            );
            pushTri(
              pB[0] - vx * wB, pB[1], pB[2] - vz * wB,
              pA[0] + vx * wA, pA[1], pA[2] + vz * wA,
              pB[0] + vx * wB, pB[1], pB[2] + vz * wB,
              cr, cg, cb, aSeg
            );
          }
          // Crisp upward 3D arrowhead above ridge crest
          const headW = halfW * 2.35;
          pushTri(
            e2, tipY, -n2,
            e2 - vx * headW, neckY, -n2 - vz * headW,
            e2 + vx * headW, neckY, -n2 + vz * headW,
            Math.min(1, cr * 1.12 + 0.08), Math.min(1, cg * 1.12 + 0.08), Math.min(1, cb * 1.12 + 0.08), 0.92 * vaneAlpha
          );
        }
        // Bright center spine
        pushLine(e0, y0, -n0, e1, y1, -n1, 1, 1, 1, 0.42);
        pushLine(e1, y1, -n1, e2, tipY, -n2, 1, 1, 1, 0.82);
      }
    }

    // 3. 3D Glide Flight Path Ribbon, AGL-Clearance Drop Curtain & Arrival Target Bullseye
    this.glideArrivalWorld = null;
    if (this.glide) {
      const g = this.glide;
      const [fromEastM, fromNorthM] = latLonToLocal(t.center, t.metresPerLon, g.from);
      const fromGndM = t.elevAt(fromEastM, fromNorthM);
      const startMsl = g.startM ?? fromGndM + 15;
      const fromWx = fromEastM, fromWz = -fromNorthM;
      const fromGroundY = this.mslToWorldY(fromGndM);
      const startY = this.mslToWorldY(startMsl);
      pushRingAt(fromWx, fromGroundY + 10, fromWz, 165, 0.98, 0.56, 0.14, 0.95);
      if (startY > fromGroundY + 12) {
        pushLine(fromWx, fromGroundY + 8, fromWz, fromWx, startY, fromWz, 0.98, 0.72, 0.24, 0.92);
        pushRingAt(fromWx, startY, fromWz, 115, 0.98, 0.78, 0.28, 0.92);
      }

      if (g.path.length >= 2) {
        const nodes = g.path.map(pt => {
          const [ptEastM, ptNorthM] = latLonToLocal(t.center, t.metresPerLon, pt);
          const terrM = t.elevAt(ptEastM, ptNorthM);
          const aglM = pt.altitude - pt.ground;
          return {
            wx: ptEastM,
            wz: -ptNorthM,
            wy: this.mslToWorldY(pt.altitude),
            wyGnd: this.mslToWorldY(terrM) + 4,
            aglM,
            distM: pt.distance
          };
        });

        const halfW = 72;
        let nextRibDist = 500;
        for (let i = 0; i + 1 < nodes.length; i++) {
          const p0 = nodes[i]!, p1 = nodes[i + 1]!;
          const dx = p1.wx - p0.wx, dz = p1.wz - p0.wz;
          const segLen = Math.hypot(dx, dz);
          if (segLen < 0.5) continue;
          const nx = (-dz / segLen) * halfW, nz = (dx / segLen) * halfW;
          const [cr, cg, cb] = glideClearanceRgb(Math.min(p0.aglM, p1.aglM));

          // 3D Flight Path Ribbon + Crisp Spine & Wingtip Rails
          pushTri(p0.wx - nx, p0.wy, p0.wz - nz, p0.wx + nx, p0.wy, p0.wz + nz, p1.wx - nx, p1.wy, p1.wz - nz, cr, cg, cb, 0.74);
          pushTri(p1.wx - nx, p1.wy, p1.wz - nz, p0.wx + nx, p0.wy, p0.wz + nz, p1.wx + nx, p1.wy, p1.wz + nz, cr, cg, cb, 0.74);
          pushLine(p0.wx, p0.wy + 3, p0.wz, p1.wx, p1.wy + 3, p1.wz, 0.98, 0.99, 1.0, 0.95);
          pushLine(p0.wx - nx, p0.wy, p0.wz - nz, p1.wx - nx, p1.wy, p1.wz - nz, cr, cg, cb, 0.94);
          pushLine(p0.wx + nx, p0.wy, p0.wz + nz, p1.wx + nx, p1.wy, p1.wz + nz, cr, cg, cb, 0.94);

          // Translucent Vertical AGL-Clearance Drop Curtain to 3D Terrain
          const yBot0 = Math.min(p0.wy, p0.wyGnd);
          const yBot1 = Math.min(p1.wy, p1.wyGnd);
          pushTri(p0.wx, p0.wy, p0.wz, p0.wx, yBot0, p0.wz, p1.wx, p1.wy, p1.wz, cr, cg, cb, 0.20);
          pushTri(p1.wx, p1.wy, p1.wz, p0.wx, yBot0, p0.wz, p1.wx, yBot1, p1.wz, cr, cg, cb, 0.20);
          pushLine(p0.wx, p0.wyGnd, p0.wz, p1.wx, p1.wyGnd, p1.wz, cr, cg, cb, 0.44);

          if (p1.distM >= nextRibDist) {
            pushLine(p1.wx, yBot1, p1.wz, p1.wx, p1.wy, p1.wz, cr, cg, cb, 0.42);
            // Forward glide chevron on ribbon every ~1 km
            if (Math.round(nextRibDist / 500) % 2 === 0) {
              const ux = dx / segLen, uz = dz / segLen;
              const chevBack = 140;
              pushLine(p1.wx - ux * chevBack - nx * 1.15, p1.wy + 5, p1.wz - uz * chevBack - nz * 1.15, p1.wx, p1.wy + 5, p1.wz, 1.0, 1.0, 1.0, 0.88);
              pushLine(p1.wx - ux * chevBack + nx * 1.15, p1.wy + 5, p1.wz - uz * chevBack + nz * 1.15, p1.wx, p1.wy + 5, p1.wz, 1.0, 1.0, 1.0, 0.88);
            }
            nextRibDist += 500;
          }
        }

        const last = nodes[nodes.length - 1]!;
        const [ar, ag, ab] = glideClearanceRgb(g.arrivalM ?? last.aglM);
        pushRingAt(last.wx, last.wyGnd + 6, last.wz, 195, ar, ag, ab, 0.96);
        pushRingAt(last.wx, last.wyGnd + 6, last.wz, 330, ar, ag, ab, 0.48);
        pushLine(last.wx, last.wyGnd + 6, last.wz, last.wx, Math.max(last.wy, last.wyGnd + 85), last.wz, ar, ag, ab, 0.94);
        this.glideArrivalWorld = [last.wx, Math.max(last.wy, last.wyGnd) + 120, last.wz];
      } else if (g.to) {
        const [toEastM, toNorthM] = latLonToLocal(t.center, t.metresPerLon, g.to);
        if (Math.hypot(toEastM, toNorthM) < SNOWGLOBE_RADIUS_M * 0.96) {
          const toGndY = this.mslToWorldY(t.elevAt(toEastM, toNorthM));
          pushRingAt(toEastM, toGndY + 10, -toNorthM, 210, 0.95, 0.42, 0.34, 0.92);
          this.glideArrivalWorld = [toEastM, toGndY + 140, -toNorthM];
        }
      }
    }

    // 4. Launch wind-sector fan and incoming surface wind arrow (`launchFit` + `sites-layer.ts` hazard parity)
    {
      const matchedPoi = this.pointWindSectors
        ? undefined
        : this.launchPois.find(p => Math.hypot(p.eastM - this.pointEastM, p.northM - this.pointNorthM) < 280 && p.wind);
      const sectors = this.pointWindSectors || matchedPoi?.wind || 0;
      const est = this.pointWindSectors ? this.pointWindEstimated : Boolean(matchedPoi?.windEstimated);
      const siteName = this.pointSiteName || matchedPoi?.name || '';
      const [sfcU, sfcV] = this.hasValidWind()
        ? this.sampleWind3D(this.pointEastM, this.pointNorthM, pGroundM + 15, pGroundM)
        : [0, 0];
      const fallbackSpd = Math.hypot(sfcU, sfcV);
      const liveMps = this.pointSurfaceMps ?? (this.hasValidWind() ? fallbackSpd : null);
      const liveFromDeg = this.pointSurfaceFromDeg ?? (
        fallbackSpd > 0.25 ? (((Math.atan2(-sfcU, -sfcV) * 180) / Math.PI) + 360) % 360 : null
      );

      const slopePt = (bearingDeg: number, rM: number, liftAboveM = 9): [number, number, number] => {
        const rad = (bearingDeg * Math.PI) / 180;
        const eM = this.pointEastM + Math.sin(rad) * rM;
        const nM = this.pointNorthM + Math.cos(rad) * rM;
        return [eM, this.mslToWorldY(t.elevAt(eM, nM)) + liftAboveM, -nM];
      };

      if (sectors && sectors !== 0xaaaa) {
        const rIn = 44, rMid = 98;
        for (let oct = 0; oct < 8; oct++) {
          const lv = (sectors >> (2 * oct)) & 3;
          const degStart = oct * 45 - 22.5;
          if (lv === 2 || lv === 1) {
            const rOut = lv === 2 ? 158 : 138;
            const [sr, sg, sb] = lv === 2 ? [0.18, 0.80, 0.44] : [0.98, 0.76, 0.18];
            const fillA = (lv === 2 ? 0.34 : 0.18) * (est ? 0.72 : 1);
            const sub = 5;
            for (let s = 0; s < sub; s++) {
              const d0 = degStart + (s / sub) * 45;
              const d1 = degStart + ((s + 1) / sub) * 45;
              const a0 = slopePt(d0, rIn), a1 = slopePt(d1, rIn);
              const m0 = slopePt(d0, rMid), m1 = slopePt(d1, rMid);
              const b0 = slopePt(d0, rOut), b1 = slopePt(d1, rOut);
              pushTri(a0[0], a0[1], a0[2], m0[0], m0[1], m0[2], m1[0], m1[1], m1[2], sr, sg, sb, fillA);
              pushTri(a0[0], a0[1], a0[2], m1[0], m1[1], m1[2], a1[0], a1[1], a1[2], sr, sg, sb, fillA);
              pushTri(m0[0], m0[1], m0[2], b0[0], b0[1], b0[2], b1[0], b1[1], b1[2], sr, sg, sb, fillA * 0.9);
              pushTri(m0[0], m0[1], m0[2], b1[0], b1[1], b1[2], m1[0], m1[1], m1[2], sr, sg, sb, fillA * 0.9);
              if (lv === 2 || (s & 1) === 0) {
                pushLine(b0[0], b0[1] + 2, b0[2], b1[0], b1[1] + 2, b1[2], sr, sg, sb, 0.95);
              }
              if (lv === 1) {
                // Radial hatch ribs on `possible` sectors for non-color differentiation against solid `good` sectors
                pushLine(a0[0], a0[1] + 2, a0[2], b0[0], b0[1] + 2, b0[2], sr, sg, sb, 0.72);
              }
            }
            const prevLv = (sectors >> (2 * ((oct + 7) % 8))) & 3;
            if (prevLv !== lv) {
              const ri = slopePt(degStart, rIn, 11), ro = slopePt(degStart, rOut, 11);
              pushLine(ri[0], ri[1], ri[2], ro[0], ro[1], ro[2], sr, sg, sb, 0.80);
            }
          } else {
            for (let s = 0; s < 4; s += 2) {
              const c0 = slopePt(degStart + s * 11.25, 92, 10);
              const c1 = slopePt(degStart + (s + 1) * 11.25, 92, 10);
              pushLine(c0[0], c0[1], c0[2], c1[0], c1[1], c1[2], 0.94, 0.24, 0.26, 0.42);
            }
          }
        }
      }

      // Surface wind pointer with `launchFit` (750 m lee, `(no PG)` exclusion, weather hazard/caution cap) and shape redundancy
      if (liveMps !== null && liveFromDeg !== null && Number.isFinite(liveMps) && liveMps >= 0.45) {
        let fit = sectors && sectors !== 0xaaaa
          ? launchFit(
            { ...(siteName ? { name: siteName } : {}), wind: sectors, ...(est ? { windEstimated: true as const } : {}) },
            { mps: liveMps, fromDeg: liveFromDeg },
            this.pointAloftWind,
            this.pointLaunchGustKmh
          )
          : FIT_PLAIN;
        if (this.pointWeatherHazard && (fit === FIT_ON || fit === FIT_CROSS)) {
          fit = FIT_PLAIN;
        } else if (this.pointWeatherCaution && fit === FIT_ON) {
          fit = FIT_CROSS;
        }
        const [ar, ag, ab]: [number, number, number] = fit === FIT_OFF
          ? [0.99, 0.22, 0.20]
          : fit === FIT_ON
            ? [0.22, 0.96, 0.54]
            : fit === FIT_CROSS
              ? [0.99, 0.78, 0.18]
              : plainLaunchWindRgb(liveMps);
        const tailP = slopePt(liveFromDeg, 255, 18);
        const q1P = slopePt(liveFromDeg, 212, 17);
        const q2P = slopePt(liveFromDeg, 182, 17);
        const midP = slopePt(liveFromDeg, 145, 16);
        const tipP = slopePt(liveFromDeg, 56, 14);
        const neckL = slopePt(liveFromDeg - 13, 102, 15);
        const neckR = slopePt(liveFromDeg + 13, 102, 15);
        if (fit === FIT_CROSS) {
          // Dashed shaft for cross/marginal fit
          pushLine(tailP[0], tailP[1], tailP[2], q1P[0], q1P[1], q1P[2], ar, ag, ab, 0.96);
          pushLine(q2P[0], q2P[1], q2P[2], midP[0], midP[1], midP[2], ar, ag, ab, 0.96);
        } else {
          pushLine(tailP[0], tailP[1], tailP[2], midP[0], midP[1], midP[2], ar, ag, ab, 0.96);
        }
        if (fit === FIT_OFF) {
          // Perpendicular cross-bar stop gate across off/lee/strong wind shaft
          const gateL = slopePt(liveFromDeg - 16, 148, 17);
          const gateR = slopePt(liveFromDeg + 16, 148, 17);
          pushLine(gateL[0], gateL[1], gateL[2], gateR[0], gateR[1], gateR[2], 1.0, 0.88, 0.88, 0.98);
        }
        pushLine(midP[0], midP[1], midP[2], tipP[0], tipP[1], tipP[2], 1.0, 1.0, 1.0, 0.98);
        pushTri(tipP[0], tipP[1], tipP[2], neckL[0], neckL[1], neckL[2], neckR[0], neckR[1], neckR[2], ar, ag, ab, 0.95);
      }
    }

    // 5. Pinned Glide-Target LZ Windsock (strictly at user-pinned arrival target with valid spatial 10 m wind)
    this.valleyLzSpec = null;
    if (this.glide?.to && f?.spatialReady && f.spatialWind?.windValid) {
      const [lzE, lzN] = latLonToLocal(t.center, t.metresPerLon, this.glide.to);
      if (Math.hypot(lzE, lzN) < SNOWGLOBE_RADIUS_M * 0.93 && Math.hypot(lzE - this.pointEastM, lzN - this.pointNorthM) > 300) {
        const u01 = Math.max(0, Math.min(1, lzE / (2 * SNOWGLOBE_RADIUS_M) + 0.5));
        const v01 = Math.max(0, Math.min(1, lzN / (2 * SNOWGLOBE_RADIUS_M) + 0.5));
        const uLz = bilerpGrid(f.spatialWind.u10, WIND_GRID_SIDE, u01, v01);
        const vLz = bilerpGrid(f.spatialWind.v10, WIND_GRID_SIDE, u01, v01);
        const lzSpd = Math.hypot(uLz, vLz);
        if (Number.isFinite(lzSpd)) {
          const strong = lzSpd >= STRONG_MPS;
          const lzGnd = t.elevAt(lzE, lzN);
          const lwx = lzE, lwz = -lzN, lwy = this.mslToWorldY(lzGnd) + 6;
          const [wr, wg, wb] = strong ? [0.98, 0.26, 0.26] : windTierRgb(lzSpd);

          pushRingAt(lwx, lwy, lwz, 110, wr, wg, wb, 0.88);
          if (strong) {
            pushRingAt(lwx, lwy + 2, lwz, 178, wr, wg, wb, 0.76, true);
          }
          const mastTopY = lwy + 92;
          pushLine(lwx, lwy, lwz, lwx, mastTopY, lwz, 0.94, 0.96, 1.0, 0.86);
          if (lzSpd >= 0.25) {
            const dx = uLz / lzSpd, dz = -vLz / lzSpd;
            const pxN = -dz, pzN = dx;
            const sockLen = 78 + Math.min(135, lzSpd * 15);
            const droop = Math.max(0, 22 - lzSpd * 3.2);
            for (let seg = 0; seg < 3; seg++) {
              const t0 = seg / 3, t1 = (seg + 1) / 3;
              const sx0 = lwx + dx * sockLen * t0, sz0 = lwz + dz * sockLen * t0, sy0 = mastTopY - droop * t0 * t0;
              const sx1 = lwx + dx * sockLen * t1, sz1 = lwz + dz * sockLen * t1, sy1 = mastTopY - droop * t1 * t1;
              const w0 = 20 * (1 - t0 * 0.58), w1 = 20 * (1 - t1 * 0.58);
              const [sr, sg, sb] = seg === 1 ? [0.98, 0.99, 1.0] : [wr, wg, wb];
              pushTri(sx0 - pxN * w0, sy0, sz0 - pzN * w0, sx0 + pxN * w0, sy0, sz0 + pzN * w0, sx1 - pxN * w1, sy1, sz1 - pzN * w1, sr, sg, sb, 0.92);
              pushTri(sx1 - pxN * w1, sy1, sz1 - pzN * w1, sx0 + pxN * w0, sy0, sz0 + pzN * w0, sx1 + pxN * w1, sy1, sz1 + pzN * w1, sr, sg, sb, 0.92);
            }
          }
          this.valleyLzSpec = {
            wx: lwx,
            wy: mastTopY + 34,
            wz: lwz,
            u: uLz,
            v: vLz,
            speedMps: lzSpd,
            tier: windTierId(lzSpd),
            strong
          };
        }
      }
    }

    // 6. 3D airspace ceilings, terrain-following curtains, and climb/glide breach rings
    this.airspaceLabelSpecs = [];
    if (this.layers.airspace && this.airspaceVolumes.length > 0) {
      const relevantTopM = Math.max(
        t.maxElevM + 1_050,
        (liftMsl ?? t.centerElevM + 1_200) + 650,
        (lclMsl ?? 0) + 420
      );
      const maxR = SNOWGLOBE_RADIUS_M * 0.93;

      // Sample circling thermal drift every ~50 m vertically regardless of whether the Lift visual toggle is shown
      const climbTop = hasLiftBar ? liftMsl! : pGroundM + 150;
      const climbSteps = Math.max(4, Math.ceil((climbTop - pGroundM) / 50));
      const climbDz = (climbTop - pGroundM) / climbSteps;
      const climbTrace: Array<{ eM: number; nM: number; altM: number }> = [];
      let driftE = 0, driftN = 0;
        const climbDryTop = Math.max(climbTop, dryLiftMsl ?? climbTop);
        for (let k = 0; k <= climbSteps; k++) {
          const altM = pGroundM + k * climbDz;
          const ce = this.pointEastM + driftE;
          const cn = this.pointNorthM + driftN;
          climbTrace.push({ eM: ce, nM: cn, altM });
          if (k < climbSteps && hasLiftBar && this.hasValidWind()) {
            const [u, v] = this.sampleWind3D(ce, cn, altM, pGroundM);
            const net = lenschowNetClimbAt(altM, pGroundM, climbTop, climbDryTop, heroWStar, heroCapClimb);
            const wClimb = Math.max(0.45, net);
            // Full circling pilot drift (`dx/dz = u / w_net`) for conservative airspace breach detection
            driftE += u * (climbDz / wClimb);
            driftN += v * (climbDz / wClimb);
          }
        }

      const scoredLabels: Array<{
        distM: number;
        clips: boolean;
        label: string;
        kind: 'ctl' | 'nogo' | 'danger' | 'radio';
        wx: number;
        wy: number;
        wz: number;
      }> = [];

      for (const vol of this.airspaceVolumes) {
        if (!vol.surfaceFloor && vol.floorAglM === null && vol.floorM > relevantTopM) continue;
        let clips = false;

        // Dense 50 m vertical climb-column breach check (only for volumes that limit flight; skips advisory Class G `radio`)
        if (vol.limitsFlight) {
          for (const pt of climbTrace) {
            if (!pointInAirspace(vol, pt.eM, pt.nM)) continue;
            const locG = t.elevAt(pt.eM, pt.nM);
            const flM = airspaceFloorAt(vol, locG);
            const clM = airspaceCeilingAt(vol, locG, flM);
            if (pt.altM >= flM - 20 && pt.altM <= clM + 20) {
              clips = true;
              const breachY = this.mslToWorldY(Math.max(locG + 20, pt.altM));
              pushRingAt(pt.eM, breachY, -pt.nM, 310, 0.99, 0.18, 0.36, 0.96, true);
              pushRingAt(pt.eM, breachY, -pt.nM, 235, 0.99, 0.18, 0.36, 0.78);
              break;
            }
          }
        }

        // Dense `<= 120 m` sub-stepped 3D Glide Flight Path breach check
        if (!clips && vol.limitsFlight && this.glide && this.glide.path.length >= 2) {
          outerGlide: for (let i = 0; i + 1 < this.glide.path.length; i++) {
            const gA = this.glide.path[i]!, gB = this.glide.path[i + 1]!;
            const [eA, nA] = latLonToLocal(t.center, t.metresPerLon, gA);
            const [eB, nB] = latLonToLocal(t.center, t.metresPerLon, gB);
            const subN = Math.max(1, Math.ceil(Math.hypot(eB - eA, nB - nA) / 120));
            for (let s = 0; s <= subN; s++) {
              const frac = s / subN;
              const ge = eA + (eB - eA) * frac;
              const gn = nA + (nB - nA) * frac;
              if (!pointInAirspace(vol, ge, gn)) continue;
              const gAlt = gA.altitude + (gB.altitude - gA.altitude) * frac;
              const locG = t.elevAt(ge, gn);
              const flM = airspaceFloorAt(vol, locG);
              const clM = airspaceCeilingAt(vol, locG, flM);
              if (gAlt >= flM - 20 && gAlt <= clM + 20) {
                clips = true;
                const gy = this.mslToWorldY(gAlt) + 6;
                pushRingAt(ge, gy, -gn, 245, 0.99, 0.18, 0.36, 0.95, true);
                pushRingAt(ge, gy, -gn, 180, 0.99, 0.18, 0.36, 0.75);
                break outerGlide;
              }
            }
          }
        }

        const [ar, ag, ab] = clips || vol.kind === 'nogo'
          ? [0.97, 0.22, 0.42]
          : vol.kind === 'danger'
            ? [0.98, 0.66, 0.18]
            : [0.26, 0.68, 1.0];
        const dashedKind = vol.kind === 'danger' || vol.kind === 'radio';
        const wallA = clips ? 0.19 : vol.kind === 'nogo' ? 0.15 : 0.11;
        const edgeA = clips ? 0.94 : 0.72;

        let nearestDist = Infinity;
        let labelE = 0, labelN = 0;
        let minE = Infinity, maxE = -Infinity, minN = Infinity, maxN = -Infinity;

        for (const part of vol.parts) {
          for (const ring of part) {
            const pts = ring.points;
            for (let i = 0; i + 1 < pts.length; i++) {
              const p0 = pts[i]!, p1 = pts[i + 1]!;
              minE = Math.min(minE, p0[0], p1[0]);
              maxE = Math.max(maxE, p0[0], p1[0]);
              minN = Math.min(minN, p0[1], p1[1]);
              maxN = Math.max(maxN, p0[1], p1[1]);
              // Skip artificial `z7` tile-clipping seam edges so curtains only draw along real airspace boundaries
              if (ring.clipEdge[i]) continue;

              const segLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
              const subs = Math.max(1, Math.min(10, Math.ceil(segLen / 750)));
              for (let s = 0; s < subs; s++) {
                const u0 = s / subs, u1 = (s + 1) / subs;
                const e0 = p0[0] + (p1[0] - p0[0]) * u0, n0 = p0[1] + (p1[1] - p0[1]) * u0;
                const e1 = p0[0] + (p1[0] - p0[0]) * u1, n1 = p0[1] + (p1[1] - p0[1]) * u1;
                if (Math.hypot(e0, n0) > maxR && Math.hypot(e1, n1) > maxR) continue;
                const g0 = t.elevAt(e0, n0), g1 = t.elevAt(e1, n1);
                const fl0 = airspaceFloorAt(vol, g0), fl1 = airspaceFloorAt(vol, g1);
                const cl0 = Math.min(airspaceCeilingAt(vol, g0, fl0), relevantTopM + 650);
                const cl1 = Math.min(airspaceCeilingAt(vol, g1, fl1), relevantTopM + 650);
                const yB0 = this.mslToWorldY(Math.max(g0, fl0)) + 6;
                const yB1 = this.mslToWorldY(Math.max(g1, fl1)) + 6;
                const yT0 = this.mslToWorldY(cl0);
                const yT1 = this.mslToWorldY(cl1);
                if (Math.min(yT0, yT1) <= Math.min(yB0, yB1) + 10) continue;

                pushTri(e0, yB0, -n0, e1, yB1, -n1, e0, yT0, -n0, ar, ag, ab, wallA);
                pushTri(e0, yT0, -n0, e1, yB1, -n1, e1, yT1, -n1, ar, ag, ab, wallA);
                if (!dashedKind || (s & 1) === 0) {
                  pushLine(e0, yB0, -n0, e1, yB1, -n1, ar, ag, ab, edgeA);
                  pushLine(e0, yT0, -n0, e1, yT1, -n1, ar, ag, ab, edgeA * 0.82);
                }
                if (s === 0 && (i % 2) === 0) {
                  pushLine(e0, yB0, -n0, e0, yT0, -n0, ar, ag, ab, edgeA * 0.46);
                }

                const dPt = Math.hypot(e0 - this.pointEastM, n0 - this.pointNorthM);
                if (dPt < nearestDist && Math.hypot(e0, n0) < maxR * 0.92) {
                  nearestDist = dPt;
                  labelE = e0;
                  labelN = n0;
                }
              }
            }
          }
        }

        // Translucent horizontal VFR floor shelf grid for elevated fixed-MSL TMA/CTA ceilings
        if (!vol.surfaceFloor && vol.floorAglM === null && vol.floorM > t.minElevM + 80) {
          const fixedFloorY = this.mslToWorldY(vol.floorM);
          const loE = Math.max(-maxR, minE), hiE = Math.min(maxR, maxE);
          const loN = Math.max(-maxR, minN), hiN = Math.min(maxR, maxN);
          const stepGrid = 1_350;
          const shelfA = clips ? 0.50 : 0.28;
          for (let scanN = Math.ceil(loN / stepGrid) * stepGrid; scanN <= hiN; scanN += stepGrid) {
            const maxX = Math.sqrt(Math.max(0, maxR * maxR - scanN * scanN));
            let prevIn = false, segStart = -maxX;
            for (let x = -maxX; x <= maxX; x += 450) {
              const inside = pointInAirspace(vol, x, scanN) && vol.floorM > t.elevAt(x, scanN);
              if (inside && !prevIn) segStart = x;
              else if (!inside && prevIn && x > segStart + 40) pushLine(segStart, fixedFloorY, -scanN, x, fixedFloorY, -scanN, ar, ag, ab, shelfA);
              prevIn = inside;
            }
            if (prevIn && maxX > segStart + 40) pushLine(segStart, fixedFloorY, -scanN, maxX, fixedFloorY, -scanN, ar, ag, ab, shelfA);
          }
          for (let scanE = Math.ceil(loE / stepGrid) * stepGrid; scanE <= hiE; scanE += stepGrid) {
            const maxY = Math.sqrt(Math.max(0, maxR * maxR - scanE * scanE));
            let prevIn = false, segStart = -maxY;
            for (let y = -maxY; y <= maxY; y += 450) {
              const inside = pointInAirspace(vol, scanE, y) && vol.floorM > t.elevAt(scanE, y);
              if (inside && !prevIn) segStart = y;
              else if (!inside && prevIn && y > segStart + 40) pushLine(scanE, fixedFloorY, -segStart, scanE, fixedFloorY, -y, ar, ag, ab, shelfA);
              prevIn = inside;
            }
            if (prevIn && maxY > segStart + 40) pushLine(scanE, fixedFloorY, -segStart, scanE, fixedFloorY, -maxY, ar, ag, ab, shelfA);
          }
        }

        if (pointInAirspace(vol, this.pointEastM, this.pointNorthM)) {
          nearestDist = 0;
          labelE = this.pointEastM + 620;
          labelN = this.pointNorthM + 320;
        }
        if (nearestDist < Infinity) {
          const labG = t.elevAt(labelE, labelN);
          const flLab = airspaceFloorAt(vol, labG);
          const clLab = Math.min(airspaceCeilingAt(vol, labG, flLab), relevantTopM + 650);
          const anchorY = vol.surfaceFloor
            ? Math.min(this.mslToWorldY(clLab), this.mslToWorldY(labG) + 260)
            : this.mslToWorldY(flLab) + 24;
          scoredLabels.push({
            distM: clips ? -1_000 + nearestDist * 0.01 : nearestDist,
            clips,
            label: vol.label,
            kind: vol.kind,
            wx: labelE,
            wy: anchorY,
            wz: -labelN
          });
        }
      }

      scoredLabels.sort((a, b) => a.distM - b.distM);
      for (let i = 0; i < Math.min(3, scoredLabels.length); i++) {
        const s = scoredLabels[i]!;
        this.airspaceLabelSpecs.push({
          label: s.label,
          kind: s.kind,
          clips: s.clips,
          wx: s.wx,
          wy: s.wy,
          wz: s.wz
        });
      }
    }

    // 7. 3D multi-turnpoint XC route cylinders and course ribbon
    this.turnpointSpecs = [];
    if (this.routeTurnpoints.length >= 2) {
      const localTps = this.routeTurnpoints.map((tp, idx) => {
        const [eM, nM] = latLonToLocal(t.center, t.metresPerLon, tp);
        const inside = Math.hypot(eM, nM) <= SNOWGLOBE_RADIUS_M * 0.94;
        const clampedR = Math.hypot(eM, nM);
        const cScale = clampedR > SNOWGLOBE_RADIUS_M * 0.94 ? (SNOWGLOBE_RADIUS_M * 0.94) / clampedR : 1;
        const ce = eM * cScale, cn = nM * cScale;
        const gndM = t.elevAt(ce, cn);
        const u01 = Math.max(0, Math.min(1, ce / (2 * SNOWGLOBE_RADIUS_M) + 0.5));
        const v01 = Math.max(0, Math.min(1, cn / (2 * SNOWGLOBE_RADIUS_M) + 0.5));
        const mask = f ? bilerpGrid(f.liftMask64, FIELD_TEX_SIDE, u01, v01) : 0;
        const locTol = f && mask >= 0.4 ? Math.max(gndM + 260, bilerpGrid(f.liftMsl64, FIELD_TEX_SIDE, u01, v01)) : gndM + 750;
        return { idx, label: tp.label, eM, nM, inside, gndM, tolM: locTol };
      });

      for (const tp of localTps) {
        if (!tp.inside) continue;
        const active = tp.idx === this.activeRouteIdx;
        const [tr, tg, tb] = active ? [1.0, 0.80, 0.22] : [0.88, 0.46, 0.98];
        const gY = this.mslToWorldY(tp.gndM) + 8;
        const topYCy = this.mslToWorldY(tp.tolM);
        const cylR = 400;
        pushRingAt(tp.eM, gY, -tp.nM, cylR, tr, tg, tb, active ? 0.92 : 0.68);
        pushRingAt(tp.eM, topYCy, -tp.nM, cylR, tr, tg, tb, active ? 0.85 : 0.55, !active);
        for (let r = 0; r < 8; r++) {
          const ang = (r / 8) * Math.PI * 2;
          const rx = tp.eM + Math.cos(ang) * cylR, rz = -tp.nM - Math.sin(ang) * cylR;
          pushLine(rx, gY, rz, rx, topYCy, rz, tr, tg, tb, active ? 0.46 : 0.26);
        }
        this.turnpointSpecs.push({
          idx: tp.idx,
          label: tp.label,
          active,
          wx: tp.eM,
          wy: topYCy + 75,
          wz: -tp.nM
        });
      }

      // Connect consecutive turnpoints with a 3D XC Course Ribbon across the 30 km basin
      for (let i = 0; i + 1 < localTps.length; i++) {
        const a = localTps[i]!, b = localTps[i + 1]!;
        if (!a.inside && !b.inside) continue;
        const legLen = Math.hypot(b.eM - a.eM, b.nM - a.nM);
        if (legLen < 120) continue;
        const steps = Math.max(4, Math.min(36, Math.ceil(legLen / 650)));
        const startAlt = Math.max(a.gndM + 180, a.tolM - 120);
        const endAlt = Math.max(b.gndM + 220, Math.min(b.tolM - 240, startAlt - legLen / 9.5));
        const halfW = 54;
        const dx = (b.eM - a.eM) / legLen, dz = -(b.nM - a.nM) / legLen;
        const nx = -dz * halfW, nz = dx * halfW;

        for (let s = 0; s < steps; s++) {
          const u0 = s / steps, u1 = (s + 1) / steps;
          const e0 = a.eM + (b.eM - a.eM) * u0, n0 = a.nM + (b.nM - a.nM) * u0;
          const e1 = a.eM + (b.eM - a.eM) * u1, n1 = a.nM + (b.nM - a.nM) * u1;
          if (Math.hypot(e0, n0) > SNOWGLOBE_RADIUS_M * 0.94 || Math.hypot(e1, n1) > SNOWGLOBE_RADIUS_M * 0.94) continue;
          const g0 = t.elevAt(e0, n0), g1 = t.elevAt(e1, n1);
          const alt0 = Math.max(g0 + 95, startAlt + (endAlt - startAlt) * u0);
          const alt1 = Math.max(g1 + 95, startAlt + (endAlt - startAlt) * u1);
          const wy0 = this.mslToWorldY(alt0), wy1 = this.mslToWorldY(alt1);
          const wg0 = this.mslToWorldY(g0) + 6, wg1 = this.mslToWorldY(g1) + 6;
          const activeLeg = i === this.activeRouteIdx || i + 1 === this.activeRouteIdx;
          const [lr, lg, lb] = activeLeg ? [0.99, 0.76, 0.22] : [0.84, 0.44, 0.96];

          pushTri(e0 - nx, wy0, -n0 - nz, e0 + nx, wy0, -n0 + nz, e1 - nx, wy1, -n1 - nz, lr, lg, lb, activeLeg ? 0.62 : 0.40);
          pushTri(e1 - nx, wy1, -n1 - nz, e0 + nx, wy0, -n0 + nz, e1 + nx, wy1, -n1 + nz, lr, lg, lb, activeLeg ? 0.62 : 0.40);
          pushLine(e0, wy0 + 3, -n0, e1, wy1 + 3, -n1, 1, 1, 1, activeLeg ? 0.92 : 0.62);
          pushLine(e0, wg0, -n0, e1, wg1, -n1, lr, lg, lb, 0.34);
          if ((s % 3) === 1) {
            const back = 135;
            pushLine(e1 - dx * back - nx * 1.15, wy1 + 5, -n1 - dz * back - nz * 1.15, e1, wy1 + 5, -n1, 1, 1, 1, 0.85);
            pushLine(e1 - dx * back + nx * 1.15, wy1 + 5, -n1 - dz * back + nz * 1.15, e1, wy1 + 5, -n1, 1, 1, 1, 0.85);
          }
        }
      }
    }

    if (this.contextLost) return;
    const { gl } = this;
    const arr = new Float32Array(verts);
    this.lineVertexCount = verts.length / 7;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineVbo);
    gl.bufferData(gl.ARRAY_BUFFER, arr, gl.DYNAMIC_DRAW);

    const triArr = new Float32Array(tris);
    this.barVertexCount = tris.length / 7;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.barVbo);
    gl.bufferData(gl.ARRAY_BUFFER, triArr, gl.DYNAMIC_DRAW);

    const thermArr = new Float32Array(thermalVerts);
    this.thermalVertexCount = thermalVerts.length / 12;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.thermalVbo);
    gl.bufferData(gl.ARRAY_BUFFER, thermArr, gl.DYNAMIC_DRAW);
  }

  start(): void {
    this.started = true;
    this.wake();
  }

  /** Wakes the WebGL render loop from `0 fps` battery-governor idle sleep whenever scene or camera inputs change. */
  wake(): void {
    this.forceNextRender = true;
    this.lastWakeInteractionMs = performance.now();
    if (!this.started || this.rafId || this.destroyed || this.contextLost) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    this.lastNow = this.lastWakeInteractionMs;
    const tick = (now: number) => {
      this.rafId = 0;
      if (this.destroyed || this.contextLost || (typeof document !== 'undefined' && document.hidden)) return;
      const reduced = Boolean(this.layers.reducedMotion);
      const idleAwake = now - this.lastWakeInteractionMs < IDLE_SLEEP_MS;
      const activeTransition = !reduced && (
        this.flyProgress < 1 ||
        this.selectAge < 1.05 ||
        Math.abs(this.targetDistance - this.distance) > 2
      );
      const orbiting = !reduced && this.autoOrbit && idleAwake;
      const ambientWind = Boolean(this.frame && this.layers.wind && !reduced && idleAwake && this.hasValidWind());

      if (!this.forceNextRender && !activeTransition && (orbiting || ambientWind) && this.isMobile && now - this.lastDrawNow < 31) {
        this.rafId = requestAnimationFrame(tick);
        return;
      }

      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastNow) / 1000));
      this.lastNow = now;
      this.lastDrawNow = now;
      this.forceNextRender = false;
      this.render(now, dt);

      if (activeTransition || orbiting || ambientWind || this.forceNextRender) {
        this.rafId = requestAnimationFrame(tick);
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private render(now: number, dt: number): void {
    if (this.contextLost) return;
    const { gl, canvas } = this;
    const reduced = Boolean(this.layers.reducedMotion);
    const timeSec = reduced ? 0 : now * 0.001;
    const dpr = Math.min(window.devicePixelRatio || 1, this.isMobile ? 1.75 : 2);
    const cssW = canvas.clientWidth || 320;
    const cssH = canvas.clientHeight || 240;
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    if (reduced) {
      this.selectAge = 10;
      this.distance = this.targetDistance;
      this.flyProgress = 1;
      this.focusX = this.targetFocusX;
      this.focusY = this.targetFocusY;
      this.focusZ = this.targetFocusZ;
    } else {
      if (this.autoOrbit && now - this.lastWakeInteractionMs < IDLE_SLEEP_MS) {
        this.azimuth += dt * 0.082;
      }
      this.selectAge += dt;
      this.distance += (this.targetDistance - this.distance) * Math.min(1, dt * 10);

      if (this.flyProgress < 1) {
        this.flyProgress = Math.min(1, this.flyProgress + dt / 0.66);
        const u = this.flyProgress;
        const ease = u * u * u * (u * (u * 6 - 15) + 10);
        this.focusX = this.flyStartX + (this.targetFocusX - this.flyStartX) * ease;
        this.focusY = this.flyStartY + (this.targetFocusY - this.flyStartY) * ease;
        this.focusZ = this.flyStartZ + (this.targetFocusZ - this.flyStartZ) * ease;
      }
    }

    const cosEl = Math.cos(this.elevation);
    const camX = this.focusX + Math.sin(this.azimuth) * cosEl * this.distance;
    const camY = this.focusY + Math.sin(this.elevation) * this.distance;
    const camZ = this.focusZ + Math.cos(this.azimuth) * cosEl * this.distance;

    const proj = mat4Perspective(43 * (Math.PI / 180), w / h, 140, 82_000);
    const view = mat4LookAt(camX, camY, camZ, this.focusX, this.focusY, this.focusZ);
    const vp = mat4Multiply(proj, view);
    const invVp = mat4Invert(vp);
    this.lastInvVp = invVp;
    this.lastCamPos = [camX, camY, camZ];
    this.lastCssSize = [cssW, cssH];

    gl.viewport(0, 0, w, h);
    gl.clearColor(0.1, 0.16, 0.28, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    // 1. Physical Alpine Sky
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);
    gl.useProgram(this.skyProg);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.skyProg, 'uInvVP'), false, invVp);
    gl.uniform3f(gl.getUniformLocation(this.skyProg, 'uCamPos'), camX, camY, camZ);
    gl.uniform3f(gl.getUniformLocation(this.skyProg, 'uSunDir'), this.sunDir[0], this.sunDir[1], this.sunDir[2]);
    gl.uniform1f(gl.getUniformLocation(this.skyProg, 'uSunElDeg'), this.sunDir[3]);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const t = this.terrain;
    if (!t || !this.terrainVao) return;

    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);

    // 2. Expansive 30 km 3D Satellite Terrain + Cloud Shadows + Aerial-Perspective Horizon Blend
    const f = this.frame;
    gl.useProgram(this.terrainProg);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.terrainProg, 'uVP'), false, vp);
    gl.uniform1f(gl.getUniformLocation(this.terrainProg, 'uRadius'), SNOWGLOBE_RADIUS_M);
    gl.uniform1f(gl.getUniformLocation(this.terrainProg, 'uMinElevM'), t.minElevM);
    gl.uniform1f(gl.getUniformLocation(this.terrainProg, 'uMaxElevM'), t.maxElevM);
    gl.uniform3f(gl.getUniformLocation(this.terrainProg, 'uSunDir'), this.sunDir[0], this.sunDir[1], this.sunDir[2]);
    gl.uniform1f(gl.getUniformLocation(this.terrainProg, 'uSunElDeg'), this.sunDir[3]);
    gl.uniform3f(gl.getUniformLocation(this.terrainProg, 'uCamPos'), camX, camY, camZ);
    gl.uniform1f(gl.getUniformLocation(this.terrainProg, 'uSatReady'), this.satReady);
    gl.uniform1f(gl.getUniformLocation(this.terrainProg, 'uShowLift'), this.layers.lift && f ? 1 : 0);
    gl.uniform1f(gl.getUniformLocation(this.terrainProg, 'uShowGlide'), this.layers.glide ? 1 : 0);
    gl.uniform1f(gl.getUniformLocation(this.terrainProg, 'uGlideReady'), this.glideReady);
    gl.uniform1f(gl.getUniformLocation(this.terrainProg, 'uShowClouds'), this.layers.clouds ? 1 : 0);
    gl.uniform1f(gl.getUniformLocation(this.terrainProg, 'uHasClouds'), f?.hasClouds ? 1 : 0);
    gl.uniform1f(gl.getUniformLocation(this.terrainProg, 'uCloudMinM'), f?.cloudMinAltM ?? 0);
    gl.uniform1f(gl.getUniformLocation(this.terrainProg, 'uCloudMaxM'), f?.cloudMaxAltM ?? 3000);
    gl.uniform2f(gl.getUniformLocation(this.terrainProg, 'uTargetXZ'), this.pointEastM, -this.pointNorthM);
    gl.uniform2f(gl.getUniformLocation(this.terrainProg, 'uHoverXZ'), this.hoverXZ[0], this.hoverXZ[1]);
    gl.uniform1f(gl.getUniformLocation(this.terrainProg, 'uHoverActive'), this.hoverActive ? 1 : 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.satTex);
    gl.uniform1i(gl.getUniformLocation(this.terrainProg, 'uSatTex'), 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, this.cloudTex);
    gl.uniform1i(gl.getUniformLocation(this.terrainProg, 'uCloudTex'), 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.liftTex);
    gl.uniform1i(gl.getUniformLocation(this.terrainProg, 'uLiftTex'), 2);

    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.glideTex);
    gl.uniform1i(gl.getUniformLocation(this.terrainProg, 'uGlideTex'), 3);

    gl.bindVertexArray(this.terrainVao);
    gl.drawElements(gl.TRIANGLES, this.terrainIndexCount, gl.UNSIGNED_INT, 0);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);

    // 3a. Wind-drifted 3D thermal columns (cull back faces to prevent cylindrical alpha seams)
    if (this.layers.lift && this.thermalVertexCount > 0) {
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
      gl.useProgram(this.thermalProg);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.thermalProg, 'uVP'), false, vp);
      gl.uniform3f(gl.getUniformLocation(this.thermalProg, 'uCamPos'), camX, camY, camZ);
      gl.uniform1f(gl.getUniformLocation(this.thermalProg, 'uTimeSec'), timeSec);
      gl.uniform1f(gl.getUniformLocation(this.thermalProg, 'uRadius'), SNOWGLOBE_RADIUS_M);
      gl.bindVertexArray(this.thermalVao);
      gl.drawArrays(gl.TRIANGLES, 0, this.thermalVertexCount);
      gl.disable(gl.CULL_FACE);
    }

    // 3b. Climb Wind-Profile Sail, WMO Vector Arrows, Drift Plumb & Glide Ribbon
    if (this.barVertexCount > 0 || this.lineVertexCount > 0) {
      gl.useProgram(this.lineProg);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.lineProg, 'uVP'), false, vp);
      if (this.barVertexCount > 0) {
        gl.bindVertexArray(this.barVao);
        gl.drawArrays(gl.TRIANGLES, 0, this.barVertexCount);
      }
      if (this.lineVertexCount > 0) {
        gl.bindVertexArray(this.lineVao);
        gl.drawArrays(gl.LINES, 0, this.lineVertexCount);
      }
    }

    // 4. Two-Tier Atmospheric Wind-Tunnel Streamlines
    if (f && this.layers.wind && this.hasValidWind()) {
      const streamVerts = this.buildStreamlineVertices(reduced ? 0 : dt);
      if (streamVerts > 0) {
        gl.useProgram(this.streamProg);
        gl.uniformMatrix4fv(gl.getUniformLocation(this.streamProg, 'uVP'), false, vp);
        gl.uniform2f(gl.getUniformLocation(this.streamProg, 'uViewportCss'), cssW, cssH);
        gl.uniform3f(gl.getUniformLocation(this.streamProg, 'uCamPos'), camX, camY, camZ);
        gl.uniform1f(gl.getUniformLocation(this.streamProg, 'uRadius'), SNOWGLOBE_RADIUS_M);
        gl.bindVertexArray(this.streamVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.streamVbo);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.streamScratch.subarray(0, streamVerts * FLOATS_PER_STREAM_VERT));
        gl.drawArrays(gl.TRIANGLES, 0, streamVerts);
      }
    }

    // 5. Raymarched 3D volumetric clouds and valley fog
    gl.useProgram(this.cloudProg);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.cloudProg, 'uInvVP'), false, invVp);
    gl.uniform3f(gl.getUniformLocation(this.cloudProg, 'uCamPos'), camX, camY, camZ);
    gl.uniform3f(gl.getUniformLocation(this.cloudProg, 'uSunDir'), this.sunDir[0], this.sunDir[1], this.sunDir[2]);
    gl.uniform1f(gl.getUniformLocation(this.cloudProg, 'uSunElDeg'), this.sunDir[3]);
    gl.uniform1f(gl.getUniformLocation(this.cloudProg, 'uRadius'), SNOWGLOBE_RADIUS_M);
    gl.uniform1f(gl.getUniformLocation(this.cloudProg, 'uRefElevM'), t.centerElevM);
    gl.uniform1f(gl.getUniformLocation(this.cloudProg, 'uExag'), SNOWGLOBE_EXAG);
    gl.uniform1f(gl.getUniformLocation(this.cloudProg, 'uShowClouds'), this.layers.clouds ? 1 : 0);
    gl.uniform1f(gl.getUniformLocation(this.cloudProg, 'uHasClouds'), f?.hasClouds ? 1 : 0);
    const pGndAtLaunch = t.elevAt(this.pointEastM, this.pointNorthM);
    const cloudOnLaunch = this.activePointLclMsl !== null && this.activePointLclMsl <= pGndAtLaunch + 85 ? 1 : 0;
    gl.uniform1f(gl.getUniformLocation(this.cloudProg, 'uCloudMinM'), f?.cloudMinAltM ?? 0);
    gl.uniform1f(gl.getUniformLocation(this.cloudProg, 'uCloudMaxM'), f?.cloudMaxAltM ?? 3000);
    gl.uniform1f(gl.getUniformLocation(this.cloudProg, 'uLclM'), this.activePointLclMsl ?? f?.centerLclMslM ?? -1);
    gl.uniform1f(gl.getUniformLocation(this.cloudProg, 'uCloudOnLaunch'), cloudOnLaunch);
    gl.uniform1i(gl.getUniformLocation(this.cloudProg, 'uSteps'), this.isMobile ? 84 : 136);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_3D, this.cloudTex);
    gl.uniform1i(gl.getUniformLocation(this.cloudProg, 'uCloudTex'), 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.terrainHeightTex);
    gl.uniform1i(gl.getUniformLocation(this.cloudProg, 'uTerrainTex'), 1);

    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.depthMask(true);
    gl.bindVertexArray(null);

    if (this.onAnchors) {
      const liftM = this.activePointLiftMsl;
      const lclM = this.activePointLclMsl;
      const px = this.pointEastM;
      const pz = -this.pointNorthM;
      const rightX = Math.cos(this.azimuth);
      const rightZ = -Math.sin(this.azimuth);
      const tolX = this.heroTolWorld ? this.heroTolWorld[0] : px;
      const tolY = this.heroTolWorld ? this.heroTolWorld[1] : (liftM !== null ? this.mslToWorldY(liftM) : 0);
      const tolZ = this.heroTolWorld ? this.heroTolWorld[2] : pz;
      const topSafeY = Math.max(this.headClearancePx + 14, cssW < 520 ? 116 : 98);
      const botSafeY = cssH - (cssW < 1160 ? 104 : 82);
      const rightSafeX = cssW - 68;
      const hitsTopTools = (x: number, y: number) => y < 178 && x > cssW - 134;
      const inSafeBox = (p: ScreenAnchor | null, minX = 56): ScreenAnchor | null => {
        if (!p || !p.visible) return null;
        if (p.y < topSafeY || p.y > botSafeY || p.x < minX || p.x > rightSafeX || hitsTopTools(p.x, p.y)) {
          return { x: p.x, y: p.y, visible: false };
        }
        return p;
      };
      const liftAnchor = inSafeBox(
        this.layers.lift && liftM !== null
          ? projectToCss(vp, tolX - rightX * 480, tolY, tolZ - rightZ * 480, cssW, cssH)
          : null,
        64
      );
      let lclAnchor = inSafeBox(
        this.layers.clouds && lclM !== null
          ? projectToCss(vp, tolX + rightX * 520, this.mslToWorldY(lclM), tolZ + rightZ * 520, cssW, cssH)
          : null,
        56
      );
      if (liftAnchor?.visible && lclAnchor?.visible && Math.abs(lclAnchor.y - liftAnchor.y) < 28 && Math.abs(lclAnchor.x - liftAnchor.x) < 160) {
        const shiftedY = Math.min(lclAnchor.y, liftAnchor.y - 30);
        lclAnchor = shiftedY >= topSafeY ? { x: lclAnchor.x, y: shiftedY, visible: true } : { x: lclAnchor.x, y: shiftedY, visible: false };
      }

      const windRungs: WindClimbRungAnchor[] = [];
      if (this.layers.wind) {
        for (const spec of this.climbRungSpecs) {
          const p = projectToCss(vp, spec.wx, spec.wy, spec.wz, cssW, cssH);
          if (!p.visible || p.y < topSafeY || p.y > botSafeY || p.x < 64 || p.x > rightSafeX || hitsTopTools(p.x, p.y)) continue;
          const overlapsPin = (liftAnchor?.visible && Math.abs(p.x - liftAnchor.x) < 152 && Math.abs(p.y - liftAnchor.y) < 30)
            || (lclAnchor?.visible && Math.abs(p.x - lclAnchor.x) < 140 && Math.abs(p.y - lclAnchor.y) < 30);
          if (overlapsPin) continue;
          if (windRungs.some(prev => Math.abs(prev.y - p.y) < 28 && Math.abs(prev.x - p.x) < 110)) continue;
          windRungs.push({
            key: spec.key,
            x: p.x,
            y: p.y,
            altitudeM: spec.altitudeM,
            u: spec.u,
            v: spec.v,
            speedMps: spec.speedMps,
            tier: spec.tier
          });
        }
      }

      const rLab = SNOWGLOBE_RADIUS_M * 0.78;
      const compass = ([
        ['N', 0, rLab],
        ['E', rLab, 0],
        ['S', 0, -rLab],
        ['W', -rLab, 0]
      ] as const).map(([label, east, north]) => {
        const p = projectToCss(vp, east, this.mslToWorldY(t.elevAt(east, north)) + 160, -north, cssW, cssH);
        const vis = p.visible && p.y >= topSafeY && p.y <= botSafeY && p.x >= 28 && p.x <= rightSafeX && !hitsTopTools(p.x, p.y);
        return { label, x: p.x, y: p.y, visible: vis };
      });
      const glideArrival = inSafeBox(
        this.glideArrivalWorld
          ? projectToCss(vp, this.glideArrivalWorld[0], this.glideArrivalWorld[1], this.glideArrivalWorld[2], cssW, cssH)
          : null,
        64
      );

      let valleyLz: PinnedLzAnchor | null = null;
      if (this.valleyLzSpec) {
        const p = projectToCss(vp, this.valleyLzSpec.wx, this.valleyLzSpec.wy, this.valleyLzSpec.wz, cssW, cssH);
        let shiftY = glideArrival?.visible && Math.abs(p.x - glideArrival.x) < 140 && Math.abs((p.y - 11) - glideArrival.y) < 32
          ? glideArrival.y - 24
          : p.y;
        const hitRung = windRungs.find(wr => Math.abs(p.x - wr.x) < 145 && Math.abs((shiftY - 11) - wr.y) < 26);
        if (hitRung) shiftY = hitRung.y - 18;
        if (p.visible && shiftY >= topSafeY + 12 && shiftY <= botSafeY && p.x >= 60 && p.x <= rightSafeX && !hitsTopTools(p.x, shiftY)) {
          valleyLz = {
            x: p.x,
            y: shiftY,
            u: this.valleyLzSpec.u,
            v: this.valleyLzSpec.v,
            speedMps: this.valleyLzSpec.speedMps,
            tier: this.valleyLzSpec.tier,
            strong: this.valleyLzSpec.strong
          };
        }
      }

      const airspaces: AirspaceLabelAnchor[] = [];
      if (this.layers.airspace) {
        for (const spec of this.airspaceLabelSpecs) {
          const p = projectToCss(vp, spec.wx, spec.wy, spec.wz, cssW, cssH);
          if (!p.visible || p.y < topSafeY || p.y > botSafeY || p.x < 68 || p.x > rightSafeX || hitsTopTools(p.x, p.y)) continue;
          if (airspaces.some(prev => Math.abs(prev.x - p.x) < 150 && Math.abs(prev.y - p.y) < 28)) continue;
          airspaces.push({ label: spec.label, kind: spec.kind, clips: spec.clips, x: p.x, y: p.y });
        }
      }

      // Enforce >= 48 px vertical or >= 124 px horizontal spacing between 3D turnpoint and POI buttons
      const turnpoints: TurnpointLabelAnchor[] = [];
      for (const spec of this.turnpointSpecs) {
        if (turnpoints.length >= 6) break;
        const p = projectToCss(vp, spec.wx, spec.wy, spec.wz, cssW, cssH);
        if (!p.visible || p.y < topSafeY + 10 || p.y > botSafeY - 8 || p.x < 56 || p.x > rightSafeX || hitsTopTools(p.x, p.y)) continue;
        if (turnpoints.some(prev => Math.abs(prev.x - p.x) < 104 && Math.abs(prev.y - p.y) < 48)) continue;
        turnpoints.push({ idx: spec.idx, label: spec.label, active: spec.active, x: p.x, y: p.y });
      }

      // `.sg-poi` uses `translate(-50%, -100%)`, so its visual/touch center sits at `(p.x, p.y - 11)`
      const pois: LaunchPoiAnchor[] = [];
      for (let i = 0; i < this.launchPois.length && pois.length < 8; i++) {
        const poi = this.launchPois[i]!;
        if (Math.hypot(poi.eastM - this.pointEastM, poi.northM - this.pointNorthM) < 260) continue;
        const p = projectToCss(vp, poi.eastM, this.mslToWorldY(poi.elevM) + 64, -poi.northM, cssW, cssH);
        const cy = p.y - 11;
        if (!p.visible || cy < topSafeY + 14 || cy > botSafeY - 10 || p.x < 64 || p.x > rightSafeX || hitsTopTools(p.x, cy)) continue;
        const hitsHud = (liftAnchor?.visible && Math.abs(p.x - liftAnchor.x) < 145 && Math.abs(cy - liftAnchor.y) < 34)
          || (lclAnchor?.visible && Math.abs(p.x - lclAnchor.x) < 135 && Math.abs(cy - lclAnchor.y) < 34)
          || (glideArrival?.visible && Math.abs(p.x - glideArrival.x) < 135 && Math.abs(cy - glideArrival.y) < 34)
          || (valleyLz && Math.abs(p.x - valleyLz.x) < 140 && Math.abs(cy - (valleyLz.y - 11)) < 34)
          || airspaces.some(a => Math.abs(p.x - a.x) < 145 && Math.abs(cy - a.y) < 34)
          || turnpoints.some(tp => Math.abs(p.x - tp.x) < 124 && Math.abs(cy - tp.y) < 48)
          || windRungs.some(wr => Math.abs(p.x - wr.x) < 135 && Math.abs(cy - wr.y) < 34)
          || pois.some(prev => Math.abs(p.x - prev.x) < 128 && Math.abs(cy - (prev.y - 11)) < 48);
        if (hitsHud) continue;
        pois.push({ idx: i, x: p.x, y: p.y });
      }

      this.onAnchors({ lift: liftAnchor, lcl: lclAnchor, glideArrival, valleyLz, airspaces, turnpoints, windRungs, pois, compass });
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.resizeObs?.disconnect();
    this.resizeObs = null;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisChange);
    }
    if (this.rafId) cancelAnimationFrame(this.rafId);
    if (this.contextLost) return;
    const { gl } = this;
    for (const p of [this.skyProg, this.terrainProg, this.lineProg, this.thermalProg, this.streamProg, this.cloudProg]) {
      gl.deleteProgram(p);
    }
    for (const tex of [this.satTex, this.terrainHeightTex, this.liftTex, this.glideTex, this.cloudTex]) {
      gl.deleteTexture(tex);
    }
    for (const buf of [this.terrainVbo, this.terrainIbo, this.lineVbo, this.barVbo, this.thermalVbo, this.streamVbo]) {
      if (buf) gl.deleteBuffer(buf);
    }
    for (const vao of [this.emptyVao, this.terrainVao, this.lineVao, this.barVao, this.thermalVao, this.streamVao]) {
      if (vao) gl.deleteVertexArray(vao);
    }
    try {
      gl.getExtension?.('WEBGL_lose_context')?.loseContext();
    } catch {
      /* optional extension in test mocks */
    }
    this.canvas.width = 1;
    this.canvas.height = 1;
  }
}
