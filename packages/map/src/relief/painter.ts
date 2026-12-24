/** Paints the view from the side: sky, land, sheets of cloud, single clouds, and everything of flat colour the host adds. */
import { clamp, mix, soft } from '@av/sky/math';
import { DEG, type Pose } from './camera.ts';
import type { Corners } from './flat.ts';
import { lens, lookFrom, startChip, times, type Chip, type Mat4, type Program, type Vec3 } from './gl.ts';
import { moodOf, scaled, type Mood } from './mood.ts';
import type { Moment, Puff, ReliefScene } from './scene.ts';
import { SHADERS } from './shaders.ts';
import { FIELD_N, FINE, LIGHT_N, TALL, WIDE, type World } from './world.ts';

/** One picture. */
export interface Picture {
  readonly scene: ReliefScene;
  readonly world: World;
  readonly pose: Pose;
  readonly w: number;
  readonly h: number;
}
/** What every program needs to know of it. */
interface Shared {
  readonly camera: Mat4;
  readonly eye: Vec3;
  readonly air: Vec3;
  /** Kilometres after which the air has swallowed everything. */
  readonly far: number;
}
/** A square of ground: its corners, its picture, its light and the heights that lie over it. */
interface Land {
  readonly corners: WebGLBuffer;
  order: { readonly buffer: WebGLBuffer; readonly count: number } | null;
  readonly base: WebGLTexture;
  readonly light: WebGLTexture;
  readonly heights: WebGLTexture;
}

/** The eye above the sea, m. */
const heightOf = ([, y]: Vec3): number => (y / TALL) * 1000;
/** Base and middle of a layer, seen from outside. */
const SHEET_KM = 60;
/** Clouds higher than this are thin, m. */
const HIGH_M = 3400;
/** Where each kind of cloud lies in their picture: left, foot, right, top. */
const SPRITES: readonly (readonly [number, number, number, number])[] = [
  [0, 0.5, 0.195, 0],
  [0.195, 0.5, 0.39, 0],
  [0.39, 0.5, 0.586, 0],
  [0.586, 0.5, 0.78, 0],
  [0, 1, 0.234, 0.5]
];
const TOWER = 4;
/** Two triangles over a cloud: how far to the side and up each corner is. */
const QUAD = [
  [-1, 0],
  [1, 0],
  [-1, 1],
  [-1, 1],
  [1, 0],
  [1, 1]
] as const;
/** Numbers for each corner of flat colour, and of a cloud. */
const FLAT_SIZE = 7;
const PUFF_SIZE = 6;

/** How far one sees: all the way from launch, but not out of a cloud. */
function sightOf(moment: Moment, { eye, standing, zoom }: Pose): number {
  const { deck } = moment;
  if (!standing) return 34 + zoom * 0.7;
  const height = heightOf(eye);
  const inCloud = deck !== null && deck.cover > 0.6 && height > deck.base && height < deck.top + 60;
  return inCloud ? 1.1 : 46;
}

export class Painter {
  private readonly chip: Chip;
  private readonly programs: Readonly<Record<keyof typeof SHADERS, Program>>;
  private readonly fine: Land;
  private readonly wide: Land;
  /** Corners that are new in every picture, and the whole screen. */
  private readonly any: WebGLBuffer;
  private readonly screen: WebGLBuffer;
  private readonly shape: WebGLTexture;
  private readonly clouds: WebGLTexture;
  /** What is on the chip already, by what it was made from. */
  private readonly made = new Map<string, unknown>();

  /** null where the phone has no WebGL. */
  static start(canvas: HTMLCanvasElement): Painter | null {
    const chip = startChip(canvas);
    return chip && new Painter(chip);
  }
  private constructor(chip: Chip) {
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
      light: chip.texture(),
      heights: chip.texture()
    });
    this.fine = land();
    this.wide = land();
    this.any = chip.buffer();
    this.screen = chip.buffer(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]));
    this.shape = chip.texture();
    this.clouds = chip.texture();
    /* no lines on the slopes out there */
    chip.cells(this.wide.heights, 1, 1, new Uint8Array([255, 255, 255]), true);
  }
  /** The picture all clouds are cut from. */
  setClouds(picture: TexImageSource): void {
    const { gl } = this.chip;
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    this.chip.picture(this.clouds, picture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  }

  /** Paints everything but what the host adds, and answers how a point gets on the screen. */
  paint(picture: Picture): Shared {
    const { scene, world, pose, w, h } = picture;
    this.prepare(scene, world);
    const mood = moodOf(scene.moment);
    const { gl } = this.chip;
    const shared: Shared = {
      camera: times(lens(pose.tan, w / h, pose.standing ? 0.02 : 0.05, 130), lookFrom(pose.axes, pose.eye)),
      eye: pose.eye,
      air: mood.air,
      far: sightOf(scene.moment, pose)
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
  /** Triangles of flat colour, hidden behind the land or `over` it. */
  flat(corners: Corners, shared: Shared, over: boolean): void {
    if (!corners.length) return;
    const { gl } = this.chip;
    const { flat } = this.programs;
    if (over) gl.disable(gl.DEPTH_TEST);
    flat.use();
    flat.set({ ...shared });
    flat.bind(this.chip.fill(this.any, new Float32Array(corners), true));
    gl.drawArrays(gl.TRIANGLES, 0, corners.length / FLAT_SIZE);
    flat.free();
    gl.enable(gl.DEPTH_TEST);
  }

  private once(name: string, from: unknown, make: () => void): void {
    if (this.made.get(name) === from) return;
    this.made.set(name, from);
    make();
  }
  /** Builds only what changed: the shape of the land, its picture, its light. */
  private prepare(scene: ReliefScene, world: World): void {
    const { chip, fine, wide } = this;
    const isNew = this.made.get('land') !== world;
    this.once('land', world, () => {
      const [near, far] = [world.fine(), world.wide()];
      chip.fill(fine.corners, near.corners);
      chip.fill(wide.corners, far.corners);
      fine.order ??= chip.index(near.order);
      wide.order = chip.index(far.order);
      chip.cells(this.shape, LIGHT_N, LIGHT_N, world.shape());
    });
    if (isNew) {
      this.made.delete('look');
      this.made.delete('hour');
    }
    this.once('look', scene.look, () => {
      chip.picture(fine.base, scene.paint(world.box(FINE), 1024), true);
      chip.picture(wide.base, scene.paint(world.box(WIDE), 512));
    });
    this.once('hour', scene.hour, () => {
      const { sun } = scene.moment;
      const heights = world.field((x, y) => scene.moment.heights(x, y));
      chip.cells(fine.light, LIGHT_N, LIGHT_N, world.light(FINE, sun), true);
      chip.cells(wide.light, LIGHT_N, LIGHT_N, world.light(WIDE, sun), true);
      chip.cells(fine.heights, FIELD_N, FIELD_N, heights, true);
    });
  }
  private sky({ scene, pose, w, h }: Picture, mood: Mood): void {
    const { gl } = this.chip;
    const { sky } = this.programs;
    const above = scene.moment.sun.height / DEG;
    const from = scene.moment.sun.from / DEG;
    sky.use();
    sky.bind(this.screen);
    sky.set({
      right: pose.axes.x,
      up: pose.axes.y,
      back: pose.axes.z,
      sun: [Math.sin(from) * Math.cos(above), Math.sin(above), -Math.cos(from) * Math.cos(above)],
      low: mood.air,
      high: mood.high,
      glow: mood.glow,
      lens: [(pose.tan * w) / h, pose.tan]
    });
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    sky.free();
  }
  private ground({ photo, moment }: ReliefScene, shared: Shared, mood: Mood): void {
    const { gl } = this.chip;
    const { ground } = this.programs;
    const { lid, deck, wet, lines } = moment;
    ground.use();
    ground.set({
      ...shared,
      /* a photo brings its own light */
      sunlight: photo ? scaled(mood.sun, 0.55) : mood.sun,
      skylight: photo ? scaled(mood.sky, 1.35) : mood.sky,
      tall: TALL,
      wet: wet ? 0.5 : 0,
      lid: lid ? [lid.at / 1000, lid.strength] : [0, 0],
      roof: deck ? [deck.top / 1000, 1 - deck.cover * 0.9] : [0, 1],
      rings: lines
    });
    for (const { corners, order, base, light, heights } of [this.wide, this.fine]) {
      if (!order) continue;
      ground.set({
        base: { texture: base, unit: 0 },
        light: { texture: light, unit: 1 },
        heights: { texture: heights, unit: 2 }
      });
      ground.bind(corners);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, order.buffer);
      gl.drawElements(gl.TRIANGLES, order.count, gl.UNSIGNED_SHORT, 0);
    }
    ground.free();
  }
  /** Fog and closed cloud lie across the valleys; what stands out of them stands out of the picture. */
  private sheets({ scene, world, pose }: Picture, shared: Shared, { lit }: Mood): void {
    const { gl } = this.chip;
    const { sheet } = this.programs;
    const { deck, storm } = scene.moment;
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
    if (deck) {
      const { base, top, cover } = deck;
      const bright: Vec3 = [Math.min(1, lit * 1.02), Math.min(1, lit * 1.03), Math.min(1, lit * 1.06)];
      const shade: Vec3 = [lit * 0.74, lit * 0.79, lit * 0.86];
      const alpha = top > HIGH_M ? 0.5 : 0.9 * clamp(cover * 1.15);
      const rough = 1 - cover;
      if (heightOf(pose.eye) > (base + top) / 2) {
        lay(base, shade, alpha * 0.7, rough);
        lay(mix(base, top, 0.55), bright, alpha * 0.75, rough);
        lay(top, bright, alpha, rough);
      } else {
        lay(top, bright, alpha * 0.4, rough);
        lay(base, shade, alpha * 0.82, rough);
      }
    }
    if (storm !== null) lay(storm, [lit * 0.5, lit * 0.55, lit * 0.63], pose.standing ? 0.9 : 0.42, 0.55);
  }
  /** Single clouds, far ones first. They float at their real base. */
  private puffs({ scene, world, pose }: Picture, shared: Shared, { lit }: Mood): void {
    const { puffs, moment } = scene;
    if (!puffs.length) return;
    const { eye, standing, zoom } = pose;
    const { gl } = this.chip;
    const { cloud } = this.programs;
    const near = standing ? 0.8 : 1.6;
    /* a tower that stands between the eye and the subject would hide it */
    const nearTower = standing ? 3 : zoom * 1.12;
    const lowest = Math.min(...puffs.map(({ z }) => z));
    const isAbove = moment.storm === null && !standing && eye[1] > (lowest / 1000) * TALL + 1.2;
    const corners = puffs
      .map(puff => {
        const at = world.at(...puff.at, puff.z);
        return { puff, at, far: Math.hypot(at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]) };
      })
      .filter(({ puff, far }) => far > (puff.kind === TOWER ? nearTower : near))
      .sort((a, b) => b.far - a.far)
      .flatMap(({ puff, at, far }) =>
        cornersOf(puff, at, pose.axes.x, puff.strength * (isAbove ? 0.62 : 0.94) * soft(near, near * 2.1, far))
      );
    cloud.use();
    cloud.set({ ...shared, picture: { texture: this.clouds, unit: 0 }, tone: [lit, lit, Math.min(1, lit * 1.04)] });
    cloud.bind(this.chip.fill(this.any, new Float32Array(corners), true));
    gl.drawArrays(gl.TRIANGLES, 0, corners.length / PUFF_SIZE);
    cloud.free();
  }
}
/** A cloud that faces the eye, standing on its base. */
function cornersOf({ kind, wide }: Puff, [x, y, z]: Vec3, right: Vec3, alpha: number): number[] {
  const [left, foot, end, top] = SPRITES[kind]!;
  const half = wide * 0.62;
  const height = wide * (kind === TOWER ? 1.25 : 0.72);
  return QUAD.flatMap(([side, up]) => [
    x + right[0] * half * side,
    y + height * up,
    z + right[2] * half * side,
    side < 0 ? left : end,
    up ? top : foot,
    alpha
  ]);
}
