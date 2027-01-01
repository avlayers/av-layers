import { windBench } from '../../platform/trace';
import { Layer, project32, type LayerContext, type UpdateParameters } from '@deck.gl/core';
import type { Buffer, Texture } from '@luma.gl/core';
import { BufferTransform, Geometry, Model, type ModelProps } from '@luma.gl/engine';
import type { WindPreparedGrid } from '@av/client/wind';

interface WindParticleLayerProps {
  prepared: WindPreparedGrid | null;
  /** The field the particles follow (frame, reference and height); a new grid of the same field keeps them. */
  fieldKey?: string;
  gridBounds: readonly [number, number, number, number];
  spawnBounds: readonly [number, number, number, number];
  numParticles: number;
  trailSteps?: number;
  paused: boolean;
  occluded?: boolean;
  darkChrome?: boolean;
  hybrid?: boolean;
  centerLon: number;
  zoom: number;
  moving?: boolean;
  beforeId?: string;
}

interface UpdateUniforms {
  u_wind?: Texture;
  gridBounds: readonly [number, number, number, number];
  spawnBounds: readonly [number, number, number, number];
  gridSize: number;
  numParticles: number;
  zoom: number;
  dt: number;
  seed: number;
}

interface DrawUniforms {
  numParticles: number;
  trailSteps: number;
  lineWidth: number;
  opacity: number;
  centerLon: number;
  stepSec: number;
  haloWidth: number;
  haloStrength: number;
  hybrid: number;
  passMode: number;
  paused: number;
}

/** Layer parameters applied by deck.gl before each draw pass. */
export const PARTICLE_PARAMS = {
  depthWriteEnabled: false,
  depthCompare: 'always' as const,
  cullMode: 'none' as const,
  blend: true,
  blendColorSrcFactor: 'src-alpha' as const,
  blendColorDstFactor: 'one-minus-src-alpha' as const,
  blendAlphaSrcFactor: 'one' as const,
  blendAlphaDstFactor: 'one-minus-src-alpha' as const,
  blendColorOperation: 'add' as const,
  blendAlphaOperation: 'add' as const
};

/** Particles drawn at full quality before memory pressure lowers them. */
export const DEFAULT_PARTICLES = 1408;
const DEFAULT_TRAIL_STEPS = 27;
const STEP_SEC = 0.035;
const PREWARM_STEPS = 24;
const LIVE_SWAP_PREWARM_STEPS = 2;
const ZOOM_OUT_RESEED_DELTA = 0.75;
const ZOOM_OUT_PREWARM_STEPS = 10;
const WIND_TRAIL_WIDTH = 1.56;

// Read at load: the app rewrites the URL without this bench-only parameter.
const RENDER_QUALITY = new URLSearchParams(globalThis.location?.search ?? '').get('renderQuality');
const FULL_RENDER_QUALITY = RENDER_QUALITY === 'full';
const REDUCED_RENDER_QUALITY = RENDER_QUALITY === 'reduced';

/** Reduced particles for automation and software GL; `?renderQuality=full` measures the production profile. */
export function isSoftwareOrAutomatedRenderer(): boolean {
  if (FULL_RENDER_QUALITY) return false;
  if (REDUCED_RENDER_QUALITY) return true;
  if (typeof navigator !== 'undefined' && navigator.webdriver) return true;
  const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;
  return env?.VITE_OFFLINE_FIXTURE === 'true';
}

/** The browser scrub check reads this profile from the page. */
const diagnostics: typeof globalThis & { __avWindProfile?: EffectiveWindProfile } = globalThis;
interface EffectiveWindProfile {
  readonly reduced: boolean;
  readonly numParticles: number;
  readonly trailSteps: number;
  readonly prewarmSteps: number;
}

/** Particle count, trail length and first-upload prewarm steps for the requested profile. */
function particleProfile(reduced: boolean, numParticles: number, trailSteps = DEFAULT_TRAIL_STEPS): Omit<EffectiveWindProfile, 'reduced'> {
  return reduced ? { numParticles: Math.min(numParticles, 64), trailSteps: Math.min(trailSteps, 8), prewarmSteps: 2 } : { numParticles, trailSteps, prewarmSteps: PREWARM_STEPS };
}

type LumaModule = NonNullable<ModelProps['modules']>[number];

const windUpdateModule: LumaModule = {
  name: 'windUpdate',
  vs: `\
uniform sampler2D u_wind;
layout(std140) uniform windUpdateUniforms {
  vec4 gridBounds;
  vec4 spawnBounds;
  float gridSize;
  float numParticles;
  float zoom;
  float dt;
  float seed;
} windUpdate;
`,
  uniformTypes: {
    gridBounds: 'vec4<f32>',
    spawnBounds: 'vec4<f32>',
    gridSize: 'f32',
    numParticles: 'f32',
    zoom: 'f32',
    dt: 'f32',
    seed: 'f32'
  },
  getUniforms: (props?: Partial<UpdateUniforms>) => props ?? {}
};

const windDrawModule: LumaModule = {
  name: 'windDraw',
  vs: `\
layout(std140) uniform windDrawUniforms {
  float numParticles;
  float trailSteps;
  float lineWidth;
  float opacity;
  float centerLon;
  float stepSec;
  float haloWidth;
  float haloStrength;
  float hybrid;
  float passMode;
  float paused;
} windDraw;
`,
  fs: `\
layout(std140) uniform windDrawUniforms {
  float numParticles;
  float trailSteps;
  float lineWidth;
  float opacity;
  float centerLon;
  float stepSec;
  float haloWidth;
  float haloStrength;
  float hybrid;
  float passMode;
  float paused;
} windDraw;
`,
  uniformTypes: {
    numParticles: 'f32',
    trailSteps: 'f32',
    lineWidth: 'f32',
    opacity: 'f32',
    centerLon: 'f32',
    stepSec: 'f32',
    haloWidth: 'f32',
    haloStrength: 'f32',
    hybrid: 'f32',
    passMode: 'f32',
    paused: 'f32'
  },
  getUniforms: (props?: Partial<DrawUniforms>) => props ?? {}
};

const UPDATE_VS = `#version 300 es
#define SHADER_NAME wind-particle-update-vs
precision highp float;

in vec4 a_state;
out vec4 v_next;

const float DEG = 0.017453292519943295;
const float MAX_LAT = 85.05112878;

float hash1(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

float mercY(float lat) {
  return log(tan(0.7853981633974483 + 0.5 * clamp(lat, -MAX_LAT, MAX_LAT) * DEG));
}

float invMercY(float my) {
  return (2.0 * atan(exp(my)) - 1.5707963267948966) / DEG;
}

float unpackGen(float w) {
  return floor(w / 256.0);
}

float unpackTotalLife(float w) {
  return mod(floor(w), 256.0) / 32.0;
}

float packMeta(float genId, float totalLife, float speedMps) {
  float lifeTicks = clamp(floor(totalLife * 32.0 + 0.5), 1.0, 255.0);
  float speedTicks = floor(clamp(speedMps, 0.0, 63.8) * 8.0 + 0.5);
  return (genId * 256.0 + lifeTicks) + speedTicks / 512.0;
}

vec2 spawnLonLat(float idx, float s) {
  vec2 base = vec2(idx / max(1.0, windUpdate.numParticles), fract(s * 0.7123 + idx * 0.00173));
  float rx = hash1(base + vec2(s, 0.13));
  float ry = hash1(base.yx + vec2(0.71, s * 1.37));
  float lon = mix(windUpdate.spawnBounds.x, windUpdate.spawnBounds.z, rx);
  float lat = invMercY(mix(mercY(windUpdate.spawnBounds.y), mercY(windUpdate.spawnBounds.w), ry));
  return vec2(lon, lat);
}

vec3 samplePrepared(vec2 lonLat) {
  vec4 b = windUpdate.gridBounds;
  float spanLon = b.z - b.x;
  float spanLat = b.w - b.y;
  if (spanLon <= 0.0 || spanLat <= 0.0 || lonLat.y < b.y || lonLat.y > b.w) return vec3(0.0);
  float relLon = mod(lonLat.x - b.x, 360.0);
  if (relLon < 0.0) relLon += 360.0;
  bool globalLon = spanLon >= 359.0;
  if (relLon > spanLon) {
    if (globalLon) relLon = mod(relLon, spanLon);
    else return vec3(0.0);
  }
  float size = windUpdate.gridSize;
  int isize = max(1, int(size));
  int maxIdx = isize - 1;
  float gx = (relLon / spanLon) * size - 0.5;
  float gy = ((lonLat.y - b.y) / spanLat) * size - 0.5;
  int rx0 = int(floor(gx));
  int ry0 = int(floor(gy));
  int x0 = globalLon ? ((rx0 % isize) + isize) % isize : clamp(rx0, 0, maxIdx);
  int x1 = globalLon ? (x0 + 1) % isize : clamp(rx0 + 1, 0, maxIdx);
  int y0 = clamp(ry0, 0, maxIdx);
  int y1 = clamp(ry0 + 1, 0, maxIdx);
  float fx = clamp(gx - floor(gx), 0.0, 1.0);
  float fy = clamp(gy - floor(gy), 0.0, 1.0);
  float wx[2] = float[2](1.0 - fx, fx);
  float wy[2] = float[2](1.0 - fy, fy);
  int xs[2] = int[2](x0, x1);
  int ys[2] = int[2](y0, y1);
  vec2 acc = vec2(0.0);
  float wsum = 0.0;
  for (int iy = 0; iy < 2; iy++) {
    for (int ix = 0; ix < 2; ix++) {
      vec4 tap = texelFetch(u_wind, ivec2(xs[ix], ys[iy]), 0);
      float w = wx[ix] * wy[iy];
      if (tap.a > 0.5 && w > 0.0) {
        acc += (tap.rg * 255.0 - 128.0) / 127.0 * 100.0 * w;
        wsum += w;
      }
    }
  }
  return wsum >= 0.5 ? vec3(acc / wsum, 1.0) : vec3(0.0);
}

void main() {
  float idx = float(gl_VertexID);
  vec4 s = a_state;
  float gen = unpackGen(s.w);
  bool initialSpawn = s.w == 0.0;
  bool outside = s.y < windUpdate.spawnBounds.y - 0.5 || s.y > windUpdate.spawnBounds.w + 0.5;
  if (!outside) {
    float spanSpawn = windUpdate.spawnBounds.z - windUpdate.spawnBounds.x;
    if (spanSpawn < 355.0) {
      float dLon = mod(s.x - windUpdate.spawnBounds.x, 360.0);
      if (dLon < 0.0) dLon += 360.0;
      if (dLon > spanSpawn + 1.0 && dLon < 359.0) outside = true;
    }
  }
  if (s.z <= 0.0 || outside) {
    float nextGen = mod(gen, 63.0) + 1.0;
    vec2 pos = spawnLonLat(idx, windUpdate.seed + nextGen * 0.37);
    vec3 w0 = samplePrepared(pos);
    float speed0 = length(w0.xy);
    float speedNorm0 = clamp(speed0 / 24.0, 0.0, 1.0);
    float maxLife = mix(2.75, 2.05, speedNorm0)
      + mix(1.55, 1.15, speedNorm0) * hash1(vec2(idx * 0.0131, windUpdate.seed + nextGen * 0.29 + 3.7));
    float life = initialSpawn
      ? (0.08 + 0.92 * hash1(vec2(idx * 0.0293, 1.91))) * maxLife
      : maxLife;
    float recordedLife = initialSpawn ? life + 0.35 : maxLife;
    bool alive0 = w0.z > 0.5 && speed0 >= 0.95;
    v_next = vec4(
      mod(pos.x + 540.0, 360.0) - 180.0,
      pos.y,
      alive0 ? life : 0.0,
      packMeta(nextGen, recordedLife, alive0 ? speed0 : 0.0)
    );
    return;
  }
  vec3 w = samplePrepared(s.xy);
  float speed = length(w.xy);
  float totalLife = unpackTotalLife(s.w);
  if (w.z < 0.5 || speed < 0.75) {
    v_next = vec4(s.xy, 0.0, packMeta(gen, totalLife, 0.0));
    return;
  }
  float effSpeed = 0.14 + (1.34 * speed) / (1.0 + 0.013 * speed);
  float speedScale = effSpeed / speed;
  float cosLat = max(0.05, cos(s.y * DEG));
  float sec = windUpdate.dt * 600.0 * exp2(9.0 - windUpdate.zoom) * cosLat * speedScale;
  float nextLat = clamp(s.y + w.y * sec / 6371000.0 / DEG, -MAX_LAT, MAX_LAT);
  float nextLon = mod(s.x + w.x * sec / (6371000.0 * cosLat) / DEG + 540.0, 360.0) - 180.0;
  v_next = vec4(nextLon, nextLat, max(0.0, s.z - windUpdate.dt), packMeta(gen, totalLife, speed));
}
`;

const DRAW_VS = `#version 300 es
#define SHADER_NAME wind-particle-draw-vs
precision highp float;

in vec3 positions;
in vec4 instanceCurr;
in vec4 instancePrev;
out float vAlpha;
out vec2 vCap;
out float vCoreRadius;
out float vHaloSigma;
out float vFeather;

float unpackGen(float w) {
  return floor(w / 256.0);
}

float unpackTotalLife(float w) {
  return mod(floor(w), 256.0) / 32.0;
}

float unpackSpeed(float w) {
  return fract(w) * 64.0;
}

void main(void) {
  int nParticles = max(1, int(windDraw.numParticles));
  int particleIdx = gl_InstanceID % nParticles;
  int slice = gl_InstanceID / nParticles;

  float dpr = max(project.devicePixelRatio, 1.0);
  vec2 cssViewport = max(project.viewportSize / dpr, vec2(1.0));

  // Keep every early cull instance-uniform so all four triangle-strip vertices cull together.
  if (nParticles > 128) {
    float areaScale = clamp((cssViewport.x * cssViewport.y) / 920000.0, 0.25, 1.0);
    float styleScale = windDraw.hybrid > 0.5 ? 0.64 : 1.0;
    int activeLimit = max(96, int(floor(float(nParticles) * areaScale * styleScale + 0.5)));
    if (particleIdx >= activeLimit) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      vAlpha = 0.0; vCap = vec2(0.0); vCoreRadius = 0.0; vHaloSigma = 1.0; vFeather = 1.0;
      return;
    }
  }

  float genCurr = unpackGen(instanceCurr.w);
  float genPrev = unpackGen(instancePrev.w);
  if (instanceCurr.z <= 0.0 || instancePrev.z <= 0.0 || genCurr <= 0.0 || abs(genCurr - genPrev) > 0.5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vAlpha = 0.0; vCap = vec2(0.0); vCoreRadius = 0.0; vHaloSigma = 1.0; vFeather = 1.0;
    return;
  }

  float sliceStartAge = float(slice) * windDraw.stepSec;
  float sliceHeadLife = instanceCurr.z - sliceStartAge;
  if (sliceHeadLife <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vAlpha = 0.0; vCap = vec2(0.0); vCoreRadius = 0.0; vHaloSigma = 1.0; vFeather = 1.0;
    return;
  }

  float segSpeedMps = 0.5 * (unpackSpeed(instancePrev.w) + unpackSpeed(instanceCurr.w));
  float maxHistory = max(windDraw.trailSteps - 1.0, 1.0) * windDraw.stepSec;
  float activeDuration = min(
    maxHistory,
    mix(0.60, 0.88, smoothstep(1.2, 11.0, segSpeedMps)) * mix(1.0, 0.72, smoothstep(16.0, 42.0, segSpeedMps))
  );
  if (sliceStartAge >= activeDuration) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vAlpha = 0.0; vCap = vec2(0.0); vCoreRadius = 0.0; vHaloSigma = 1.0; vFeather = 1.0;
    return;
  }

  float currLon = instanceCurr.x + 360.0 * floor((windDraw.centerLon - instanceCurr.x) / 360.0 + 0.5);
  float prevLon = instancePrev.x + 360.0 * floor((currLon - instancePrev.x) / 360.0 + 0.5);
  vec4 prevClip = project_position_to_clipspace(vec3(prevLon, instancePrev.y, 0.0), vec3(0.0), vec3(0.0), geometry.position);
  DECKGL_FILTER_GL_POSITION(prevClip, geometry);
  vec4 currClip = project_position_to_clipspace(vec3(currLon, instanceCurr.y, 0.0), vec3(0.0), vec3(0.0), geometry.position);
  DECKGL_FILTER_GL_POSITION(currClip, geometry);
  if (prevClip.w <= 0.0 || currClip.w <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vAlpha = 0.0; vCap = vec2(0.0); vCoreRadius = 0.0; vHaloSigma = 1.0; vFeather = 1.0;
    return;
  }

  vec2 prevPx = (prevClip.xy / prevClip.w) * 0.5 * cssViewport;
  vec2 currPx = (currClip.xy / currClip.w) * 0.5 * cssViewport;
  vec2 delta = currPx - prevPx;
  float segLen = length(delta);
  if (segLen <= 0.04 || segLen > 48.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vAlpha = 0.0; vCap = vec2(0.0); vCoreRadius = 0.0; vHaloSigma = 1.0; vFeather = 1.0;
    return;
  }

  float ageSec = mix(float(slice + 1), float(slice), positions.x) * windDraw.stepSec;
  float storedLife = mix(instancePrev.z, instanceCurr.z, positions.x);
  float currentHeadLife = max(0.0, storedLife - ageSec);
  float speedMps = mix(unpackSpeed(instancePrev.w), unpackSpeed(instanceCurr.w), positions.x);
  float speedTone = smoothstep(1.2, 17.0, speedMps);

  float progress = clamp(ageSec / max(activeDuration, 0.001), 0.0, 1.0);
  float totalLife = unpackTotalLife(instanceCurr.w);
  float ageSinceBirth = max(0.0, totalLife - currentHeadLife);
  float lifecycle = windDraw.paused > 0.5
    ? 1.0
    : smoothstep(0.0, 0.18, ageSinceBirth) * smoothstep(0.0, 0.32, currentHeadLife);

  float headHalfWidth = windDraw.lineWidth * 0.5 * mix(0.76, 1.08, speedTone);
  float widthTaper = mix(1.0, 0.26, pow(max(progress, 1e-4), 0.72));
  float coreHalfWidth = headHalfWidth * widthTaper;

  bool isHaloPass = windDraw.passMode < 0.5;
  float feather = 0.84 / dpr;
  // Pass 0 lays every contact shadow before Pass 1 draws any white core.
  float haloSigma = max(0.25, windDraw.haloWidth * mix(1.0, 0.58, progress));
  float ext = isHaloPass ? coreHalfWidth + haloSigma * 1.95 : coreHalfWidth + feather;

  vec2 dir = delta / segLen;
  vec2 normal = vec2(-dir.y, dir.x);
  bool headSlice = slice == 0;
  vec4 baseClip = mix(prevClip, currClip, positions.x);
  vec2 offsetCss = normal * (positions.y * ext) + (headSlice && positions.x > 0.5 ? dir * ext : vec2(0.0));
  gl_Position = vec4(baseClip.xy + (offsetCss / (cssViewport * 0.5)) * baseClip.w, baseClip.z, baseClip.w);

  float speedPresence = mix(0.42, 1.0, smoothstep(0.95, 9.5, speedMps));
  float rem = max(1.0 - progress, 0.0);
  float tailFade = rem <= 0.0
    ? 0.0
    : pow(rem, isHaloPass ? 0.92 : mix(1.10, 1.32, speedTone));
  float baseAlpha = isHaloPass ? windDraw.opacity * windDraw.haloStrength : windDraw.opacity;
  vAlpha = baseAlpha * speedPresence * tailFade * lifecycle * smoothstep(0.03, 0.14, segLen);
  vCap = vec2(headSlice ? mix(-segLen, ext, positions.x) : -1.0, positions.y * ext);
  vCoreRadius = coreHalfWidth;
  vHaloSigma = haloSigma;
  vFeather = isHaloPass ? ext : feather;
}
`;

const DRAW_FS = `#version 300 es
#define SHADER_NAME wind-particle-draw-fs
precision highp float;

in float vAlpha;
in vec2 vCap;
in float vCoreRadius;
in float vHaloSigma;
in float vFeather;
out vec4 fragColor;

void main() {
  if (vAlpha <= 0.002) discard;
  float d = length(vec2(max(vCap.x, 0.0), vCap.y));
  float mask;
  if (windDraw.passMode < 0.5) {
    float excess = max(0.0, d - vCoreRadius);
    mask = exp(-(excess * excess) / (1.35 * vHaloSigma * vHaloSigma)) * smoothstep(vFeather, vFeather * 0.55, d);
  } else {
    mask = 1.0 - smoothstep(max(0.0, vCoreRadius - vFeather * 0.5), vCoreRadius + vFeather * 0.5, d);
  }
  float a = vAlpha * mask;
  if (a <= 0.002) discard;
  vec3 rgb = windDraw.passMode < 0.5 ? vec3(0.05, 0.09, 0.18) : vec3(1.0);
  fragColor = vec4(rgb, a);
}
`;

interface ParticleState {
  model?: Model;
  transform?: BufferTransform;
  currBuffer?: Buffer;
  prevBuffer?: Buffer;
  windTexture?: Texture;
  uploadedSerial?: number;
  seededField?: string;
  seedZoom?: number;
  zeros?: Float32Array;
  numParticles?: number;
  trailSteps?: number;
  lastStepMs?: number;
  prewarm?: number;
  steps?: number;
  /** Pending redraw for the next simulation step. */
  stepTimer?: ReturnType<typeof setTimeout>;
}

/** GPU transform-feedback wind trails with two-pass contact shadow and tapered comet cores. */
export class WindParticleLayer extends Layer<WindParticleLayerProps> {
  static override layerName = 'WindParticleLayer';
  static override defaultProps = {
    prepared: { type: 'object', value: null, compare: false },
    fieldKey: { type: 'string', value: '' },
    gridBounds: { type: 'array', value: [-180, -85, 180, 85], compare: true },
    spawnBounds: { type: 'array', value: [-180, -85, 180, 85], compare: true },
    numParticles: { type: 'number', value: DEFAULT_PARTICLES },
    trailSteps: { type: 'number', value: DEFAULT_TRAIL_STEPS },
    paused: { type: 'boolean', value: false },
    occluded: { type: 'boolean', value: false },
    darkChrome: { type: 'boolean', value: false },
    hybrid: { type: 'boolean', value: false },
    centerLon: { type: 'number', value: 0 },
    zoom: { type: 'number', value: 5 },
    moving: { type: 'boolean', value: false },
    parameters: PARTICLE_PARAMS
  };

  declare state: Layer['state'] & ParticleState;

  override getShaders() {
    return super.getShaders({
      vs: DRAW_VS,
      fs: DRAW_FS,
      modules: [project32, windDrawModule]
    });
  }

  override initializeState(): void {
    this.state = {};
  }

  override updateState(params: UpdateParameters<Layer<WindParticleLayerProps>>): void {
    super.updateState(params);
    const { props } = params;
    const reduced = isSoftwareOrAutomatedRenderer();
    const { numParticles, trailSteps: steps, prewarmSteps } = particleProfile(reduced, props.numParticles, props.trailSteps);
    diagnostics.__avWindProfile = { reduced, numParticles, trailSteps: steps, prewarmSteps };
    if (!props.prepared || !props.visible || numParticles <= 0) {
      this.destroyResources();
      return;
    }
    const s = this.state;
    const hidden = Boolean(props.occluded) || (typeof document !== 'undefined' && document.hidden);
    if (props.paused || hidden) {
      if (s.stepTimer !== undefined) {
        clearTimeout(s.stepTimer);
        s.stepTimer = undefined;
      }
      s.lastStepMs = undefined;
    }
    const fresh = s.numParticles !== numParticles || s.trailSteps !== steps || !s.model;
    if (fresh) {
      this.setupResources(numParticles, steps);
      s.prewarm = prewarmSteps;
      s.steps = 0;
    } else if (params.changeFlags.extensionsChanged) {
      // Keep the advection and trail history intact through a terrain switch.
      s.model?.vertexArray.destroy();
      s.model?.destroy();
      s.model = this.drawModel(numParticles, steps);
    }
    const fieldKey = props.fieldKey ?? '';
    if (s.uploadedSerial !== props.prepared.serial || !s.windTexture) {
      const started = windBench?.now();
      this.uploadWind(props.prepared);
      windBench?.submitted(props.prepared, 'uploadMs', started!);
      // Particles live in lon/lat and respawn outside the spawn bounds, so a new viewport or
      // resolution of the same field only swaps the texture; a new frame, reference or height restarts them.
      if (!fresh && s.seededField !== fieldKey) this.reseed(props.paused || reduced ? prewarmSteps : LIVE_SWAP_PREWARM_STEPS);
    }
    s.seededField = fieldKey;
    const z = props.zoom;
    if (Number.isFinite(z)) {
      // Zooming out keeps old particles inside the wider spawn bounds; reseed once the move settles.
      if (s.seedZoom !== undefined && s.seedZoom - z >= ZOOM_OUT_RESEED_DELTA && !props.moving) {
        this.reseed(props.paused || reduced ? prewarmSteps : ZOOM_OUT_PREWARM_STEPS);
      }
      if (s.seedZoom === undefined || (!props.paused && !reduced && z > s.seedZoom)) s.seedZoom = z;
    }
    if (props.paused && (s.steps ?? 0) < prewarmSteps && !s.prewarm) s.prewarm = prewarmSteps - (s.steps ?? 0);
    // Paused trails still show one prewarmed picture; a hidden or occluded page prewarms when it shows again.
    if (s.prewarm && !hidden) {
      const n = s.prewarm;
      s.prewarm = 0;
      const started = windBench?.now();
      for (let i = 0; i < n; i++) this.stepSimulation(STEP_SEC, i * 0.173 + 0.11);
      s.lastStepMs = performance.now();
      windBench?.submitted(props.prepared, 'prewarmMs', started!);
    }
  }

  override finalizeState(context: LayerContext): void {
    this.destroyResources();
    super.finalizeState(context);
  }

  override draw(): void {
    const { model, transform, currBuffer, prevBuffer, windTexture, numParticles } = this.state;
    const { prepared, paused, occluded, visible } = this.props;
    if (!model || !transform || !currBuffer || !prevBuffer || !windTexture || !prepared || !visible || !numParticles) return;

    const throttled = isSoftwareOrAutomatedRenderer();
    const hidden = Boolean(occluded) || (typeof document !== 'undefined' && document.hidden);
    const steps = this.state.trailSteps ?? DEFAULT_TRAIL_STEPS;
    const dark = Boolean(this.props.darkChrome);
    const hybrid = Boolean(this.props.hybrid);
    model.setAttributes({ instanceCurr: currBuffer, instancePrev: prevBuffer });
    model.setInstanceCount(numParticles * (steps - 1));
    const baseDraw = {
      numParticles,
      trailSteps: steps,
      lineWidth: WIND_TRAIL_WIDTH * (hybrid ? 0.88 : 1.0),
      opacity: (dark ? 0.90 : 0.97) * (hybrid ? 0.76 : 1.0),
      centerLon: this.props.centerLon,
      stepSec: STEP_SEC,
      haloWidth: dark ? 0.58 : 0.72,
      haloStrength: dark ? 0.62 : 0.86,
      hybrid: hybrid ? 1 : 0,
      paused: paused || hidden || throttled ? 1 : 0
    };
    model.shaderInputs.setProps({ windDraw: { ...baseDraw, passMode: 0 } });
    model.draw(this.context.renderPass);
    model.shaderInputs.setProps({ windDraw: { ...baseDraw, passMode: 1 } });
    model.draw(this.context.renderPass);

    if (!paused && !throttled && !hidden) {
      const now = performance.now();
      if (this.state.lastStepMs === undefined) {
        this.stepSimulation(STEP_SEC, (now % 10000) * 0.001);
        this.state.lastStepMs = now;
      } else {
        const elapsed = (now - this.state.lastStepMs) / 1000;
        if (elapsed >= STEP_SEC) {
          const catchUp = Math.min(3, Math.floor(elapsed / STEP_SEC));
          for (let i = 0; i < catchUp; i++) {
            this.stepSimulation(STEP_SEC, ((now + i * STEP_SEC * 1000) % 10000) * 0.001);
          }
          this.state.lastStepMs += catchUp * STEP_SEC * 1000;
          if (now - this.state.lastStepMs > 120) this.state.lastStepMs = now;
        }
      }
      this.scheduleStep(now);
    } else {
      if (this.state.stepTimer !== undefined) {
        clearTimeout(this.state.stepTimer);
        this.state.stepTimer = undefined;
      }
      this.state.lastStepMs = undefined;
    }
  }

  /**
   * Asks for the frame that draws the next simulation step. The draw shader has no clock, so frames
   * between steps repeat the last picture; redrawing only when a step is due leaves a still map idle
   * between steps (the interleaved overlay repaints the whole map for each redraw).
   */
  private scheduleStep(now: number): void {
    if (this.state.stepTimer !== undefined) return;
    const due = Math.max(0, (this.state.lastStepMs ?? now) + STEP_SEC * 1000 - now);
    this.state.stepTimer = setTimeout(() => { this.state.stepTimer = undefined; this.setNeedsRedraw(); }, due);
  }

  private stepSimulation(dt: number, seed: number): void {
    const { transform, currBuffer, prevBuffer, windTexture, numParticles, trailSteps } = this.state;
    const { prepared } = this.props;
    if (!transform || !currBuffer || !prevBuffer || !windTexture || !prepared || !numParticles || !trailSteps) return;

    const device = this.context.device;
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer({
      sourceBuffer: currBuffer,
      sourceOffset: 0,
      destinationBuffer: prevBuffer,
      destinationOffset: numParticles * 16,
      size: numParticles * (trailSteps - 1) * 16
    });
    const commandBuffer = encoder.finish();
    device.submit(commandBuffer);
    encoder.destroy();

    transform.model.setAttributes({ a_state: currBuffer });
    transform.transformFeedback.setBuffers({ v_next: { buffer: prevBuffer, byteOffset: 0, byteLength: numParticles * 16 } });
    transform.model.setBindings({ u_wind: windTexture });
    transform.model.shaderInputs.setProps({
      windUpdate: {
        gridBounds: this.props.gridBounds,
        spawnBounds: this.props.spawnBounds,
        gridSize: prepared.size,
        numParticles,
        zoom: this.props.zoom,
        dt,
        seed
      }
    });
    transform.run({
      clearColor: false,
      clearDepth: false,
      clearStencil: false,
      depthReadOnly: true,
      stencilReadOnly: true
    });

    this.state.currBuffer = prevBuffer;
    this.state.prevBuffer = currBuffer;
    this.state.steps = (this.state.steps ?? 0) + 1;
  }

  private setupResources(numParticles: number, trailSteps: number): void {
    this.destroyResources();
    const device = this.context.device;
    const floats = numParticles * trailSteps * 4;
    const zeros = new Float32Array(floats);
    const currBuffer = device.createBuffer(zeros);
    const prevBuffer = device.createBuffer(zeros);

    const transform = new BufferTransform(device, {
      id: `${this.props.id}-tf`,
      vs: UPDATE_VS,
      modules: [windUpdateModule],
      vertexCount: numParticles,
      bufferLayout: [{ name: 'a_state', format: 'float32x4' }],
      attributes: { a_state: currBuffer },
      feedbackBuffers: { v_next: { buffer: prevBuffer, byteOffset: 0, byteLength: numParticles * 16 } },
      varyings: ['v_next']
    });

    this.state.currBuffer = currBuffer;
    this.state.prevBuffer = prevBuffer;
    this.state.zeros = zeros;
    this.state.transform = transform;
    this.state.model = this.drawModel(numParticles, trailSteps);
    this.state.numParticles = numParticles;
    this.state.trailSteps = trailSteps;
    this.state.lastStepMs = undefined;
    this.state.prewarm = 0;
    this.state.steps = 0;
  }

  private drawModel(numParticles: number, trailSteps: number): Model {
    const positions = new Float32Array([0, -1, 0, 0, 1, 0, 1, -1, 0, 1, 1, 0]);
    return new Model(this.context.device, {
      ...this.getShaders(),
      id: `${this.props.id}-draw`,
      bufferLayout: [
        { name: 'instanceCurr', format: 'float32x4', stepMode: 'instance' },
        { name: 'instancePrev', format: 'float32x4', stepMode: 'instance' }
      ],
      geometry: new Geometry({
        topology: 'triangle-strip',
        attributes: {
          positions: { size: 3, value: positions }
        }
      }),
      instanceCount: numParticles * (trailSteps - 1),
      disableWarnings: true
    });
  }

  /**
   * A new field or settled zoom-out restarts particles. Live field swaps run a two-step prewarm so
   * the first painted frame already carries live heads; settled zoom-out runs a short prewarm, while
   * paused and reduced profiles prewarm the full trail count.
   * Both buffers hold trail history beyond the feedback range, so both are cleared.
   */
  private reseed(prewarm: number): void {
    const s = this.state;
    if (!s.currBuffer || !s.prevBuffer || !s.zeros) return;
    s.currBuffer.write(s.zeros); s.prevBuffer.write(s.zeros);
    s.prewarm = prewarm;
    s.steps = 0;
    s.seedZoom = s.lastStepMs = undefined;
  }

  private uploadWind(prepared: WindPreparedGrid): void {
    const current = this.state.windTexture;
    if (current && current.width === prepared.size && current.height === prepared.size) {
      current.copyImageData({ data: prepared.data, width: prepared.size, height: prepared.size });
      this.state.uploadedSerial = prepared.serial;
      return;
    }
    current?.destroy();
    const tex = this.context.device.createTexture({
      format: 'rgba8unorm',
      width: prepared.size,
      height: prepared.size,
      mipLevels: 1,
      sampler: {
        magFilter: 'nearest',
        minFilter: 'nearest',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge'
      }
    });
    tex.copyImageData({ data: prepared.data, width: prepared.size, height: prepared.size });
    this.state.windTexture = tex;
    this.state.uploadedSerial = prepared.serial;
  }

  private destroyResources(): void {
    const s = this.state;
    clearTimeout(s.stepTimer);
    // luma's Model.destroy leaves its vertex array.
    s.model?.vertexArray.destroy(); s.model?.destroy();
    s.transform?.model.vertexArray.destroy();
    s.transform?.transformFeedback?.destroy();
    s.transform?.destroy();
    s.currBuffer?.destroy();
    s.prevBuffer?.destroy();
    s.windTexture?.destroy();
    s.stepTimer = s.model = s.transform = s.currBuffer = s.prevBuffer = s.windTexture =
      s.uploadedSerial = s.seededField = s.zeros = s.numParticles = s.trailSteps =
      s.seedZoom = s.lastStepMs = s.prewarm = s.steps = undefined;
  }
}
