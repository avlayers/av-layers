import { Layer, project32, type LayerContext, type UpdateParameters } from '@deck.gl/core';
import type { Texture } from '@luma.gl/core';
import { Geometry, Model, type ModelProps } from '@luma.gl/engine';
import type { MosaicBox } from '@av/client';
import { prepareGridGeometry, type Grid } from '@av/contracts/geometry';
import { STAR_HAZARD_SHIFT } from '@av/contracts/wind-data';
import { CLOUD_ALPHA, CLOUD_DOT_DARK, CLOUD_DOT_LIGHT, CLOUD_HILLS_LINE, CLOUD_STIPPLE_LIGHT_M, HATCH_WASH, type NumericPicture } from './lift-colour';
import type { CloudPlanes } from './cloud-base-prep';
import { lonNear, MAX_LAT } from '../map/mercator';
import { STOP_RAMP_SIZE } from './palette-ramp';

const NO_CLOUD: CloudPlanes = { width: 1, height: 1, tiers: new Uint8Array(4), bases: new Uint16Array(2) };

type MosaicPlacement = Pick<MosaicBox, 'stride' | 'originX' | 'originY' | 'width' | 'height'>;

export interface LiftMapLayerProps {
  /** Where the picture's texels sit on `grid`. */
  mosaic: MosaicPlacement | null;
  /** Changes exactly when the mosaic's contents change. */
  mosaicSerial: number;
  /** The layer of the mosaic to draw; a new `values` plane uploads again. */
  picture: NumericPicture | null;
  ramp: Uint8Array;
  rampSerial: number;
  opacity: number;
  grid: Grid | null;
  /**
   * Called once per new `mosaicSerial`, from inside the draw that first draws it: defer any
   * prop or layer change it makes, since the map is mid-render.
   */
  onDrawn?: (serial: number) => void;
  /** Called once if the shader cannot link on this GPU, so nothing will ever draw. */
  onFailed?: () => void;
  beforeId?: string;
}

/** Vertices every 4 texels: the mesh follows map projection curvature without a vertex per texel. */
const VERTEX_STEP = 4;

interface LiftGeometry { positions: Float32Array; texCoords: Float32Array; indices: Uint32Array; key: string }

/** Texel-edge offsets along one axis: −0.5, 3.5, … and finally `size − 0.5`. */
function latticeOffsets(size: number): number[] {
  const offsets: number[] = [];
  for (let u = -0.5; u < size - 0.5; u += VERTEX_STEP) offsets.push(u);
  offsets.push(size - 0.5);
  return offsets;
}

/**
 * The mesh for a mosaic: a vertex lattice in texel space, placed at the `grid` position of
 * each lattice point. Longitudes stay continuous across the antimeridian: regular lat/lon
 * ones are not wrapped, and projected ones are unwrapped around the first projectable point.
 * Projected grids drop triangles with an unprojectable corner.
 */
export function liftGeometry(mosaic: MosaicPlacement, grid: Grid): LiftGeometry {
  const { stride, originX, originY } = mosaic, us = latticeOffsets(mosaic.width), vs = latticeOffsets(mosaic.height);
  const columns = us.length, rows = vs.length, positions = new Float32Array(columns * rows * 2), texCoords = new Float32Array(columns * rows * 2);
  const valid = new Uint8Array(columns * rows), geometry = grid.kind === 'regular-latlon' ? null : prepareGridGeometry(grid);
  const fine = (node: number) => node * stride + (stride - 1) / 2;
  let reference: number | null = null;
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const index = row * columns + column, u = us[column]!, v = vs[row]!, fx = fine(originX + u), fy = fine(originY + v);
    let lon: number, lat: number;
    if (grid.kind === 'regular-latlon') { lon = grid.lon0 + fx * grid.dx; lat = grid.lat0 + fy * grid.dy; }
    else {
      const point = geometry!.gridToGeographic(fx, fy);
      if (!point) continue;
      reference ??= point.lon;
      lon = lonNear(point.lon, reference); lat = point.lat;
    }
    valid[index] = 1;
    positions[index * 2] = lon; positions[index * 2 + 1] = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
    texCoords[index * 2] = u + 0.5; texCoords[index * 2 + 1] = v + 0.5;
  }
  const indices: number[] = [];
  for (let row = 0; row + 1 < rows; row++) for (let column = 0; column + 1 < columns; column++) {
    const a = row * columns + column, b = a + 1, c = a + columns, d = c + 1;
    if (valid[a] && valid[b] && valid[c] && valid[d]) indices.push(a, b, c, b, d, c);
  }
  return { positions, texCoords, indices: Uint32Array.from(indices), key: geometryKey(mosaic) };
}

const geometryKey = (mosaic: MosaicPlacement): string => `${mosaic.stride}:${mosaic.originX}:${mosaic.originY}:${mosaic.width}:${mosaic.height}`;

type LumaModule = NonNullable<ModelProps['modules']>[number];
type LiftUniforms = { noLift: [number, number, number, number]; zeroNoLift: number; clearNoLift: number; hideNonPositive: number; valueOffset: number; rampLow: number; rampSpan: number; opacity: number; hazardShare: number; nearestStatus: number; pixelRatio: number; cloudTiers: number };

/** `NumericPicture` as uniforms. */
const liftMapModule: LumaModule = {
  name: 'liftMap',
  fs: `\
layout(std140) uniform liftMapUniforms {
  vec4 noLift;
  float zeroNoLift;
  float clearNoLift;
  float hideNonPositive;
  float valueOffset;
  float rampLow;
  float rampSpan;
  float opacity;
  float hazardShare;
  float nearestStatus;
  float pixelRatio;
  float cloudTiers;
} liftMap;
`,
  uniformTypes: { noLift: 'vec4<f32>', zeroNoLift: 'f32', clearNoLift: 'f32', hideNonPositive: 'f32', valueOffset: 'f32', rampLow: 'f32', rampSpan: 'f32', opacity: 'f32', hazardShare: 'f32', nearestStatus: 'f32', pixelRatio: 'f32', cloudTiers: 'f32' },
  getUniforms: (props?: Partial<LiftUniforms>) => props ?? {}
};

const VS = `#version 300 es
#define SHADER_NAME lift-map-vs
precision highp float;
in vec2 positions;
in vec2 texCoords;
out vec2 v_tex;
// texelLines (lift-colour.ts).
float texelLines(uint flag) {
  float share = float((flag >> ${STAR_HAZARD_SHIFT}u) & 15u) / 15.0;
  return share > 0.0 ? max(0.5, min(1.0, share / 0.5)) : 0.0;
}

void main(void) {
  vec4 commonPosition;
  gl_Position = project_position_to_clipspace(vec3(positions, 0.0), vec3(0.0), vec3(0.0), commonPosition);
  v_tex = texCoords;
}
`;

/** Mirrors colourTexel (lift-colour.ts) exactly; the browser smoke compares the two. */
const FS = `#version 300 es
#define SHADER_NAME lift-map-fs
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D u_values;
uniform usampler2D u_flags;
uniform sampler2D u_ramp;
uniform highp sampler2D u_cloudTiers;
uniform usampler2D u_cloudBases;
in vec2 v_tex;
out vec4 fragColor;

vec4 rgba(vec4 c) { return c / 255.0; }

// colourCloud (lift-colour.ts): sampleCloud's blend of the prepared planes, then the tier, stipple and hatch.
vec4 cloudColour() {
  ivec2 size = textureSize(u_cloudTiers, 0);
  vec2 p = v_tex - 0.5;
  ivec2 i0 = ivec2(floor(p));
  vec2 f = fract(p);
  vec4 t = vec4(0.0);
  vec2 b = vec2(0.0);
  for (int corner = 0; corner < 4; corner++) {
    ivec2 d = ivec2(corner & 1, corner >> 1);
    float w = (d.x == 1 ? f.x : 1.0 - f.x) * (d.y == 1 ? f.y : 1.0 - f.y);
    if (w == 0.0) continue;
    ivec2 at = clamp(i0 + d, ivec2(0), size - 1);
    t += w * texelFetch(u_cloudTiers, at, 0);
    b += w * vec2(texelFetch(u_cloudBases, at, 0).rg);
  }
  bool cumulus = t.x >= 0.5, maybe = !cumulus && t.y >= 0.5;
  ivec2 q = ivec2(floor(gl_FragCoord.xy / liftMap.pixelRatio));
  if (!cumulus && !maybe) return vec4(0.0);
  if (t.w >= 0.5 && (q.x + q.y) % 5 < 1) return rgba(vec4(${CLOUD_HILLS_LINE.join(', ')}));
  float base = cumulus ? b.x : b.y;
  if (cumulus && t.z >= 0.5 * t.x && ((q.x / 11 + q.y / 11) & 1) == 0 && q.x % 11 < 2 && q.y % 11 < 2)
    return rgba(base >= ${CLOUD_STIPPLE_LIGHT_M.toFixed(1)} ? vec4(${CLOUD_DOT_LIGHT.join(', ')}) : vec4(${CLOUD_DOT_DARK.join(', ')}));
  float r = clamp((base - liftMap.rampLow) / liftMap.rampSpan, 0.0, 1.0);
  vec3 c = texture(u_ramp, vec2(r * ${(STOP_RAMP_SIZE - 1).toFixed(1)} / ${STOP_RAMP_SIZE.toFixed(1)} + 0.5 / ${STOP_RAMP_SIZE.toFixed(1)}, 0.5)).rgb;
  return vec4(c, (cumulus ? ${CLOUD_ALPHA[0].toFixed(1)} : ${CLOUD_ALPHA[1].toFixed(1)}) / 255.0);
}

// hatchLine (lift-colour.ts) at this fragment's CSS pixel.
bool hatchLine() {
  ivec2 q = ivec2(floor(gl_FragCoord.xy / liftMap.pixelRatio));
  return ((q.x + q.y) & 7) < 2 || ((q.x - q.y) & 7) < 2;
}

// texelLines (lift-colour.ts).
float texelLines(uint flag) {
  float share = float((flag >> ${STAR_HAZARD_SHIFT}u) & 15u) / 15.0;
  return share > 0.0 ? max(0.5, min(1.0, share / 0.5)) : 0.0;
}

void main(void) {
  if (liftMap.cloudTiers > 0.5) {
    vec4 cloud = cloudColour();
    if (cloud.a <= 0.0) discard;
    fragColor = vec4(cloud.rgb, cloud.a * liftMap.opacity);
    return;
  }
  ivec2 size = textureSize(u_values, 0);
  bool zeroNoLift = liftMap.zeroNoLift > 0.5;
  vec2 p = v_tex - 0.5;
  ivec2 i0 = ivec2(floor(p));
  vec2 f = fract(p);
  float value = 0.0, noLiftWeight = 0.0, validWeight = 0.0, lines = 0.0, share = 0.0;
  bool gap = false, hazard = liftMap.hazardShare > 0.5;
  int nearest = (f.x > 0.5 ? 1 : 0) | (f.y > 0.5 ? 2 : 0);
  uint nearStatus = 0u;
  ivec2 nearAt = i0;
  for (int corner = 0; corner < 4; corner++) {
    ivec2 d = ivec2(corner & 1, corner >> 1);
    ivec2 at = clamp(i0 + d, ivec2(0), size - 1);
    uint flag = texelFetch(u_flags, at, 0).r, status = flag & 3u;
    float w = (d.x == 1 ? f.x : 1.0 - f.x) * (d.y == 1 ? f.y : 1.0 - f.y);
    if (corner == nearest) { nearStatus = status; nearAt = at; }
    if (w == 0.0) continue;
    if (status >= 2u) { gap = true; continue; }
    float texel = float(texelFetch(u_values, at, 0).r) - liftMap.valueOffset;
    if (status == 1u) {
      noLiftWeight += w;
      if (hazard) continue;
      if (zeroNoLift) texel = 0.0;
    } else if (hazard) { validWeight += w; lines += w * texelLines(flag); }
    value += w * texel;
  }
  if (!gap && validWeight > 0.0) { value /= validWeight; share = lines / validWeight; }
  if (!gap && liftMap.nearestStatus > 0.5 && noLiftWeight > 0.0) {
    if (!hazard) value = nearStatus == 1u && zeroNoLift ? 0.0 : float(texelFetch(u_values, nearAt, 0).r) - liftMap.valueOffset;
    noLiftWeight = nearStatus == 1u ? 1.0 : 0.0;
  }
  if (gap) {
    ivec2 n = clamp(ivec2(floor(v_tex)), ivec2(0), size - 1);
    uint flag = texelFetch(u_flags, n, 0).r, status = flag & 3u;
    if (status >= 2u) discard;
    share = hazard && status == 0u ? texelLines(flag) : 0.0;
    bool noLiftNearest = status == 1u;
    value = noLiftNearest && zeroNoLift ? 0.0 : float(texelFetch(u_values, n, 0).r) - liftMap.valueOffset;
    noLiftWeight = noLiftNearest ? 1.0 : 0.0;
  }
  if ((zeroNoLift || liftMap.clearNoLift > 0.5) && noLiftWeight > 0.5) {
    float a = liftMap.hazardShare > 0.5 && !hatchLine() ? liftMap.noLift.a * ${HATCH_WASH.toFixed(2)} : liftMap.noLift.a;
    if (a > 0.0) { fragColor = vec4(liftMap.noLift.rgb, a * liftMap.opacity); return; }
    discard;
  }
  if (liftMap.hideNonPositive > 0.5 && value <= 0.0) discard;
  float t = clamp((value - liftMap.rampLow) / liftMap.rampSpan, 0.0, 1.0);
  vec4 c = texture(u_ramp, vec2(t * ${(STOP_RAMP_SIZE - 1).toFixed(1)} / ${STOP_RAMP_SIZE.toFixed(1)} + 0.5 / ${STOP_RAMP_SIZE.toFixed(1)}, 0.5));
  if (share > 0.0 && hatchLine()) {
    // The hatch line over the band, straight alpha.
    float veil = liftMap.noLift.a * share, total = veil + c.a * (1.0 - veil);
    fragColor = vec4((liftMap.noLift.rgb * veil + c.rgb * c.a * (1.0 - veil)) / total, total * liftMap.opacity);
    return;
  }
  if (c.a <= 0.0) discard;
  fragColor = vec4(c.rgb, c.a * liftMap.opacity);
}
`;

interface LiftMapState {
  model?: Model;
  geometryKey?: string;
  grid?: Grid;
  values?: Texture;
  flags?: Texture;
  ramp?: Texture;
  cloudTiers?: Texture;
  cloudBases?: Texture;
  uploaded?: { serial: number; values: Uint16Array };
  rampSerial?: number;
  drawnSerial?: number;
  failedSerial?: number;
  uniforms: LiftUniforms;
  bindings?: { u_values: Texture; u_flags: Texture; u_ramp: Texture; u_cloudTiers: Texture; u_cloudBases: Texture };
}

/**
 * Draws one layer of a numeric mosaic on the map: values and flags as integer textures, coloured
 * in the fragment shader by a ramp and the picture's value rule. A theme, opacity or MSL/AGL
 * change touches no network.
 */
export class LiftMapLayer extends Layer<LiftMapLayerProps> {
  static override layerName = 'LiftMapLayer';
  static override defaultProps = {
    mosaic: { type: 'object', value: null, compare: false },
    mosaicSerial: { type: 'number', value: 0 },
    picture: { type: 'object', value: null, compare: 1 },
    ramp: { type: 'object', value: new Uint8Array(STOP_RAMP_SIZE * 4), compare: false },
    rampSerial: { type: 'number', value: 0 },
    opacity: { type: 'number', value: 1 },
    grid: { type: 'object', value: null, compare: false },
    onDrawn: { type: 'function', value: undefined, compare: false },
    onFailed: { type: 'function', value: undefined, compare: false },
    // Layer parameters, not Model ones: deck.gl replaces a Model's parameters with the layer's on each draw.
    parameters: {
      depthWriteEnabled: false, depthCompare: 'always', cullMode: 'none', blend: true,
      blendColorSrcFactor: 'src-alpha', blendColorDstFactor: 'one-minus-src-alpha',
      blendAlphaSrcFactor: 'one', blendAlphaDstFactor: 'one-minus-src-alpha',
      blendColorOperation: 'add', blendAlphaOperation: 'add'
    }
  };

  declare state: Layer['state'] & LiftMapState;

  override getShaders() {
    return super.getShaders({ vs: VS, fs: FS, modules: [project32, liftMapModule] });
  }

  override initializeState(): void {
    this.state = { uniforms: { noLift: [0, 0, 0, 0], zeroNoLift: 0, clearNoLift: 0, hideNonPositive: 0, valueOffset: 0, rampLow: 0, rampSpan: 1, opacity: 1, hazardShare: 0, nearestStatus: 0, pixelRatio: 1, cloudTiers: 0 } };
  }

  override updateState(params: UpdateParameters<Layer<LiftMapLayerProps>>): void {
    super.updateState(params);
    const { mosaic, picture, grid } = params.props;
    if (!mosaic || !picture || !grid || !mosaic.width || !mosaic.height) { this.destroyResources(); return; }
    const key = geometryKey(mosaic);
    if (this.state.geometryKey !== key || this.state.grid !== grid || !this.state.model) this.buildModel(liftGeometry(mosaic, grid), grid);
    const { uploaded } = this.state, { mosaicSerial } = params.props;
    if (!uploaded || uploaded.serial !== mosaicSerial || uploaded.values !== picture.values || !this.state.values) this.uploadPicture(picture, mosaicSerial);
    if (this.state.rampSerial !== params.props.rampSerial || !this.state.ramp) this.uploadRamp(params.props.ramp, params.props.rampSerial);
  }

  override finalizeState(context: LayerContext): void {
    this.destroyResources();
    super.finalizeState(context);
  }

  override draw(): void {
    const { model, values, flags, ramp, cloudTiers, cloudBases, uploaded } = this.state, picture = this.props.picture;
    if (!model || !values || !flags || !ramp || !cloudTiers || !cloudBases || !uploaded || !picture) return;
    const [r, g, b, a] = picture.noLift, uniforms = this.state.uniforms;
    uniforms.noLift[0] = r / 255; uniforms.noLift[1] = g / 255; uniforms.noLift[2] = b / 255; uniforms.noLift[3] = a / 255;
    uniforms.zeroNoLift = picture.zeroNoLift ? 1 : 0; uniforms.clearNoLift = picture.clearNoLift ? 1 : 0; uniforms.hideNonPositive = picture.hideNonPositive ? 1 : 0;
    uniforms.valueOffset = picture.offset; uniforms.rampLow = picture.rampLow; uniforms.rampSpan = picture.rampSpan; uniforms.opacity = this.props.opacity;
    uniforms.hazardShare = picture.hazardShare ? 1 : 0; uniforms.nearestStatus = picture.nearestStatus ? 1 : 0; uniforms.cloudTiers = picture.cloud ? 1 : 0;
    const canvas = this.context.device.getDefaultCanvasContext();
    uniforms.pixelRatio = Math.max(1, canvas.getDrawingBufferSize()[0] / Math.max(1, canvas.getCSSSize()[0]));
    model.setBindings(this.state.bindings ??= { u_values: values, u_flags: flags, u_ramp: ramp, u_cloudTiers: cloudTiers, u_cloudBases: cloudBases });
    model.shaderInputs.setProps({ liftMap: uniforms });
    // A pipeline that failed to link, or is still compiling, draws nothing: report only real draws.
    if (!model.draw(this.context.renderPass)) {
      if (model.pipeline.isErrored && this.state.failedSerial !== uploaded.serial) {
        this.state.failedSerial = uploaded.serial;
        this.props.onFailed?.();
      }
      return;
    }
    if (this.state.drawnSerial !== uploaded.serial) {
      this.state.drawnSerial = uploaded.serial;
      this.props.onDrawn?.(uploaded.serial);
    }
  }

  private buildModel(geometry: LiftGeometry, grid: Grid): void {
    const mesh = new Geometry({
      topology: 'triangle-list',
      indices: geometry.indices,
      attributes: { positions: { size: 2, value: geometry.positions }, texCoords: { size: 2, value: geometry.texCoords } }
    });
    if (this.state.model) { this.state.model.setGeometry(mesh); this.state.model.setVertexCount(geometry.indices.length); }
    else {
      this.state.model = new Model(this.context.device, {
        ...this.getShaders(),
        id: `${this.props.id}-mesh`,
        bufferLayout: [{ name: 'positions', format: 'float32x2' }, { name: 'texCoords', format: 'float32x2' }],
        geometry: mesh,
        vertexCount: geometry.indices.length,
        disableWarnings: true
      });
    }
    this.state.geometryKey = geometry.key; this.state.grid = grid;
  }

  private texture(current: Texture | undefined, format: 'r16uint' | 'r8uint' | 'rgba8unorm' | 'rg16uint', width: number, height: number, data: Uint16Array | Uint8Array): Texture {
    if (current && current.format === format && current.width === width && current.height === height) { current.copyImageData({ data, width, height }); return current; }
    current?.destroy();
    const texture = this.context.device.createTexture({ format, width, height, mipLevels: 1,
      sampler: { magFilter: 'nearest', minFilter: 'nearest', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' } });
    texture.copyImageData({ data, width, height });
    return texture;
  }

  private uploadPicture(picture: NumericPicture, serial: number): void {
    this.state.bindings = undefined;
    this.state.values = this.texture(this.state.values, 'r16uint', picture.width, picture.height, picture.values);
    this.state.flags = this.texture(this.state.flags, 'r8uint', picture.width, picture.height, picture.flags);
    // Other pictures bind a texel of each, which the shader never reads.
    const cloud = picture.cloud ?? NO_CLOUD;
    this.state.cloudTiers = this.texture(this.state.cloudTiers, 'rgba8unorm', cloud.width, cloud.height, cloud.tiers);
    this.state.cloudBases = this.texture(this.state.cloudBases, 'rg16uint', cloud.width, cloud.height, cloud.bases);
    if (this.state.uploaded?.serial !== serial) this.state.drawnSerial = undefined;
    this.state.uploaded = { serial, values: picture.values };
  }

  private uploadRamp(ramp: Uint8Array, serial: number): void {
    if (!this.state.ramp) this.state.bindings = undefined;
    if (!this.state.ramp) this.state.ramp = this.context.device.createTexture({ format: 'rgba8unorm', width: STOP_RAMP_SIZE, height: 1, mipLevels: 1,
      sampler: { magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' } });
    this.state.ramp.copyImageData({ data: ramp, width: STOP_RAMP_SIZE, height: 1 });
    this.state.rampSerial = serial;
  }

  private destroyResources(): void {
    // luma's Model.destroy leaves its vertex array.
    this.state.model?.vertexArray.destroy(); this.state.model?.destroy();
    this.state.values?.destroy(); this.state.flags?.destroy(); this.state.ramp?.destroy(); this.state.cloudTiers?.destroy(); this.state.cloudBases?.destroy();
    this.state.model = undefined; this.state.values = undefined; this.state.flags = undefined; this.state.ramp = undefined; this.state.cloudTiers = undefined; this.state.cloudBases = undefined;
    this.state.geometryKey = undefined; this.state.grid = undefined; this.state.uploaded = undefined; this.state.rampSerial = undefined; this.state.bindings = undefined;
  }
}
