import { Layer, LayerExtension, type LayerContext } from '@deck.gl/core';
import type { Texture } from '@luma.gl/core';
import type { CustomLayerInterface, Map, MapSourceDataEvent } from 'maplibre-gl';
import { metresPerPixel, worldY } from '../map/mercator';

const SIZE = 256;
const ID = 'av-wind-ground';

// MapLibre's mesh uses the centre latitude for vertical scale across the view.
// The height texture starts at the south edge and already includes the display exaggeration.
const ground = {
  name: 'windGround',
  vs: `uniform highp sampler2D u_ground;
layout(std140) uniform windGroundUniforms {
  vec4 bounds;
  float units;
} windGround;

vec4 windDrape(vec4 point, vec2 anchor, float bias) {
  vec2 uv = (anchor + (project.commonOrigin.xy - windGround.bounds.xy)) * windGround.bounds.zw;
  vec4 sampleHeight = texture(u_ground, uv);
  if (windGround.units == 0.0 || sampleHeight.a < 0.999 || any(notEqual(uv, clamp(uv, 0.0, 1.0)))) {
    return vec4(0.0, 0.0, -2.0, -1.0);
  }
  point.z = sampleHeight.r * windGround.units;
  vec4 clip = project_common_position_to_clipspace(point);
  // Let the stroke straddle a slope without moving its anchor on screen.
  clip.z -= bias * project.devicePixelRatio / project.viewportSize.y;
  return clip;
}
`,
  uniformTypes: { bounds: 'vec4<f32>', units: 'f32' },
  getUniforms: (props: object) => props
};

// Billboard text stays upright. Give each glyph corner the depth of the horizontal
// plane through its anchor, otherwise the ground cuts off the lower half at pitch.
const labelDepth = `
  vec3 ndc = gl_Position.xyz / gl_Position.w;
  vec4 x = project.viewProjectionMatrix[0], y = project.viewProjectionMatrix[1];
  vec3 plane = cross(x.xyz - x.w * ndc, y.xyz - y.w * ndc);
  gl_Position.z -= dot(project_pixel_size_to_clipspace(size.xy), plane.xy) / plane.z;
`;

class Drape extends LayerExtension<WindTerrain> {
  static override extensionName = 'Drape';
  override getShaders(this: Layer) {
    const icon = 'iconAtlas' in this.props;
    return {
      modules: [ground],
      inject: {
        ...('billboard' in this.props && this.props.billboard === true && { 'vs:DECKGL_FILTER_SIZE': labelDepth }),
        'vs:DECKGL_FILTER_GL_POSITION': icon
          ? 'position = windDrape(geometry.position, project_position(geometry.worldPosition.xy), 0.25);'
          : 'position = windDrape(geometry.position, geometry.position.xy, 0.06);'
      }
    };
  }

  override draw(this: Layer, _: unknown, { opts }: Drape): void {
    this.setShaderModuleProps({ windGround: opts.uniforms });
  }
}

/** One height pass for all the wind layers, in the map's WebGL context. */
export class WindTerrain extends Layer<{ beforeId?: string }> {
  static override layerName = 'WindTerrain';
  declare state: Layer['state'] & { texture?: Texture };
  readonly extension = new Drape(this);
  private bounds = [0, 0, 0, 0];
  private units = 0;
  private dirty = true;
  private readonly invalidate = () => { this.dirty = true; };
  private readonly tile = (event: MapSourceDataEvent) => {
    if (event.sourceId === this.map.getTerrain()?.source) this.invalidate();
  };

  constructor(private readonly map: Map, private readonly failed: () => void, beforeId?: string) {
    super({ id: ID, beforeId });
    map.addLayer({ id: ID, type: 'custom', renderingMode: '3d', prerender: this.prepare, render() {} });
    map.on('move', this.invalidate);
    map.on('resize', this.invalidate);
    map.on('sourcedata', this.tile);
  }

  private readonly prepare: NonNullable<CustomLayerInterface['prerender']> = (gl, { renderTerrainHeightMap }) => {
    if (!this.dirty || !this.state?.texture) return;
    this.dirty = false;
    if (!renderTerrainHeightMap || !(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))) return this.failed();
    const view = this.map.getBounds();
    const west = (view.getWest() + 180) / 360, east = (view.getEast() + 180) / 360;
    const north = worldY(view.getNorth(), 1), south = worldY(view.getSouth(), 1);
    if (east <= west || south <= north) return this.failed();
    try {
      renderTerrainHeightMap({
        texture: this.state.texture.handle as WebGLTexture, width: SIZE, height: SIZE,
        bounds: [west, north, east, south]
      });
      this.bounds = [west * 512, (1 - south) * 512, 1 / (512 * (east - west)), 1 / (512 * (south - north))];
      this.units = 1 / metresPerPixel(this.map.getCenter().lat, 0);
    } catch { this.failed(); }
  };

  // Deck can draw its previous layer list for one last frame after setProps.
  // Deck releases the texture after the last draw.
  override initializeState({ device }: LayerContext): void {
    this.state.texture = device.createTexture({
      format: 'rgba16float', width: SIZE, height: SIZE, mipLevels: 1,
      sampler: { magFilter: 'linear', minFilter: 'linear' }
    });
    this.map.triggerRepaint();
  }

  get uniforms() {
    return { u_ground: this.state.texture, bounds: this.bounds, units: this.units };
  }

  override finalizeState(context: LayerContext): void {
    this.state.texture?.destroy();
    super.finalizeState(context);
  }

  destroy(): void {
    this.map.off('move', this.invalidate);
    this.map.off('resize', this.invalidate);
    this.map.off('sourcedata', this.tile);
    if (this.map.getLayer(ID)) this.map.removeLayer(ID);
    this.units = 0;
    this.dirty = false;
  }
}
