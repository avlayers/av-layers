/** Draws the 3D view: sky, land, cloud layers, single clouds, and the shapes of the host. */
import { clamp, mix, smoothstep } from '@av/air/math';
import { cloudLook, landLight, light3d } from '@av/tokens';
import { asideOf, nearestTower, type Pose, type PictureSize } from './camera.ts';
import { CLOUD_BOXES, CLOUD_SHEET } from './clouds.ts';
import type { Corners } from './flat.ts';
import {
  createGl,
  multiply,
  perspective,
  viewMatrix,
  type GlContext,
  type Mat4,
  type Program,
  type Vec3
} from './gl.ts';
import { lightingOf, scaled, tinted, towardsSun, type Lighting } from './lighting.ts';
import type { Conditions, Layer, Puff, ReliefScene, Shapes } from './scene.ts';
import { MAX_LAYERS, SHADERS } from './shaders.ts';
import { FIELD_N, FINE, LIGHT_N, TALL, WIDE, type World } from './world.ts';

/** One frame. */
interface Picture {
  readonly scene: ReliefScene;
  readonly world: World;
  readonly pose: Pose;
  readonly size: PictureSize;
}
/** Uniforms of every program. */
interface Shared {
  readonly camera: Mat4;
  readonly eye: Vec3;
  readonly air: Vec3;
  /** Beyond this only haze is visible, km. */
  readonly far: number;
}
/** A vertex buffer of static flat shapes and its vertex count. */
interface CachedFlat {
  readonly buffer: WebGLBuffer;
  count: number;
}
/** A square of ground: vertices, picture, the picture over it, light, and the heights above it. */
interface Land {
  readonly corners: WebGLBuffer;
  order: { readonly buffer: WebGLBuffer; readonly count: number } | null;
  readonly base: WebGLTexture;
  readonly tint: WebGLTexture;
  readonly light: WebGLTexture;
  readonly heights: WebGLTexture;
}

/** Height of the camera above the sea, m. */
const heightOf = ([, y]: Vec3): number => (y / TALL) * 1000;
/** Half the side of a layer of cloud, km. */
const SHEET_KM = 60;
/** Higher clouds are thin, m. */
const HIGH_M = 3400;
/** Two triangles for a cloud: offsets of their corners to the side and up. */
const QUAD = [
  [-1, 0],
  [1, 0],
  [-1, 1],
  [-1, 1],
  [1, 0],
  [1, 1]
] as const;
/** Numbers per vertex of a flat shape, and of a cloud. */
const FLAT_SIZE = 7;
const PUFF_SIZE = 6;

/** Sight: unlimited from launch, except in cloud. */
function visibilityOf(conditions: Conditions, { eye, isFromLaunch, zoom }: Pose): number {
  if (!isFromLaunch) return 34 + zoom * 0.7;
  const height = heightOf(eye);
  const isInside = ({ base, top, cover }: Layer): boolean => cover > 0.6 && height > base && height < top + 60;
  return conditions.layers.some(isInside) ? 1.1 : 46;
}

export class Painter {
  private readonly chip: GlContext;
  private readonly programs: Readonly<Record<keyof typeof SHADERS, Program>>;
  private readonly fine: Land;
  private readonly wide: Land;
  /** Vertices that change in every frame, static shapes, and the full screen. */
  private readonly any: WebGLBuffer;
  private readonly flatShapes: CachedFlat;
  private readonly freeShapes: CachedFlat;
  private readonly screen: WebGLBuffer;
  private readonly shape: WebGLTexture;
  private readonly clouds: WebGLTexture;
  /** What the buffers and textures were made from. */
  private readonly made = new Map<string, readonly unknown[]>();

  /** Null without WebGL, and if the device cannot use a shader. */
  static start(canvas: HTMLCanvasElement): Painter | null {
    const chip = createGl(canvas);
    try {
      return chip && new Painter(chip);
    } catch {
      return null;
    }
  }
  private constructor(chip: GlContext) {
    this.chip = chip;
    this.programs = {
      ground: chip.program(SHADERS.ground),
      flat: chip.program(SHADERS.flat),
      sheet: chip.program(SHADERS.sheet),
      cloud: chip.program(SHADERS.cloud),
      sky: chip.program(SHADERS.sky)
    };
    const land = (): Land => ({
      corners: chip.buffer(),
      order: null,
      base: chip.texture(),
      tint: chip.texture(),
      light: chip.texture(),
      heights: chip.texture()
    });
    this.fine = land();
    this.wide = land();
    this.any = chip.buffer();
    this.flatShapes = { buffer: chip.buffer(), count: 0 };
    this.freeShapes = { buffer: chip.buffer(), count: 0 };
    this.screen = chip.buffer(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]));
    this.shape = chip.texture();
    this.clouds = chip.texture();
    /* no lines on distant slopes */
    chip.cells(this.wide.heights, 1, 1, new Uint8Array([255, 255, 255]), true);
  }
  /** The texture of all clouds. */
  setClouds(picture: TexImageSource): void {
    this.chip.picture(this.clouds, picture, { clear: true });
  }

  /** Draws everything except the shapes of the host. Returns the projection. */
  paint(picture: Picture): Shared {
    const { scene, world, pose, size } = picture;
    this.prepare(scene, world);
    const mood = lightingOf(scene.conditions);
    const { gl } = this.chip;
    const shared: Shared = {
      camera: multiply(
        perspective(pose.tan, size.w / size.h, pose.isFromLaunch ? 0.02 : 0.05, 130, asideOf(size)),
        viewMatrix(pose.axes, pose.eye)
      ),
      eye: pose.eye,
      air: mood.air,
      far: visibilityOf(scene.conditions, pose)
    };
    gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.clear(gl.DEPTH_BUFFER_BIT | gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    this.sky(picture, mood);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    this.ground(scene, shared, mood);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    this.sheets(picture, shared, mood);
    this.puffs(picture, shared, mood);
    return shared;
  }
  /** Uploads static flat shapes, freeing a buffer when its new list is empty. */
  setShapes({ flat, free }: Shapes): void {
    this.uploadFlat(this.flatShapes, flat);
    this.uploadFlat(this.freeShapes, free);
  }
  /** Flat shapes that change per frame, hidden by the land or `over` it. */
  flat(corners: Corners, shared: Shared, over: boolean): void {
    if (!corners.length) return;
    this.drawFlat(this.chip.fill(this.any, new Float32Array(corners), true), corners.length / FLAT_SIZE, shared, over);
  }
  /** Draws the static flat shapes from the last `setShapes`. */
  drawShapes(shared: Shared): void {
    this.drawFlat(this.flatShapes.buffer, this.flatShapes.count, shared, false);
    this.drawFlat(this.freeShapes.buffer, this.freeShapes.count, shared, true);
  }
  private uploadFlat(target: CachedFlat, corners: Corners): void {
    const count = corners.length / FLAT_SIZE;
    if (count || target.count) this.chip.fill(target.buffer, new Float32Array(corners));
    target.count = count;
  }
  private drawFlat(buffer: WebGLBuffer, count: number, shared: Shared, over: boolean): void {
    if (!count) return;
    const { gl } = this.chip;
    const { flat } = this.programs;
    if (over) gl.disable(gl.DEPTH_TEST);
    flat.use();
    flat.set({ ...shared });
    flat.bind(buffer);
    gl.drawArrays(gl.TRIANGLES, 0, count);
    flat.free();
    gl.enable(gl.DEPTH_TEST);
  }

  private once(name: string, from: readonly unknown[], make: () => void): void {
    const before = this.made.get(name);
    if (before && from.every((one, i) => one === before[i])) return;
    this.made.set(name, from);
    make();
  }
  /** Uploads what changed: the shape of the land, its picture, its light. */
  private prepare(scene: ReliefScene, world: World): void {
    const { chip, fine, wide } = this;
    this.once('land', [world], () => {
      const [near, far] = [world.fine(), world.wide()];
      chip.fill(fine.corners, near.corners);
      chip.fill(wide.corners, far.corners);
      fine.order ??= chip.index(near.order);
      wide.order = chip.index(far.order, wide.order?.buffer);
      chip.cells(this.shape, LIGHT_N, LIGHT_N, world.shape());
    });
    this.once('look', [world, ...scene.look], () => {
      chip.picture(fine.base, scene.paint(world.box(FINE), 1024), { far: true });
      chip.picture(wide.base, scene.paint(world.box(WIDE), 512));
    });
    this.once('tint', [world, ...scene.tint.key], () => {
      for (const part of ['fine', 'wide'] as const)
        chip.picture(this[part].tint, scene.tint.paint(part), { far: true, clear: true });
    });
    this.once('light', [world, ...scene.light], () => {
      const { sun } = scene.conditions;
      const heights = world.field((x, y) => scene.conditions.heights(x, y));
      chip.cells(fine.light, LIGHT_N, LIGHT_N, world.light(FINE, sun), true);
      chip.cells(wide.light, LIGHT_N, LIGHT_N, world.light(WIDE, sun), true);
      chip.cells(fine.heights, FIELD_N, FIELD_N, heights, true);
    });
  }
  private sky({ scene, pose, size }: Picture, mood: Lighting): void {
    const { gl } = this.chip;
    const { sky } = this.programs;
    sky.use();
    sky.bind(this.screen);
    sky.set({
      right: pose.axes.x,
      up: pose.axes.y,
      back: pose.axes.z,
      sun: towardsSun(scene.conditions.sun),
      low: mood.air,
      high: mood.high,
      glow: mood.glow,
      lens: [(pose.tan * size.w) / size.h, pose.tan, asideOf(size)]
    });
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    sky.free();
  }
  private ground({ photo, conditions, tint: over }: ReliefScene, shared: Shared, mood: Lighting): void {
    const { gl } = this.chip;
    const { ground } = this.programs;
    const { inversion, layers, isRaining, lines } = conditions;
    /* top of each layer, km, and the share of the sunlight that is left below it */
    const roofs = Array.from({ length: MAX_LAYERS }, (_, i) => {
      const layer = layers[i];
      return layer ? ([layer.top / 1000, 1 - layer.cover * 0.9] as const) : ([0, 1] as const);
    });
    ground.use();
    ground.set({
      ...shared,
      sunlight: photo ? scaled(mood.sun, landLight.photo.sun) : mood.sun,
      skylight: photo ? scaled(mood.sky, landLight.photo.sky) : mood.sky,
      tall: TALL,
      wet: isRaining ? landLight.wet : 0,
      lid: inversion ? [inversion.at / 1000, inversion.strength] : [0, 0],
      roofs: { pairs: roofs },
      rings: lines,
      filter: over.multiplies ? 1 : 0
    });
    for (const { corners, order, base, tint, light, heights } of [this.wide, this.fine]) {
      if (!order) continue;
      ground.set({
        base: { texture: base, unit: 0 },
        light: { texture: light, unit: 1 },
        heights: { texture: heights, unit: 2 },
        tint: { texture: tint, unit: 3 }
      });
      ground.bind(corners);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, order.buffer);
      gl.drawElements(gl.TRIANGLES, order.count, gl.UNSIGNED_SHORT, 0);
    }
    ground.free();
  }
  /** Fog and closed layers across the valleys. */
  private sheets({ scene, world, pose }: Picture, shared: Shared, { lit }: Lighting): void {
    const { gl } = this.chip;
    const { sheet } = this.programs;
    const { layers, storm } = scene.conditions;
    const { layer: look } = light3d;
    const lay = (z: number, color: Vec3, alpha: number, rough: number): void => {
      const y = (z / 1000) * TALL;
      const [a, b] = [-SHEET_KM, SHEET_KM];
      sheet.use();
      sheet.set({
        ...shared,
        land: { texture: this.shape, unit: 0 },
        color,
        alpha,
        rough,
        drift: scene.t * 0.15,
        tall: TALL,
        reach: world.half
      });
      sheet.bind(this.chip.fill(this.any, new Float32Array([a, y, a, b, y, a, a, y, b, b, y, b]), true));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      sheet.free();
    };
    const eye = heightOf(pose.eye);
    const away = ({ base, top }: Layer): number => Math.abs((base + top) / 2 - eye);
    /* the farthest one first */
    for (const { base, top, cover } of layers.toSorted((a, b) => away(b) - away(a))) {
      const bright = tinted(look.top, lit);
      const shade = tinted(look.base, lit);
      const alpha = top > HIGH_M ? cloudLook.high : cloudLook.closed * clamp(cover * 1.15);
      const rough = 1 - cover;
      if (eye > (base + top) / 2) {
        lay(base, shade, alpha * 0.7, rough);
        lay(mix(base, top, 0.55), bright, alpha * 0.75, rough);
        lay(top, bright, alpha, rough);
      } else {
        lay(top, bright, alpha * 0.4, rough);
        lay(base, shade, alpha * 0.82, rough);
      }
    }
    if (storm === null) return;
    lay(storm, tinted(look.storm, lit), cloudLook.storm[pose.isFromLaunch ? 'launch' : 'outside'], 0.55);
  }
  /** Single clouds at their base, distant ones first. */
  private puffs({ scene, world, pose }: Picture, shared: Shared, { lit }: Lighting): void {
    const { puffs, conditions } = scene;
    if (!puffs.length) return;
    const { eye, isFromLaunch } = pose;
    const { gl } = this.chip;
    const { cloud } = this.programs;
    const near = isFromLaunch ? 0.8 : 1.6;
    const nearTower = nearestTower(pose);
    const lowest = Math.min(...puffs.map(({ z }) => z));
    const isAbove = conditions.storm === null && !isFromLaunch && eye[1] > (lowest / 1000) * TALL + 1.2;
    const corners = puffs
      .map(puff => {
        const at = world.toPoint(...puff.at, puff.z);
        return { puff, at, far: Math.hypot(at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]) };
      })
      .filter(({ puff, far }) => far > (puff.kind === 'tower' ? nearTower : near))
      .sort((a, b) => b.far - a.far)
      .flatMap(({ puff, at, far }) => {
        const opacity = cloudLook.puff[isAbove ? 'above' : 'beside'] * smoothstep(near, near * 2.1, far);
        return cornersOf(puff, at, pose.axes.x, puff.strength * opacity);
      });
    cloud.use();
    cloud.set({ ...shared, picture: { texture: this.clouds, unit: 0 }, tone: tinted(light3d.cloud, lit) });
    cloud.bind(this.chip.fill(this.any, new Float32Array(corners), true));
    gl.drawArrays(gl.TRIANGLES, 0, corners.length / PUFF_SIZE);
    cloud.free();
  }
}
/** A cloud that faces the camera, with its base at its place. */
function cornersOf({ kind, wide }: Puff, [x, y, z]: Vec3, right: Vec3, alpha: number): number[] {
  const box = CLOUD_BOXES[kind];
  const [left, end] = [box.x / CLOUD_SHEET.w, (box.x + box.w) / CLOUD_SHEET.w];
  const [top, foot] = [box.y / CLOUD_SHEET.h, (box.y + box.h) / CLOUD_SHEET.h];
  const half = wide * 0.62;
  const height = wide * (kind === 'tower' ? 1.25 : 0.72);
  const lowest = y - height * (CLOUD_SHEET.foot / box.h);
  return QUAD.flatMap(([side, up]) => [
    x + right[0] * half * side,
    lowest + height * up,
    z + right[2] * half * side,
    side < 0 ? left : end,
    up ? top : foot,
    alpha
  ]);
}
