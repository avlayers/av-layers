import type { SnowglobeGlideState } from '../../app/snowglobe-state';
import { CLOUD_VOL_XZ, CLOUD_VOL_Y, type SnowglobeFrameData } from './snowglobe-data';
import {
  atmosphericFlowRgb, buildSnowglobeSceneGeometry, GLIDE_TEX_SIDE, hasValidWind, sampleWind3D,
  solveBasinGlide, solveGlideTarget as solveGlideTargetScene,
  type AirspaceLabelSpec, type BasinGlideSolution, type ClimbRungSpec, type SnowglobeLayersState,
  type SnowglobePointFocus, type SnowglobeRouteTurnpoint, type TurnpointSpec, type ValleyLzSpec, type WindSpeedTier
} from './snowglobe-scene';
import { CLOUD_FS, LINE_FS, LINE_VS, SKY_FS, SKY_VS, STREAM_FS, STREAM_VS, TERRAIN_FS, TERRAIN_VS, THERMAL_FS, THERMAL_VS } from './snowglobe-shaders';
import {
  FIELD_TEX_SIDE, latLonToLocal, SNOWGLOBE_EXAG, SNOWGLOBE_RADIUS_M, TERRAIN_GRID,
  type SnowglobeAirspaceVolume, type SnowglobeLaunchPoi, type SnowglobeTerrain
} from './snowglobe-tiles';

export type { SnowglobeRouteTurnpoint };

const IDLE_SLEEP_MS = 12_000;
const STREAM_COUNT_DESKTOP = 220;
const STREAM_COUNT_MOBILE = 130;
const STREAM_SEGS = 16;
const FLOATS_PER_STREAM_VERT = 12;
const STREAM_QUAD_END = [0, 0, 1, 1, 0, 1] as const;
const STREAM_QUAD_SIDE = [-1, 1, -1, -1, 1, 1] as const;

const SKY_UNIFORMS = ['uInvVP', 'uCamPos', 'uSunDir', 'uSunElDeg'] as const;
const TERRAIN_UNIFORMS = [
  'uVP', 'uRadius', 'uMinElevM', 'uMaxElevM', 'uSunDir', 'uSunElDeg', 'uCamPos', 'uSatReady',
  'uShowLift', 'uShowGlide', 'uGlideReady', 'uShowClouds', 'uHasClouds', 'uCloudMinM', 'uCloudMaxM',
  'uTargetXZ', 'uHoverXZ', 'uHoverActive', 'uSatTex', 'uCloudTex', 'uLiftTex', 'uGlideTex'
] as const;
const LINE_UNIFORMS = ['uVP'] as const;
const THERMAL_UNIFORMS = ['uVP', 'uCamPos', 'uTimeSec', 'uRadius'] as const;
const STREAM_UNIFORMS = ['uVP', 'uViewportCss', 'uCamPos', 'uRadius'] as const;
const CLOUD_UNIFORMS = [
  'uInvVP', 'uCamPos', 'uSunDir', 'uSunElDeg', 'uRadius', 'uRefElevM', 'uExag',
  'uShowClouds', 'uHasClouds', 'uCloudMinM', 'uCloudMaxM', 'uLclM', 'uCloudOnLaunch',
  'uSteps', 'uCloudTex', 'uTerrainTex', 'uLiftTex'
] as const;

type UniformMap<K extends readonly string[]> = Record<K[number], WebGLUniformLocation | null>;

function mapUniforms<const K extends readonly string[]>(gl: WebGL2RenderingContext, prog: WebGLProgram, names: K): UniformMap<K> {
  const out = {} as UniformMap<K>;
  for (const name of names) out[name as K[number]] = gl.getUniformLocation(prog, name);
  return out;
}

interface ScreenAnchor { readonly x: number; readonly y: number; readonly visible: boolean }
interface WindClimbRungAnchor {
  readonly key: string; readonly x: number; readonly y: number; readonly altitudeM: number;
  readonly u: number; readonly v: number; readonly speedMps: number; readonly tier: WindSpeedTier;
}
interface LaunchPoiAnchor { readonly idx: number; readonly x: number; readonly y: number }
interface PinnedLzAnchor {
  readonly x: number; readonly y: number; readonly u: number; readonly v: number;
  readonly speedMps: number; readonly tier: WindSpeedTier; readonly strong: boolean;
}
interface AirspaceLabelAnchor {
  readonly label: string; readonly kind: 'ctl' | 'nogo' | 'danger' | 'radio'; readonly clips: boolean; readonly x: number; readonly y: number;
}
interface TurnpointLabelAnchor { readonly idx: number; readonly label: string; readonly active: boolean; readonly x: number; readonly y: number }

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

type Mat4 = Float32Array;

function mat4Perspective(fovRad: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovRad * 0.5), nf = 1 / (near - far), out = new Float32Array(16);
  out[0] = f / aspect; out[5] = f; out[10] = (far + near) * nf; out[11] = -1; out[14] = 2 * far * near * nf;
  return out;
}

function mat4LookAt(ex: number, ey: number, ez: number, tx: number, ty: number, tz: number): Mat4 {
  let zx = ex - tx, zy = ey - ty, zz = ez - tz;
  let len = Math.hypot(zx, zy, zz) || 1;
  zx /= len; zy /= len; zz /= len;
  let xx = zz, xz = -zx;
  len = Math.hypot(xx, xz) || 1;
  xx /= len; xz /= len;
  const yx = zy * xz, yy = zz * xx - zx * xz, yz = -zy * xx, out = new Float32Array(16);
  out[0] = xx; out[1] = yx; out[2] = zx;
  out[5] = yy; out[6] = zy;
  out[8] = xz; out[9] = yz; out[10] = zz;
  out[12] = -(xx * ex + xz * ez); out[13] = -(yx * ex + yy * ey + yz * ez); out[14] = -(zx * ex + zy * ey + zz * ez); out[15] = 1;
  return out;
}

function mat4Multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4]!, b1 = b[c * 4 + 1]!, b2 = b[c * 4 + 2]!, b3 = b[c * 4 + 3]!;
    for (let r = 0; r < 4; r++) out[c * 4 + r] = a[r]! * b0 + a[r + 4]! * b1 + a[r + 8]! * b2 + a[r + 12]! * b3;
  }
  return out;
}

function mat4Invert(m: Mat4): Mat4 {
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m as unknown as number[];
  const b00 = a00! * a11! - a01! * a10!, b01 = a00! * a12! - a02! * a10!, b02 = a00! * a13! - a03! * a10!;
  const b03 = a01! * a12! - a02! * a11!, b04 = a01! * a13! - a03! * a11!, b05 = a02! * a13! - a03! * a12!;
  const b06 = a20! * a31! - a21! * a30!, b07 = a20! * a32! - a22! * a30!, b08 = a20! * a33! - a23! * a30!;
  const b09 = a21! * a32! - a22! * a31!, b10 = a21! * a33! - a23! * a31!, b11 = a22! * a33! - a23! * a32!;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return new Float32Array(16);
  const d = 1 / det;
  return new Float32Array([
    (a11! * b11 - a12! * b10 + a13! * b09) * d, (a02! * b10 - a01! * b11 - a03! * b09) * d, (a31! * b05 - a32! * b04 + a33! * b03) * d, (a22! * b04 - a21! * b05 - a23! * b03) * d,
    (a12! * b08 - a10! * b11 - a13! * b07) * d, (a00! * b11 - a02! * b08 + a03! * b07) * d, (a32! * b02 - a30! * b05 - a33! * b01) * d, (a20! * b05 - a22! * b02 + a23! * b01) * d,
    (a10! * b10 - a11! * b08 + a13! * b06) * d, (a01! * b08 - a00! * b10 - a03! * b06) * d, (a30! * b04 - a31! * b02 + a33! * b00) * d, (a21! * b02 - a20! * b04 - a23! * b00) * d,
    (a11! * b07 - a10! * b09 - a12! * b06) * d, (a00! * b09 - a01! * b07 + a02! * b06) * d, (a31! * b01 - a30! * b03 - a32! * b00) * d, (a20! * b03 - a21! * b01 + a22! * b00) * d
  ]);
}

function projectToCss(vp: Mat4, wx: number, wy: number, wz: number, cssW: number, cssH: number): ScreenAnchor {
  const cx = vp[0]! * wx + vp[4]! * wy + vp[8]! * wz + vp[12]!;
  const cy = vp[1]! * wx + vp[5]! * wy + vp[9]! * wz + vp[13]!;
  const cw = vp[3]! * wx + vp[7]! * wy + vp[11]! * wz + vp[15]!;
  if (cw <= 0.01) return { x: 0, y: 0, visible: false };
  const ndcX = cx / cw, ndcY = cy / cw;
  return { x: (ndcX * 0.5 + 0.5) * cssW, y: (-ndcY * 0.5 + 0.5) * cssH, visible: ndcX >= -0.96 && ndcX <= 0.96 && ndcY >= -0.92 && ndcY <= 0.92 };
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
  const vs = compile(gl.VERTEX_SHADER, vsSrc), fs = compile(gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
  gl.deleteShader(vs); gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog) ?? 'Program link failed';
    gl.deleteProgram(prog);
    throw new Error(info);
  }
  return prog;
}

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

  private skyU!: UniformMap<typeof SKY_UNIFORMS>;
  private terrainU!: UniformMap<typeof TERRAIN_UNIFORMS>;
  private lineU!: UniformMap<typeof LINE_UNIFORMS>;
  private thermalU!: UniformMap<typeof THERMAL_UNIFORMS>;
  private streamU!: UniformMap<typeof STREAM_UNIFORMS>;
  private cloudU!: UniformMap<typeof CLOUD_UNIFORMS>;

  private emptyVao!: WebGLVertexArrayObject;
  private terrainVao: WebGLVertexArrayObject | null = null;
  private terrainVbo: WebGLBuffer | null = null;
  private terrainIbo: WebGLBuffer | null = null;
  private terrainIndexCount = 0;

  private lineVao!: WebGLVertexArrayObject; private lineVbo!: WebGLBuffer; private lineVertexCount = 0;
  private barVao!: WebGLVertexArrayObject; private barVbo!: WebGLBuffer; private barVertexCount = 0;
  private thermalVao!: WebGLVertexArrayObject; private thermalVbo!: WebGLBuffer; private thermalVertexCount = 0;
  private streamVao!: WebGLVertexArrayObject; private streamVbo!: WebGLBuffer;

  private streamScratch: Float32Array;
  private seedEast: Float32Array;
  private seedNorth: Float32Array;
  private seedMsl: Float32Array;
  private seedTier: Uint8Array;
  private trailPhase: Float32Array;
  private trailAge: Float32Array;
  private trailMaxAge: Float32Array;
  private readonly windScratch: [number, number, number] = [0, 0, 0];
  private readonly flowScratch: [number, number, number, number] = [0, 0, 0, 0];

  private satTex!: WebGLTexture;
  private satSource: HTMLCanvasElement | null = null;
  private satReady = 0;
  private ridgeSide = 0;
  private ridgeRgba: Uint8Array | null = null;
  private launchPois: readonly SnowglobeLaunchPoi[] = [];
  private airspaceVolumes: readonly SnowglobeAirspaceVolume[] = [];
  private routeTurnpoints: readonly SnowglobeRouteTurnpoint[] = [];
  private activeRouteIdx = 0;
  private climbRungSpecs: readonly ClimbRungSpec[] = [];
  private valleyLzSpec: ValleyLzSpec | null = null;
  private airspaceLabelSpecs: readonly AirspaceLabelSpec[] = [];
  private turnpointSpecs: readonly TurnpointSpec[] = [];
  private terrainHeightTex!: WebGLTexture;
  private liftTex!: WebGLTexture;
  private glideTex!: WebGLTexture;
  private cloudTex!: WebGLTexture;

  private glideSolution: BasinGlideSolution | null = null;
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
  private focus: SnowglobePointFocus = { eastM: 0, northM: 0 };

  private azimuth = 0.62;
  private elevation = 0.21;
  private distance = 7_800;
  private targetDistance = 7_800;
  private userPitched = false;
  private selectAge = 10;
  private hoverXZ: [number, number] = [0, 0];
  private hoverActive = false;
  private heroTolWorld: [number, number, number] | null = null;
  private headClearancePx = 98;
  private creditLeftPx = Infinity;
  private creditTopPx = Infinity;
  private lastWakeInteractionMs = 0;
  private activePointLiftMsl: number | null = null;
  private activePointLclMsl: number | null = null;
  private focusX = 0; private focusY = 420; private focusZ = 0;
  private flyStartX = 0; private flyStartY = 420; private flyStartZ = 0;
  private targetFocusX = 0; private targetFocusY = 420; private targetFocusZ = 0;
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
  private onAnchors?: (anchors: SnowglobeAnchors) => void;
  private destroyed = false;
  private sceneDirty = false;
  private anchorsVersion = 0;
  private lastAnchorVersion = -1;
  private readonly lastAnchorVp = new Float32Array(16);
  private lastAnchorCssW = 0;
  private lastAnchorCssH = 0;
  private lastAnchorAzimuth = NaN;
  private lastAnchorHeadClearance = NaN;
  private lastAnchorCreditLeft = NaN;
  private lastAnchorCreditTop = NaN;
  private lastAnchorFocusE = NaN;
  private lastAnchorFocusN = NaN;
  private lastAnchorTerrain: SnowglobeTerrain | null = null;
  private lastAnchorLayersMask = -1;

  private readonly onVisChange = () => {
    if (typeof document !== 'undefined' && document.hidden) {
      if (this.rafId) { cancelAnimationFrame(this.rafId); this.rafId = 0; }
    } else this.wake();
  };
  private readonly onContextLost = (e: Event) => {
    e.preventDefault();
    this.contextLost = true;
    if (this.rafId) { cancelAnimationFrame(this.rafId); this.rafId = 0; }
  };
  private readonly onContextRestored = () => {
    if (this.destroyed) return;
    this.contextLost = false;
    this.terrainVao = this.terrainVbo = this.terrainIbo = null;
    this.glideSolveKey = '';
    this.anchorsVersion++;
    this.sceneDirty = true;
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

  constructor(private readonly canvas: HTMLCanvasElement, isMobile: boolean, onAnchors?: (anchors: SnowglobeAnchors) => void) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 unavailable');
    this.gl = gl;
    this.isMobile = isMobile;
    this.streamCount = isMobile ? STREAM_COUNT_MOBILE : STREAM_COUNT_DESKTOP;
    this.onAnchors = onAnchors;
    if (isMobile) this.distance = this.targetDistance = 9_200;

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
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.onVisChange);
  }

  private makeVao(attribs: ReadonlyArray<readonly [size: number, offset: number]>, stride: number, dynamicBytes = 0): [WebGLVertexArrayObject, WebGLBuffer] {
    const { gl } = this;
    const vao = gl.createVertexArray()!, vbo = gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    if (dynamicBytes > 0) gl.bufferData(gl.ARRAY_BUFFER, dynamicBytes, gl.DYNAMIC_DRAW);
    attribs.forEach(([size, offset], idx) => {
      gl.enableVertexAttribArray(idx);
      gl.vertexAttribPointer(idx, size, gl.FLOAT, false, stride, offset);
    });
    return [vao, vbo];
  }

  private initGlResources(): void {
    const { gl } = this;
    this.skyProg = compileProgram(gl, SKY_VS, SKY_FS);
    this.terrainProg = compileProgram(gl, TERRAIN_VS, TERRAIN_FS);
    this.lineProg = compileProgram(gl, LINE_VS, LINE_FS);
    this.thermalProg = compileProgram(gl, THERMAL_VS, THERMAL_FS);
    this.streamProg = compileProgram(gl, STREAM_VS, STREAM_FS);
    this.cloudProg = compileProgram(gl, SKY_VS, CLOUD_FS);

    this.skyU = mapUniforms(gl, this.skyProg, SKY_UNIFORMS);
    this.terrainU = mapUniforms(gl, this.terrainProg, TERRAIN_UNIFORMS);
    this.lineU = mapUniforms(gl, this.lineProg, LINE_UNIFORMS);
    this.thermalU = mapUniforms(gl, this.thermalProg, THERMAL_UNIFORMS);
    this.streamU = mapUniforms(gl, this.streamProg, STREAM_UNIFORMS);
    this.cloudU = mapUniforms(gl, this.cloudProg, CLOUD_UNIFORMS);

    this.emptyVao = gl.createVertexArray()!;
    [this.lineVao, this.lineVbo] = this.makeVao([[3, 0], [4, 12]], 28);
    [this.barVao, this.barVbo] = this.makeVao([[3, 0], [4, 12]], 28);
    [this.thermalVao, this.thermalVbo] = this.makeVao([[3, 0], [3, 12], [3, 24], [3, 36]], 48);
    [this.streamVao, this.streamVbo] = this.makeVao([[3, 0], [3, 12], [3, 24], [3, 36]], FLOATS_PER_STREAM_VERT * 4, this.streamScratch.byteLength);
    gl.bindVertexArray(null);

    this.satTex = this.createTex2D();
    this.terrainHeightTex = this.createTex2D();
    this.liftTex = this.createTex2D();
    this.glideTex = this.createTex2D();
    this.cloudTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_3D, this.cloudTex);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, p, gl.LINEAR);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, p, gl.CLAMP_TO_EDGE);
  }

  private createTex2D(): WebGLTexture {
    const { gl } = this, tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  private mslToWorldY(mslM: number): number { return (mslM - (this.terrain?.centerElevM ?? 0)) * SNOWGLOBE_EXAG; }

  private sampleDeflectedFlow(eastM: number, northM: number, mslM: number): void {
    const t = this.terrain!, groundM = t.elevAt(eastM, northM);
    const wind = sampleWind3D(this.frame, eastM, northM, mslM, groundM, this.windScratch);
    const uRaw = wind[0], vRaw = wind[1], wRaw = wind[2], aglM = Math.max(0, mslM - groundM);
    const out = this.flowScratch;
    if (aglM > 520) { out[0] = uRaw; out[1] = vRaw; out[2] = wRaw; out[3] = groundM; return; }

    const eps = 180;
    const gx = (t.elevAt(eastM + eps, northM) - t.elevAt(eastM - eps, northM)) / (2 * eps);
    const gy = (t.elevAt(eastM, northM + eps) - t.elevAt(eastM, northM - eps)) / (2 * eps);
    const slopeMag = Math.hypot(gx, gy), influence = Math.max(0, 1 - aglM / 520);
    let u = uRaw, v = vRaw;
    if (slopeMag > 0.06) {
      const nx = gx / slopeMag, ny = gy / slopeMag, intoSlope = u * nx + v * ny;
      if (intoSlope > 0) {
        const deflect = Math.min(0.55, slopeMag * 0.85) * influence;
        u -= nx * intoSlope * deflect; v -= ny * intoSlope * deflect;
      }
    }
    out[0] = u; out[1] = v; out[2] = wRaw + (u * gx + v * gy) * (0.72 * influence); out[3] = groundM;
  }

  private respawnStreamline(i: number, randomAge: boolean): void {
    const t = this.terrain;
    if (!t) return;
    const golden = i * 2.39996323 + (Math.random() - 0.5) * 0.55;
    const rad = Math.min(0.96, Math.max(0.05, Math.sqrt((i + Math.random()) / this.streamCount))) * (SNOWGLOBE_RADIUS_M - 850);
    const eastM = Math.cos(golden) * rad, northM = Math.sin(golden) * rad, groundM = t.elevAt(eastM, northM);
    const tolCapM = Math.max(t.centerElevM + 950, this.frame?.centerLiftMslM ?? t.centerElevM + 1350);
    const highTier = (i % 9) >= 5 ? 1 : 0;
    this.seedEast[i] = eastM;
    this.seedNorth[i] = northM;
    this.seedMsl[i] = highTier === 0 ? groundM + 65 + Math.random() * 245 : Math.max(groundM + 420, tolCapM - 420 + Math.random() * 760);
    this.seedTier[i] = highTier;
    this.trailPhase[i] = Math.random();
    this.trailMaxAge[i] = 14 + Math.random() * 9;
    this.trailAge[i] = randomAge ? Math.random() * this.trailMaxAge[i]! : 0;
  }

  private resetAndPrewarmWind(): void {
    if (!this.terrain) return;
    for (let i = 0; i < this.streamCount; i++) this.respawnStreamline(i, true);
  }

  private buildStreamlineVertices(dt: number): number {
    const t = this.terrain;
    if (!t || !this.frame || !this.frame.spatialReady || !hasValidWind(this.frame)) return 0;
    const maxR2 = (SNOWGLOBE_RADIUS_M - 350) ** 2, buf = this.streamScratch;
    let ptr = 0;

    for (let i = 0; i < this.streamCount; i++) {
      this.trailAge[i]! += dt;
      let anchorE = this.seedEast[i]!, anchorN = this.seedNorth[i]!, anchorZ = this.seedMsl[i]!;
      const highTier = this.seedTier[i] === 1;
      if (this.trailAge[i]! >= this.trailMaxAge[i]! || anchorE * anchorE + anchorN * anchorN > maxR2) {
        this.respawnStreamline(i, false);
        anchorE = this.seedEast[i]!; anchorN = this.seedNorth[i]!; anchorZ = this.seedMsl[i]!;
      }

      this.sampleDeflectedFlow(anchorE, anchorN, anchorZ);
      const u0 = this.flowScratch[0], v0 = this.flowScratch[1], w0 = this.flowScratch[2], g0 = this.flowScratch[3];
      const spd = Math.hypot(u0, v0);
      if (spd < 0.25) continue;

      const driftScale = ((8 + spd * 11) * dt) / spd, minClearance = highTier ? 240 : 52;
      anchorE += u0 * driftScale; anchorN += v0 * driftScale;
      anchorZ = Math.max(g0 + minClearance, anchorZ + w0 * driftScale * 0.5);
      this.seedEast[i] = anchorE; this.seedNorth[i] = anchorN; this.seedMsl[i] = anchorZ;
      this.trailPhase[i] = (this.trailPhase[i]! + dt * (0.16 + spd * 0.048)) % 1;

      const lifeEnv = Math.sin(Math.max(0, Math.min(1, this.trailAge[i]! / this.trailMaxAge[i]!)) * Math.PI) ** 0.65;
      if (lifeEnv <= 0.03) continue;

      const rgb = atmosphericFlowRgb(spd, highTier), cr = rgb[0], cg = rgb[1], cb = rgb[2];
      const baseAlpha = (highTier ? 0.30 : 0.36) * lifeEnv, segLenM = Math.min(350, (highTier ? 195 : 155) + spd * 12), phase = this.trailPhase[i]!;
      let curE = anchorE, curN = anchorN, curZ = anchorZ;

      for (let s = 0; s < STREAM_SEGS; s++) {
        let us: number, vs: number, ws: number;
        if (s === 0) { us = u0; vs = v0; ws = w0; }
        else { this.sampleDeflectedFlow(curE, curN, curZ); us = this.flowScratch[0]; vs = this.flowScratch[1]; ws = this.flowScratch[2]; }
        const sMag = Math.hypot(us, vs, ws);
        if (sMag < 0.2) break;
        const step = segLenM / sMag, nextE = curE + us * step, nextN = curN + vs * step;
        if (nextE * nextE + nextN * nextN > maxR2) break;
        const nextZ = Math.max(t.elevAt(nextE, nextN) + minClearance, curZ + ws * step);
        const wx0 = curE, wy0 = this.mslToWorldY(curZ), wz0 = -curN, wx1 = nextE, wy1 = this.mslToWorldY(nextZ), wz1 = -nextN;

        const u0Seg = s / STREAM_SEGS, u1Seg = (s + 1) / STREAM_SEGS;
        const a0 = baseAlpha * Math.sin(u0Seg * Math.PI) * (0.44 + 0.56 * (0.5 + 0.5 * Math.cos((u0Seg - phase) * Math.PI * 2)));
        const a1 = baseAlpha * Math.sin(u1Seg * Math.PI) * (0.44 + 0.56 * (0.5 + 0.5 * Math.cos((u1Seg - phase) * Math.PI * 2)));

        for (let k = 0; k < 6; k++) {
          const end = STREAM_QUAD_END[k]!;
          buf[ptr] = wx0; buf[ptr + 1] = wy0; buf[ptr + 2] = wz0;
          buf[ptr + 3] = wx1; buf[ptr + 4] = wy1; buf[ptr + 5] = wz1;
          buf[ptr + 6] = cr; buf[ptr + 7] = cg; buf[ptr + 8] = cb;
          buf[ptr + 9] = end; buf[ptr + 10] = STREAM_QUAD_SIDE[k]!; buf[ptr + 11] = end ? a1 : a0;
          ptr += FLOATS_PER_STREAM_VERT;
        }
        curE = nextE; curN = nextN; curZ = nextZ;
      }
    }
    return ptr / FLOATS_PER_STREAM_VERT;
  }

  private releaseSatSource(): void {
    if (this.satSource) {
      this.satSource.width = 0;
      this.satSource.height = 0;
      this.satSource = null;
    }
  }

  clearSatellite(): void {
    if (this.destroyed) return;
    this.satReady = 0;
    this.releaseSatSource();
    this.wake();
  }

  clearTerrain(): void {
    if (this.destroyed) return;
    this.terrain = null; this.terrainIndexCount = 0;
    this.satReady = 0; this.releaseSatSource(); this.ridgeRgba = null;
    this.launchPois = []; this.airspaceVolumes = [];
    this.glideSolution = null; this.glideReady = 0; this.glideMissingWind = false; this.glideSolveKey = '';
    this.lineVertexCount = this.barVertexCount = this.thermalVertexCount = 0;
    this.sceneDirty = false;
    this.anchorsVersion++;
    this.wake();
  }

  setTerrain(terrain: SnowglobeTerrain): void {
    if (this.destroyed) return;
    const prev = this.terrain;
    this.terrain = terrain;
    this.anchorsVersion++;
    if (prev && (prev.center.lat !== terrain.center.lat || prev.center.lon !== terrain.center.lon)) {
      const [shiftE, shiftN] = latLonToLocal(terrain.center, terrain.metresPerLon, prev.center);
      const shiftY = (prev.centerElevM - terrain.centerElevM) * SNOWGLOBE_EXAG;
      this.focusX += shiftE; this.focusY += shiftY; this.focusZ -= shiftN;
      this.flyStartX += shiftE; this.flyStartY += shiftY; this.flyStartZ -= shiftN;
      this.focus = { ...this.focus, eastM: this.focus.eastM + shiftE, northM: this.focus.northM + shiftN };
      this.satReady = 0; this.releaseSatSource(); this.ridgeRgba = null;
      this.launchPois = []; this.airspaceVolumes = [];
    }
    this.syncCameraGoal(!this.hasInitialFocus);
    this.hasInitialFocus = true;
    this.sceneDirty = true;
    if (this.contextLost) return;
    const { gl } = this, N = TERRAIN_GRID, stepM = (2 * SNOWGLOBE_RADIUS_M) / (N - 1);
    const verts = new Float32Array(N * N * 8);

    for (let r = 0; r < N; r++) {
      const northM = ((r / (N - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M;
      for (let c = 0; c < N; c++) {
        const eastM = ((c / (N - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M, h = terrain.heights[r * N + c]!;
        let nx = (terrain.heights[r * N + Math.max(0, c - 1)]! - terrain.heights[r * N + Math.min(N - 1, c + 1)]!) * SNOWGLOBE_EXAG;
        let ny = 2 * stepM;
        let nz = (terrain.heights[Math.min(N - 1, r + 1) * N + c]! - terrain.heights[Math.max(0, r - 1) * N + c]!) * SNOWGLOBE_EXAG;
        const len = Math.hypot(nx, ny, nz) || 1;
        nx /= len; ny /= len; nz /= len;
        const curvature = h - 0.25 * (
          terrain.heights[r * N + Math.max(0, c - 2)]! + terrain.heights[r * N + Math.min(N - 1, c + 2)]! +
          terrain.heights[Math.max(0, r - 2) * N + c]! + terrain.heights[Math.min(N - 1, r + 2) * N + c]!
        );
        const base = (r * N + c) * 8;
        verts[base] = eastM; verts[base + 1] = (h - terrain.centerElevM) * SNOWGLOBE_EXAG; verts[base + 2] = -northM;
        verts[base + 3] = nx; verts[base + 4] = ny; verts[base + 5] = nz;
        verts[base + 6] = h; verts[base + 7] = Math.max(0.58, Math.min(1.14, 0.88 + curvature / 95));
      }
    }

    const indices = new Uint32Array((N - 1) * (N - 1) * 6);
    let p = 0;
    for (let r = 0; r < N - 1; r++) for (let c = 0; c < N - 1; c++) {
      const i0 = r * N + c, i1 = i0 + 1, i2 = i0 + N, i3 = i2 + 1;
      indices[p++] = i0; indices[p++] = i2; indices[p++] = i1;
      indices[p++] = i1; indices[p++] = i2; indices[p++] = i3;
    }
    this.terrainIndexCount = indices.length;

    if (!this.terrainVao) [this.terrainVao, this.terrainVbo] = this.makeVao([[3, 0], [3, 12], [2, 24]], 32);
    this.terrainIbo ??= gl.createBuffer()!;
    gl.bindVertexArray(this.terrainVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.terrainVbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.terrainIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);

    gl.bindTexture(gl.TEXTURE_2D, this.terrainHeightTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, FIELD_TEX_SIDE, FIELD_TEX_SIDE, 0, gl.RED, gl.FLOAT, terrain.heightTex64);

    this.glideSolveKey = '';
    this.updateBasinGlide();
    this.resetAndPrewarmWind();
    this.wake();
  }

  setSatelliteCanvas(source: HTMLCanvasElement): void {
    if (this.destroyed) return;
    if (this.satSource && this.satSource !== source) this.releaseSatSource();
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
    if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number));
    this.satReady = 1;
    this.wake();
  }

  setRidgeGrid(side: number, rgba: Uint8Array): void {
    if (this.destroyed) return;
    this.ridgeSide = side; this.ridgeRgba = rgba;
    if (this.layers.ridge) this.sceneDirty = true;
    this.wake();
  }

  setHeadClearancePx(px: number): void {
    if (Number.isFinite(px) && px > 40 && Math.abs(px - this.headClearancePx) > 2) {
      this.headClearancePx = px;
      this.anchorsVersion++;
      this.wake();
    }
  }

  setCreditCutout(leftPx: number, topPx: number): void {
    if (Number.isFinite(leftPx) && Number.isFinite(topPx) && (Math.abs(leftPx - this.creditLeftPx) > 2 || Math.abs(topPx - this.creditTopPx) > 2)) {
      this.creditLeftPx = leftPx; this.creditTopPx = topPx;
      this.anchorsVersion++;
      this.wake();
    }
  }

  setLaunchPois(pois: readonly SnowglobeLaunchPoi[]): void {
    if (this.destroyed) return;
    this.launchPois = pois;
    this.anchorsVersion++;
    this.sceneDirty = true;
    this.wake();
  }

  setAirspaceVolumes(volumes: readonly SnowglobeAirspaceVolume[]): void {
    if (this.destroyed) return;
    this.airspaceVolumes = volumes;
    this.anchorsVersion++;
    if (this.layers.airspace) { this.sceneDirty = true; this.wake(); }
  }

  setRoute(turnpoints: readonly SnowglobeRouteTurnpoint[], activeIndex: number): void {
    if (this.destroyed) return;
    if (this.activeRouteIdx === activeIndex && (this.routeTurnpoints === turnpoints || (this.routeTurnpoints.length === 0 && turnpoints.length === 0))) return;
    this.routeTurnpoints = turnpoints; this.activeRouteIdx = activeIndex;
    this.anchorsVersion++;
    this.sceneDirty = true;
    this.wake();
  }

  private uploadCloudTex(cloudVolume: Uint8Array): void {
    if (this.contextLost || cloudVolume.length === 0) return;
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_3D, this.cloudTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RG8, CLOUD_VOL_XZ, CLOUD_VOL_XZ, CLOUD_VOL_Y, 0, gl.RG, gl.UNSIGNED_BYTE, cloudVolume);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  }

  setCloudVolume(frameId: string, cloudVolume: Uint8Array, cloudMinAltM: number, cloudMaxAltM: number, hasClouds: boolean): void {
    if (this.destroyed || !this.frame || this.frame.frameId !== frameId || this.frame.spatialReady) return;
    this.frame = { ...this.frame, cloudVolume, cloudMinAltM, cloudMaxAltM, hasClouds };
    this.uploadCloudTex(cloudVolume);
    this.wake();
  }

  setFrame(frame: SnowglobeFrameData | null, sunDir: [number, number, number, number]): void {
    if (this.destroyed) return;
    this.sunDir = sunDir;
    if (!frame) {
      this.frame = null; this.lastFrameId = ''; this.glideSolveKey = '';
      this.updateBasinGlide(); this.sceneDirty = true; this.wake();
      return;
    }
    const frameChanged = frame.frameId !== this.lastFrameId;
    this.frame = frame; this.lastFrameId = frame.frameId;
    this.sceneDirty = true;
    if (this.contextLost) return;
    const { gl } = this;

    const packed = new Float32Array(FIELD_TEX_SIDE * FIELD_TEX_SIDE * 4);
    for (let i = 0; i < FIELD_TEX_SIDE * FIELD_TEX_SIDE; i++) {
      packed[i * 4] = frame.liftMsl64[i]!;
      packed[i * 4 + 1] = frame.liftMask64[i]!;
      packed[i * 4 + 2] = frame.cappedClimb64[i]!;
      packed[i * 4 + 3] = frame.lclMsl64[i]!;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.liftTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, FIELD_TEX_SIDE, FIELD_TEX_SIDE, 0, gl.RGBA, gl.FLOAT, packed);

    this.uploadCloudTex(frame.cloudVolume);

    if (frameChanged) this.resetAndPrewarmWind();
    this.updateBasinGlide();
    if (!this.userPitched && this.terrain && frame.centerLclMslM !== null) {
      const maxCamY = this.mslToWorldY(frame.centerLclMslM) - 140;
      const curCamY = this.targetFocusY + Math.sin(this.elevation) * this.targetDistance;
      if (curCamY > maxCamY && maxCamY > this.targetFocusY + 350) {
        const desiredSin = (maxCamY - this.targetFocusY) / Math.max(1000, this.targetDistance);
        this.elevation = Math.max(0.09, Math.min(0.21, Math.asin(Math.max(0.08, Math.min(0.5, desiredSin)))));
      }
    }
    this.wake();
  }

  setSun(sunDir: [number, number, number, number]): void { this.sunDir = sunDir; this.wake(); }

  setLayers(layers: SnowglobeLayersState): void {
    const prev = this.layers;
    this.layers = layers;
    if (layers.reducedMotion) {
      this.flyProgress = 1; this.selectAge = 10;
      this.focusX = this.targetFocusX; this.focusY = this.targetFocusY; this.focusZ = this.targetFocusZ;
    }
    this.updateBasinGlide();
    if (
      prev.lift !== layers.lift || prev.wind !== layers.wind || prev.clouds !== layers.clouds || prev.ridge !== layers.ridge ||
      Boolean(prev.glide) !== Boolean(layers.glide) || Boolean(prev.airspace) !== Boolean(layers.airspace) || prev.imperial !== layers.imperial
    ) { this.anchorsVersion++; this.sceneDirty = true; }
    this.wake();
  }

  setCameraAngles(azimuthDeg?: number, elevDeg?: number): void {
    if (azimuthDeg !== undefined && Number.isFinite(azimuthDeg)) this.azimuth = (azimuthDeg * Math.PI) / 180;
    if (elevDeg !== undefined && Number.isFinite(elevDeg)) {
      this.elevation = Math.max(0.05, Math.min(1.18, (elevDeg * Math.PI) / 180));
      this.userPitched = true;
    }
    this.wake();
  }

  getCameraAngles(): { readonly azimuthDeg: number; readonly elevDeg: number } {
    return { azimuthDeg: (((this.azimuth * 180) / Math.PI) % 360 + 360) % 360, elevDeg: Math.round((this.elevation * 180) / Math.PI) };
  }

  ensureGlideFraming(): void {
    const minGlideDist = this.isMobile ? 9_800 : 8_600;
    if (this.targetDistance < minGlideDist) this.targetDistance = minGlideDist;
  }

  isGlideMissingWind(): boolean { return this.glideMissingWind; }

  private updateBasinGlide(): void {
    if (this.destroyed || this.contextLost || !this.layers.glide || !this.terrain) {
      this.glideMissingWind = false;
      return;
    }
    const res = solveBasinGlide(this.terrain, this.frame, this.layers, this.focus.eastM, this.focus.northM, this.glideSolveKey);
    if (res.status === 'unchanged') return;
    if (res.status === 'missing-wind') {
      this.glideSolution = null; this.glideReady = 0; this.glideMissingWind = true; this.glideSolveKey = '';
      return;
    }
    this.glideMissingWind = false;
    this.glideSolution = res.solution;
    this.glideSolveKey = res.solution.key;
    this.glideReady = 1;
    this.gl.bindTexture(this.gl.TEXTURE_2D, this.glideTex);
    this.gl.texImage2D(this.gl.TEXTURE_2D, 0, this.gl.R16F, GLIDE_TEX_SIDE, GLIDE_TEX_SIDE, 0, this.gl.RED, this.gl.FLOAT, res.solution.signed129);
  }

  solveGlideTarget(toEastM: number, toNorthM: number) {
    if (!this.terrain || !this.glideReady) return null;
    return solveGlideTargetScene(this.terrain, this.frame, this.layers, this.glideSolution, toEastM, toNorthM);
  }

  private syncCameraGoal(snap: boolean): void {
    const t = this.terrain;
    let goalE = this.focus.eastM, goalN = this.focus.northM;
    if (this.glide && t) {
      const [fromE, fromN] = latLonToLocal(t.center, t.metresPerLon, this.glide.from);
      if (this.glide.to) {
        const [toE, toN] = latLonToLocal(t.center, t.metresPerLon, this.glide.to);
        goalE = fromE * 0.62 + toE * 0.38; goalN = fromN * 0.62 + toN * 0.38;
      } else { goalE = fromE; goalN = fromN; }
    }
    const maxFocusR = SNOWGLOBE_RADIUS_M * 0.88, r = Math.hypot(goalE, goalN);
    if (r > maxFocusR) { goalE = (goalE / r) * maxFocusR; goalN = (goalN / r) * maxFocusR; }
    const nextX = goalE, nextY = (t ? this.mslToWorldY(t.elevAt(goalE, goalN)) : 0) + 420, nextZ = -goalN;
    if (snap) {
      this.focusX = this.flyStartX = this.targetFocusX = nextX;
      this.focusY = this.flyStartY = this.targetFocusY = nextY;
      this.focusZ = this.flyStartZ = this.targetFocusZ = nextZ;
      this.flyProgress = 1;
      return;
    }
    if (Math.hypot(nextX - this.targetFocusX, nextY - this.targetFocusY, nextZ - this.targetFocusZ) > 3) {
      this.flyStartX = this.focusX; this.flyStartY = this.focusY; this.flyStartZ = this.focusZ;
      this.targetFocusX = nextX; this.targetFocusY = nextY; this.targetFocusZ = nextZ;
      this.flyProgress = 0;
    }
  }

  private sameFocusMeta(a: SnowglobePointFocus, b: SnowglobePointFocus): boolean {
    if (
      (a.siteName ?? '') !== (b.siteName ?? '')
      || (a.liftMslM ?? null) !== (b.liftMslM ?? null)
      || (a.dryLiftMslM ?? null) !== (b.dryLiftMslM ?? null)
      || (a.lclMslM ?? null) !== (b.lclMslM ?? null)
      || (a.climbMps ?? null) !== (b.climbMps ?? null)
      || (a.rawWStarMps ?? null) !== (b.rawWStarMps ?? null)
      || Boolean(a.noLift) !== Boolean(b.noLift)
      || Boolean(a.weatherHazard) !== Boolean(b.weatherHazard)
      || Boolean(a.weatherCaution) !== Boolean(b.weatherCaution)
      || (a.windSectors ?? 0) !== (b.windSectors ?? 0)
      || Boolean(a.windEstimated) !== Boolean(b.windEstimated)
      || (a.surfaceWindFromDeg ?? null) !== (b.surfaceWindFromDeg ?? null)
      || (a.surfaceWindMps ?? null) !== (b.surfaceWindMps ?? null)
      || (a.aloftWind?.mps ?? null) !== (b.aloftWind?.mps ?? null)
      || (a.aloftWind?.fromDeg ?? null) !== (b.aloftWind?.fromDeg ?? null)
      || (a.launchGustKmh ?? null) !== (b.launchGustKmh ?? null)
    ) return false;
    const aLevels = a.pointLevels, bLevels = b.pointLevels;
    if (aLevels === bLevels) return true;
    const len = aLevels?.length ?? 0;
    if (len !== (bLevels?.length ?? 0)) return false;
    for (let i = 0; i < len; i++) {
      const la = aLevels![i]!, lb = bLevels![i]!;
      if (la.heightM !== lb.heightM || la.u !== lb.u || la.v !== lb.v || la.w !== lb.w) return false;
    }
    return true;
  }

  setPointFocus(next: SnowglobePointFocus): void {
    const prev = this.focus;
    const moved = Math.hypot(next.eastM - prev.eastM, next.northM - prev.northM) > 8;
    const metaChanged = !this.sameFocusMeta(prev, next);
    if (moved && this.hasInitialFocus && !this.layers.reducedMotion && next.animate !== false) this.selectAge = 0;
    this.focus = next;
    this.updateBasinGlide();
    this.syncCameraGoal(next.animate === false || Boolean(this.layers.reducedMotion) || !this.hasInitialFocus);
    if (this.terrain) this.hasInitialFocus = true;
    if (moved || metaChanged) this.sceneDirty = true;
    this.wake();
  }

  updateHover(cssX: number, cssY: number): boolean {
    const hit = this.pickTerrain(cssX, cssY);
    if (!hit) { if (this.hoverActive) { this.hoverActive = false; this.wake(); } return false; }
    this.hoverXZ = [hit.eastM, -hit.northM];
    this.hoverActive = true;
    this.wake();
    return true;
  }

  clearHover(): void { if (this.hoverActive) { this.hoverActive = false; this.wake(); } }

  setGlideFlight(glide: SnowglobeGlideState | null): void {
    if (this.glide === glide) return;
    this.glide = glide;
    this.syncCameraGoal(false);
    this.sceneDirty = true;
    this.wake();
  }

  pickTerrain(cssX: number, cssY: number): { readonly eastM: number; readonly northM: number; readonly elevM: number } | null {
    const t = this.terrain, invVp = this.lastInvVp;
    if (!t || !invVp) return null;
    const [cssW, cssH] = this.lastCssSize;
    if (cssW <= 0 || cssH <= 0) return null;

    const ndcX = (cssX / cssW) * 2 - 1, ndcY = 1 - (cssY / cssH) * 2;
    const unproj = (ndcZ: number): [number, number, number] => {
      const x = invVp[0]! * ndcX + invVp[4]! * ndcY + invVp[8]! * ndcZ + invVp[12]!;
      const y = invVp[1]! * ndcX + invVp[5]! * ndcY + invVp[9]! * ndcZ + invVp[13]!;
      const z = invVp[2]! * ndcX + invVp[6]! * ndcY + invVp[10]! * ndcZ + invVp[14]!;
      const w = invVp[3]! * ndcX + invVp[7]! * ndcY + invVp[11]! * ndcZ + invVp[15]!;
      const invW = Math.abs(w) > 1e-7 ? 1 / w : 1;
      return [x * invW, y * invW, z * invW];
    };
    const [roX, roY, roZ] = this.lastCamPos, [fpX, fpY, fpZ] = unproj(1);
    let rdX = fpX - roX, rdY = fpY - roY, rdZ = fpZ - roZ;
    const rdLen = Math.hypot(rdX, rdY, rdZ);
    if (rdLen < 1e-5) return null;
    rdX /= rdLen; rdY /= rdLen; rdZ /= rdLen;

    const R = SNOWGLOBE_RADIUS_M * 0.99, a = rdX * rdX + rdZ * rdZ;
    let tMin = 80, tMax = 65_000;
    if (a > 1e-7) {
      const b = roX * rdX + roZ * rdZ, c = roX * roX + roZ * roZ - R * R, disc = b * b - a * c;
      if (disc < 0) return null;
      const s = Math.sqrt(disc);
      tMin = Math.max(tMin, (-b - s) / a); tMax = Math.min(tMax, (-b + s) / a);
    } else if (roX * roX + roZ * roZ > R * R) return null;

    if (Math.abs(rdY) > 1e-6) {
      const ty0 = (this.mslToWorldY(t.maxElevM + 120) - roY) / rdY;
      const ty1 = (this.mslToWorldY(t.minElevM - 120) - roY) / rdY;
      tMin = Math.max(tMin, Math.min(ty0, ty1)); tMax = Math.min(tMax, Math.max(ty0, ty1));
    }
    if (tMax <= tMin) return null;

    const heightAbove = (dist: number): number =>
      (roY + rdY * dist) - this.mslToWorldY(t.elevAt(roX + rdX * dist, -(roZ + rdZ * dist)));

    const steps = Math.min(320, Math.max(48, Math.ceil((tMax - tMin) / 135))), stepD = (tMax - tMin) / steps;
    let prevT = tMin, prevH = heightAbove(prevT);
    for (let i = 1; i <= steps; i++) {
      const curT = tMin + i * stepD, curH = heightAbove(curT);
      if (curH <= 0 && prevH >= -30) {
        let lo = prevT, hi = curT;
        for (let b = 0; b < 8; b++) { const mid = (lo + hi) * 0.5; if (heightAbove(mid) > 0) lo = mid; else hi = mid; }
        const hitT = (lo + hi) * 0.5, eastM = roX + rdX * hitT, northM = -(roZ + rdZ * hitT);
        return Math.hypot(eastM, northM) <= R ? { eastM, northM, elevM: t.elevAt(eastM, northM) } : null;
      }
      prevT = curT; prevH = curH;
    }
    return null;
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
    const geom = buildSnowglobeSceneGeometry({
      terrain: t, frame: this.frame, layers: this.layers, sunElDeg: this.sunDir[3], isMobile: this.isMobile,
      point: this.focus, ridge: { side: this.ridgeSide, rgba: this.ridgeRgba }, glide: this.glide,
      launchPois: this.launchPois, airspaceVolumes: this.airspaceVolumes,
      routeTurnpoints: this.routeTurnpoints, activeRouteIdx: this.activeRouteIdx
    });

    this.activePointLiftMsl = geom.activePointLiftMsl;
    this.activePointLclMsl = geom.activePointLclMsl;
    this.heroTolWorld = geom.heroTolWorld;
    this.glideArrivalWorld = geom.glideArrivalWorld;
    this.climbRungSpecs = geom.climbRungSpecs;
    this.valleyLzSpec = geom.valleyLzSpec;
    this.airspaceLabelSpecs = geom.airspaceLabelSpecs;
    this.turnpointSpecs = geom.turnpointSpecs;
    this.anchorsVersion++;

    if (this.contextLost) return;
    const { gl } = this;
    this.lineVertexCount = geom.lineVerts.length / 7;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineVbo);
    gl.bufferData(gl.ARRAY_BUFFER, geom.lineVerts, gl.DYNAMIC_DRAW);

    this.barVertexCount = geom.triVerts.length / 7;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.barVbo);
    gl.bufferData(gl.ARRAY_BUFFER, geom.triVerts, gl.DYNAMIC_DRAW);

    this.thermalVertexCount = geom.thermalVerts.length / 12;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.thermalVbo);
    gl.bufferData(gl.ARRAY_BUFFER, geom.thermalVerts, gl.DYNAMIC_DRAW);
  }

  start(): void { this.started = true; this.wake(); }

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
      const activeTransition = !reduced && (this.flyProgress < 1 || this.selectAge < 1.05 || Math.abs(this.targetDistance - this.distance) > 2);
      const ambientWind = Boolean(this.frame && this.frame.spatialReady && this.layers.wind && !reduced && idleAwake && hasValidWind(this.frame));

      if (!this.forceNextRender && !activeTransition && ambientWind && this.isMobile && now - this.lastDrawNow < 31) {
        this.rafId = requestAnimationFrame(tick);
        return;
      }

      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastNow) / 1000));
      this.lastNow = this.lastDrawNow = now;
      this.forceNextRender = false;
      this.render(now, dt);

      if (activeTransition || ambientWind || this.forceNextRender) this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private render(now: number, dt: number): void {
    if (this.contextLost) return;
    if (this.sceneDirty && this.terrain) {
      this.sceneDirty = false;
      this.rebuildBeaconLines();
    }
    const { gl, canvas } = this;
    const reduced = Boolean(this.layers.reducedMotion), timeSec = reduced ? 0 : now * 0.001;
    const dpr = Math.min(window.devicePixelRatio || 1, this.isMobile ? 1.75 : 2);
    const cssW = canvas.clientWidth || 320, cssH = canvas.clientHeight || 240;
    const w = Math.max(1, Math.round(cssW * dpr)), h = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }

    if (reduced) {
      this.selectAge = 10; this.distance = this.targetDistance; this.flyProgress = 1;
      this.focusX = this.targetFocusX; this.focusY = this.targetFocusY; this.focusZ = this.targetFocusZ;
    } else {
      this.selectAge += dt;
      const distDiff = this.targetDistance - this.distance;
      this.distance = Math.abs(distDiff) < 0.5 ? this.targetDistance : this.distance + distDiff * Math.min(1, dt * 10);
      if (this.flyProgress < 1) {
        this.flyProgress = Math.min(1, this.flyProgress + dt / 0.66);
        const u = this.flyProgress, ease = u * u * u * (u * (u * 6 - 15) + 10);
        this.focusX = this.flyStartX + (this.targetFocusX - this.flyStartX) * ease;
        this.focusY = this.flyStartY + (this.targetFocusY - this.flyStartY) * ease;
        this.focusZ = this.flyStartZ + (this.targetFocusZ - this.flyStartZ) * ease;
      }
    }

    const cosEl = Math.cos(this.elevation);
    const camX = this.focusX + Math.sin(this.azimuth) * cosEl * this.distance;
    const camY = this.focusY + Math.sin(this.elevation) * this.distance;
    const camZ = this.focusZ + Math.cos(this.azimuth) * cosEl * this.distance;
    const vp = mat4Multiply(mat4Perspective(43 * (Math.PI / 180), w / h, 140, 82_000), mat4LookAt(camX, camY, camZ, this.focusX, this.focusY, this.focusZ));
    const invVp = mat4Invert(vp);
    this.lastInvVp = invVp; this.lastCamPos = [camX, camY, camZ]; this.lastCssSize = [cssW, cssH];

    const bindTex = (loc: WebGLUniformLocation | null, unit: number, target: number, tex: WebGLTexture) => {
      gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(target, tex); gl.uniform1i(loc, unit);
    };

    gl.viewport(0, 0, w, h);
    gl.clearColor(0.1, 0.16, 0.28, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.disable(gl.BLEND);
    gl.useProgram(this.skyProg);
    const su = this.skyU;
    gl.uniformMatrix4fv(su.uInvVP, false, invVp);
    gl.uniform3f(su.uCamPos, camX, camY, camZ);
    gl.uniform3f(su.uSunDir, this.sunDir[0], this.sunDir[1], this.sunDir[2]);
    gl.uniform1f(su.uSunElDeg, this.sunDir[3]);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const t = this.terrain;
    if (!t || !this.terrainVao) return;

    gl.enable(gl.DEPTH_TEST); gl.depthMask(true);
    const f = this.frame, tu = this.terrainU;
    gl.useProgram(this.terrainProg);
    gl.uniformMatrix4fv(tu.uVP, false, vp);
    gl.uniform1f(tu.uRadius, SNOWGLOBE_RADIUS_M); gl.uniform1f(tu.uMinElevM, t.minElevM); gl.uniform1f(tu.uMaxElevM, t.maxElevM);
    gl.uniform3f(tu.uSunDir, this.sunDir[0], this.sunDir[1], this.sunDir[2]); gl.uniform1f(tu.uSunElDeg, this.sunDir[3]);
    gl.uniform3f(tu.uCamPos, camX, camY, camZ); gl.uniform1f(tu.uSatReady, this.satReady);
    gl.uniform1f(tu.uShowLift, this.layers.lift && f ? 1 : 0);
    gl.uniform1f(tu.uShowGlide, this.layers.glide ? 1 : 0); gl.uniform1f(tu.uGlideReady, this.glideReady);
    gl.uniform1f(tu.uShowClouds, this.layers.clouds ? 1 : 0); gl.uniform1f(tu.uHasClouds, f?.hasClouds ? 1 : 0);
    gl.uniform1f(tu.uCloudMinM, f?.cloudMinAltM ?? 0); gl.uniform1f(tu.uCloudMaxM, f?.cloudMaxAltM ?? 3000);
    gl.uniform2f(tu.uTargetXZ, this.focus.eastM, -this.focus.northM);
    gl.uniform2f(tu.uHoverXZ, this.hoverXZ[0], this.hoverXZ[1]); gl.uniform1f(tu.uHoverActive, this.hoverActive ? 1 : 0);
    bindTex(tu.uSatTex, 0, gl.TEXTURE_2D, this.satTex);
    bindTex(tu.uCloudTex, 1, gl.TEXTURE_3D, this.cloudTex);
    bindTex(tu.uLiftTex, 2, gl.TEXTURE_2D, this.liftTex);
    bindTex(tu.uGlideTex, 3, gl.TEXTURE_2D, this.glideTex);
    gl.bindVertexArray(this.terrainVao);
    gl.drawElements(gl.TRIANGLES, this.terrainIndexCount, gl.UNSIGNED_INT, 0);

    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);

    if (this.layers.lift && this.thermalVertexCount > 0) {
      gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
      gl.useProgram(this.thermalProg);
      const thu = this.thermalU;
      gl.uniformMatrix4fv(thu.uVP, false, vp);
      gl.uniform3f(thu.uCamPos, camX, camY, camZ);
      gl.uniform1f(thu.uTimeSec, timeSec); gl.uniform1f(thu.uRadius, SNOWGLOBE_RADIUS_M);
      gl.bindVertexArray(this.thermalVao);
      gl.drawArrays(gl.TRIANGLES, 0, this.thermalVertexCount);
      gl.disable(gl.CULL_FACE);
    }

    if (this.barVertexCount > 0 || this.lineVertexCount > 0) {
      gl.useProgram(this.lineProg);
      gl.uniformMatrix4fv(this.lineU.uVP, false, vp);
      if (this.barVertexCount > 0) { gl.bindVertexArray(this.barVao); gl.drawArrays(gl.TRIANGLES, 0, this.barVertexCount); }
      if (this.lineVertexCount > 0) { gl.bindVertexArray(this.lineVao); gl.drawArrays(gl.LINES, 0, this.lineVertexCount); }
    }

    if (f && f.spatialReady && this.layers.wind && hasValidWind(f)) {
      const streamVerts = this.buildStreamlineVertices(reduced ? 0 : dt);
      if (streamVerts > 0) {
        gl.useProgram(this.streamProg);
        const stu = this.streamU;
        gl.uniformMatrix4fv(stu.uVP, false, vp);
        gl.uniform2f(stu.uViewportCss, cssW, cssH);
        gl.uniform3f(stu.uCamPos, camX, camY, camZ);
        gl.uniform1f(stu.uRadius, SNOWGLOBE_RADIUS_M);
        gl.bindVertexArray(this.streamVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.streamVbo);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.streamScratch.subarray(0, streamVerts * FLOATS_PER_STREAM_VERT));
        gl.drawArrays(gl.TRIANGLES, 0, streamVerts);
      }
    }

    const cu = this.cloudU;
    gl.useProgram(this.cloudProg);
    gl.uniformMatrix4fv(cu.uInvVP, false, invVp);
    gl.uniform3f(cu.uCamPos, camX, camY, camZ);
    gl.uniform3f(cu.uSunDir, this.sunDir[0], this.sunDir[1], this.sunDir[2]); gl.uniform1f(cu.uSunElDeg, this.sunDir[3]);
    gl.uniform1f(cu.uRadius, SNOWGLOBE_RADIUS_M); gl.uniform1f(cu.uRefElevM, t.centerElevM); gl.uniform1f(cu.uExag, SNOWGLOBE_EXAG);
    gl.uniform1f(cu.uShowClouds, this.layers.clouds ? 1 : 0); gl.uniform1f(cu.uHasClouds, f?.hasClouds ? 1 : 0);
    const cloudOnLaunch = this.activePointLclMsl !== null && this.activePointLclMsl <= t.elevAt(this.focus.eastM, this.focus.northM) + 85 ? 1 : 0;
    gl.uniform1f(cu.uCloudMinM, f?.cloudMinAltM ?? 0); gl.uniform1f(cu.uCloudMaxM, f?.cloudMaxAltM ?? 3000);
    gl.uniform1f(cu.uLclM, this.activePointLclMsl ?? f?.centerLclMslM ?? -1);
    gl.uniform1f(cu.uCloudOnLaunch, cloudOnLaunch);
    gl.uniform1i(cu.uSteps, this.isMobile ? 84 : 136);
    bindTex(cu.uCloudTex, 0, gl.TEXTURE_3D, this.cloudTex);
    bindTex(cu.uTerrainTex, 1, gl.TEXTURE_2D, this.terrainHeightTex);
    bindTex(cu.uLiftTex, 2, gl.TEXTURE_2D, this.liftTex);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.depthMask(true);
    gl.bindVertexArray(null);

    if (this.onAnchors) {
      const layersMask = (this.layers.lift ? 1 : 0) | (this.layers.clouds ? 2 : 0) | (this.layers.wind ? 4 : 0) | (this.layers.airspace ? 8 : 0);
      let anchorsDirty = this.lastAnchorVersion !== this.anchorsVersion
        || this.lastAnchorCssW !== cssW || this.lastAnchorCssH !== cssH
        || this.lastAnchorAzimuth !== this.azimuth
        || this.lastAnchorHeadClearance !== this.headClearancePx
        || this.lastAnchorCreditLeft !== this.creditLeftPx || this.lastAnchorCreditTop !== this.creditTopPx
        || this.lastAnchorFocusE !== this.focus.eastM || this.lastAnchorFocusN !== this.focus.northM
        || this.lastAnchorTerrain !== t || this.lastAnchorLayersMask !== layersMask;
      if (!anchorsDirty) {
        for (let i = 0; i < 16; i++) if (this.lastAnchorVp[i] !== vp[i]) { anchorsDirty = true; break; }
      }
      if (!anchorsDirty) return;
      this.lastAnchorVersion = this.anchorsVersion;
      this.lastAnchorCssW = cssW; this.lastAnchorCssH = cssH;
      this.lastAnchorAzimuth = this.azimuth;
      this.lastAnchorHeadClearance = this.headClearancePx;
      this.lastAnchorCreditLeft = this.creditLeftPx; this.lastAnchorCreditTop = this.creditTopPx;
      this.lastAnchorFocusE = this.focus.eastM; this.lastAnchorFocusN = this.focus.northM;
      this.lastAnchorTerrain = t; this.lastAnchorLayersMask = layersMask;
      this.lastAnchorVp.set(vp);
      const liftM = this.activePointLiftMsl, lclM = this.activePointLclMsl;
      const px = this.focus.eastM, pz = -this.focus.northM, rightX = Math.cos(this.azimuth), rightZ = -Math.sin(this.azimuth);
      const tolX = this.heroTolWorld ? this.heroTolWorld[0] : px;
      const tolY = this.heroTolWorld ? this.heroTolWorld[1] : (liftM !== null ? this.mslToWorldY(liftM) : 0);
      const tolZ = this.heroTolWorld ? this.heroTolWorld[2] : pz;
      const topSafeY = Math.max(this.headClearancePx + 14, cssW < 520 ? 116 : 98);
      const botSafeY = cssH - (cssW < 1160 ? 104 : 82), rightSafeX = cssW - 68;
      const hitsCredit = (x: number, cy: number, halfW = 72, halfH = 24): boolean =>
        x + halfW > this.creditLeftPx && cy + halfH > this.creditTopPx;
      const inSafeBox = (p: ScreenAnchor | null, minX = 56): ScreenAnchor | null => {
        if (!p || !p.visible) return null;
        return p.y < topSafeY || p.y > botSafeY || p.x < minX || p.x > rightSafeX || hitsCredit(p.x, p.y, 72, 16) ? { x: p.x, y: p.y, visible: false } : p;
      };

      const liftAnchor = inSafeBox(this.layers.lift && liftM !== null ? projectToCss(vp, tolX - rightX * 480, tolY, tolZ - rightZ * 480, cssW, cssH) : null, 64);
      let lclAnchor = inSafeBox(this.layers.clouds && lclM !== null ? projectToCss(vp, tolX + rightX * 520, this.mslToWorldY(lclM), tolZ + rightZ * 520, cssW, cssH) : null, 56);
      if (liftAnchor?.visible && lclAnchor?.visible && Math.abs(lclAnchor.y - liftAnchor.y) < 28 && Math.abs(lclAnchor.x - liftAnchor.x) < 160) {
        const shiftedY = Math.min(lclAnchor.y, liftAnchor.y - 30);
        lclAnchor = { x: lclAnchor.x, y: shiftedY, visible: shiftedY >= topSafeY };
      }

      const windRungs: WindClimbRungAnchor[] = [];
      if (this.layers.wind) {
        for (const spec of this.climbRungSpecs) {
          const p = projectToCss(vp, spec.wx, spec.wy, spec.wz, cssW, cssH);
          if (!p.visible || p.y < topSafeY || p.y > botSafeY || p.x < 64 || p.x > rightSafeX || hitsCredit(p.x, p.y, 76, 16)) continue;
          if ((liftAnchor?.visible && Math.abs(p.x - liftAnchor.x) < 152 && Math.abs(p.y - liftAnchor.y) < 30) || (lclAnchor?.visible && Math.abs(p.x - lclAnchor.x) < 140 && Math.abs(p.y - lclAnchor.y) < 30)) continue;
          if (windRungs.some(prev => Math.abs(prev.y - p.y) < 28 && Math.abs(prev.x - p.x) < 110)) continue;
          windRungs.push({ key: spec.key, x: p.x, y: p.y, altitudeM: spec.altitudeM, u: spec.u, v: spec.v, speedMps: spec.speedMps, tier: spec.tier });
        }
      }

      const rLab = SNOWGLOBE_RADIUS_M * 0.78;
      const compass = ([['N', 0, rLab], ['E', rLab, 0], ['S', 0, -rLab], ['W', -rLab, 0]] as const).map(([label, east, north]) => {
        const p = projectToCss(vp, east, this.mslToWorldY(t.elevAt(east, north)) + 160, -north, cssW, cssH);
        return { label, x: p.x, y: p.y, visible: p.visible && p.y >= topSafeY && p.y <= botSafeY && p.x >= 28 && p.x <= rightSafeX && !hitsCredit(p.x, p.y, 18, 14) };
      });
      const glideArrival = inSafeBox(this.glideArrivalWorld ? projectToCss(vp, this.glideArrivalWorld[0], this.glideArrivalWorld[1], this.glideArrivalWorld[2], cssW, cssH) : null, 64);

      let valleyLz: PinnedLzAnchor | null = null;
      if (this.valleyLzSpec) {
        const p = projectToCss(vp, this.valleyLzSpec.wx, this.valleyLzSpec.wy, this.valleyLzSpec.wz, cssW, cssH);
        let shiftY = glideArrival?.visible && Math.abs(p.x - glideArrival.x) < 140 && Math.abs((p.y - 11) - glideArrival.y) < 32 ? glideArrival.y - 24 : p.y;
        const hitRung = windRungs.find(wr => Math.abs(p.x - wr.x) < 168 && Math.abs((shiftY - 11) - wr.y) < 26);
        if (hitRung) shiftY = hitRung.y - 18;
        if (p.visible && shiftY >= topSafeY + 12 && shiftY <= botSafeY && p.x >= 60 && p.x <= rightSafeX && !hitsCredit(p.x, shiftY - 11, 72, 16)) {
          valleyLz = { x: p.x, y: shiftY, u: this.valleyLzSpec.u, v: this.valleyLzSpec.v, speedMps: this.valleyLzSpec.speedMps, tier: this.valleyLzSpec.tier, strong: this.valleyLzSpec.strong };
        }
      }

      const airspaces: AirspaceLabelAnchor[] = [];
      if (this.layers.airspace) {
        for (const spec of this.airspaceLabelSpecs) {
          const p = projectToCss(vp, spec.wx, spec.wy, spec.wz, cssW, cssH);
          if (!p.visible || p.y < topSafeY || p.y > botSafeY || p.x < 68 || p.x > rightSafeX || hitsCredit(p.x, p.y, 124, 16)) continue;
          if (airspaces.some(prev => Math.abs(prev.x - p.x) < 150 && Math.abs(prev.y - p.y) < 28)) continue;
          airspaces.push({ label: spec.label, kind: spec.kind, clips: spec.clips, x: p.x, y: p.y });
        }
      }

      const turnpoints: TurnpointLabelAnchor[] = [];
      for (const spec of this.turnpointSpecs) {
        if (turnpoints.length >= 6) break;
        const p = projectToCss(vp, spec.wx, spec.wy, spec.wz, cssW, cssH);
        if (!p.visible || p.y < topSafeY + 10 || p.y > botSafeY - 8 || p.x < 56 || p.x > rightSafeX || hitsCredit(p.x, p.y, 56, 24)) continue;
        if (turnpoints.some(prev => Math.abs(prev.x - p.x) < 104 && Math.abs(prev.y - p.y) < 48)) continue;
        turnpoints.push({ idx: spec.idx, label: spec.label, active: spec.active, x: p.x, y: p.y });
      }

      const pois: LaunchPoiAnchor[] = [];
      for (let i = 0; i < this.launchPois.length && pois.length < 8; i++) {
        const poi = this.launchPois[i]!;
        if (Math.hypot(poi.eastM - this.focus.eastM, poi.northM - this.focus.northM) < 260) continue;
        const p = projectToCss(vp, poi.eastM, this.mslToWorldY(poi.elevM) + 64, -poi.northM, cssW, cssH);
        const cy = p.y - 11;
        if (!p.visible || cy < topSafeY + 14 || cy > botSafeY - 10 || p.x < 64 || p.x > rightSafeX || hitsCredit(p.x, cy, 72, 24)) continue;
        const hitsHud = (liftAnchor?.visible && Math.abs(p.x - liftAnchor.x) < 145 && Math.abs(cy - liftAnchor.y) < 34)
          || (lclAnchor?.visible && Math.abs(p.x - lclAnchor.x) < 135 && Math.abs(cy - lclAnchor.y) < 34)
          || (glideArrival?.visible && Math.abs(p.x - glideArrival.x) < 135 && Math.abs(cy - glideArrival.y) < 34)
          || (valleyLz && Math.abs(p.x - valleyLz.x) < 140 && Math.abs(cy - (valleyLz.y - 11)) < 34)
          || airspaces.some(a => Math.abs(p.x - a.x) < 145 && Math.abs(cy - a.y) < 34)
          || turnpoints.some(tpn => Math.abs(p.x - tpn.x) < 124 && Math.abs(cy - tpn.y) < 48)
          || windRungs.some(wr => Math.abs(p.x - wr.x) < 135 && Math.abs(cy - wr.y) < 34)
          || pois.some(prev => Math.abs(p.x - prev.x) < 128 && Math.abs(cy - (prev.y - 11)) < 48);
        if (!hitsHud) pois.push({ idx: i, x: p.x, y: p.y });
      }
      this.onAnchors({ lift: liftAnchor, lcl: lclAnchor, glideArrival, valleyLz, airspaces, turnpoints, windRungs, pois, compass });
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.resizeObs?.disconnect(); this.resizeObs = null;
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onVisChange);
    if (this.rafId) { cancelAnimationFrame(this.rafId); this.rafId = 0; }
    this.satReady = 0;
    this.releaseSatSource();
    this.terrain = this.lastAnchorTerrain = null;
    this.frame = null; this.ridgeRgba = null; this.glideSolution = null; this.glide = null;
    this.launchPois = []; this.airspaceVolumes = []; this.routeTurnpoints = [];
    this.climbRungSpecs = []; this.valleyLzSpec = null; this.airspaceLabelSpecs = []; this.turnpointSpecs = [];
    this.onAnchors = undefined; this.lastInvVp = null;
    const emptyF32 = new Float32Array(0);
    this.streamScratch = this.seedEast = this.seedNorth = this.seedMsl = this.trailPhase = this.trailAge = this.trailMaxAge = emptyF32;
    this.seedTier = new Uint8Array(0);
    if (this.contextLost) return;
    const { gl } = this;
    for (const p of [this.skyProg, this.terrainProg, this.lineProg, this.thermalProg, this.streamProg, this.cloudProg]) gl.deleteProgram(p);
    for (const tex of [this.satTex, this.terrainHeightTex, this.liftTex, this.glideTex, this.cloudTex]) gl.deleteTexture(tex);
    for (const buf of [this.terrainVbo, this.terrainIbo, this.lineVbo, this.barVbo, this.thermalVbo, this.streamVbo]) if (buf) gl.deleteBuffer(buf);
    for (const vao of [this.emptyVao, this.terrainVao, this.lineVao, this.barVao, this.thermalVao, this.streamVao]) if (vao) gl.deleteVertexArray(vao);
    try { gl.getExtension?.('WEBGL_lose_context')?.loseContext(); } catch { /* optional in test mocks */ }
    this.canvas.width = this.canvas.height = 1;
  }
}

export interface SnowglobeGestureCallbacks {
  onCameraSettled(): void;
  onTerrainTap(hit: { readonly eastM: number; readonly northM: number; readonly elevM: number }, shiftKey: boolean): void;
}

/** Binds single-pointer orbit, 2-finger pinch/pitch, wheel zoom, hover reticle, terrain tap, and arrow/+/- keys. */
export function createSnowglobeGestures(
  getCanvas: () => HTMLCanvasElement | null,
  getRenderer: () => SnowglobeRenderer | null,
  getCallbacks: () => SnowglobeGestureCallbacks
) {
  const pointers = new Map<number, { x: number; y: number }>();
  let pinchDist: number | null = null, pinchMidY: number | null = null;
  let clickStart: { x: number; y: number; t: number; moved: boolean; multi: boolean; dismissedPop: boolean } | null = null;

  const onPointerDown = (e: PointerEvent) => {
    const canvas = getCanvas();
    if (!canvas) return;
    const dismissedPop = Boolean(typeof document !== 'undefined' && document.querySelector('details.pop[open]'));
    try { canvas.setPointerCapture?.(e.pointerId); } catch { /* synthetic or already-released pointer */ }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) clickStart = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false, multi: false, dismissedPop };
    else if (clickStart) clickStart.multi = true;
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchDist = Math.hypot(b!.x - a!.x, b!.y - a!.y);
      pinchMidY = (a!.y + b!.y) * 0.5;
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    const canvas = getCanvas(), renderer = getRenderer(), prev = pointers.get(e.pointerId);
    if (!prev) {
      if (e.pointerType === 'mouse' && canvas && pointers.size === 0) {
        const rect = canvas.getBoundingClientRect();
        canvas.toggleAttribute('data-hover', renderer?.updateHover(e.clientX - rect.left, e.clientY - rect.top) ?? false);
      }
      return;
    }
    canvas?.removeAttribute('data-hover');
    renderer?.clearHover();
    const cur = { x: e.clientX, y: e.clientY };
    pointers.set(e.pointerId, cur);
    if (clickStart && Math.hypot(cur.x - clickStart.x, cur.y - clickStart.y) > 6) clickStart.moved = true;

    if (pointers.size === 1 && clickStart?.moved) {
      const dx = cur.x - prev.x, dy = cur.y - prev.y;
      if (Math.abs(dx) + Math.abs(dy) > 0.5) renderer?.orbitBy(-dx * 0.0062, dy * 0.005);
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(b!.x - a!.x, b!.y - a!.y), midY = (a!.y + b!.y) * 0.5;
      if (pinchDist && pinchDist > 8 && dist > 8) renderer?.zoomBy(pinchDist / dist);
      if (pinchMidY !== null && Math.abs(midY - pinchMidY) > 0.5) renderer?.orbitBy(0, (midY - pinchMidY) * 0.005);
      pinchDist = dist; pinchMidY = midY;
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchDist = pinchMidY = null;
    const press = clickStart;
    if (pointers.size === 0) {
      clickStart = null;
      if (press?.moved || press?.multi) getCallbacks().onCameraSettled();
    }
    if (press && !press.moved && !press.multi && !press.dismissedPop && e.type === 'pointerup' && performance.now() - press.t < 500) {
      const canvas = getCanvas();
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const hit = getRenderer()?.pickTerrain(e.clientX - rect.left, e.clientY - rect.top);
      if (hit) getCallbacks().onTerrainTap(hit, e.shiftKey);
    }
  };

  const onPointerLeave = () => { getCanvas()?.removeAttribute('data-hover'); getRenderer()?.clearHover(); };
  const onWheel = (e: WheelEvent) => { e.preventDefault(); getRenderer()?.zoomBy(Math.exp(Math.max(-0.25, Math.min(0.25, e.deltaY * 0.0012)))); };
  const onKeyDown = (e: KeyboardEvent) => {
    const altGr = e.ctrlKey && e.altKey && e.key.length === 1 && !/^[a-z]$/i.test(e.key);
    if (e.metaKey || ((e.altKey || e.ctrlKey) && !altGr)) return;
    const renderer = getRenderer();
    if (!renderer) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      renderer.orbitBy(e.key === 'ArrowLeft' ? -0.14 : e.key === 'ArrowRight' ? 0.14 : 0, e.key === 'ArrowUp' ? 0.08 : e.key === 'ArrowDown' ? -0.08 : 0);
      getCallbacks().onCameraSettled();
    } else if (e.key === '+' || e.key === '=') { e.preventDefault(); renderer.zoomBy(0.84); }
    else if (e.key === '-') { e.preventDefault(); renderer.zoomBy(1.19); }
  };

  return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp, onPointerLeave, onWheel, onKeyDown };
}
