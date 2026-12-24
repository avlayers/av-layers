/**
 * The mountains from the side, lit by the sun of the hour. One finger turns, two fingers zoom and move, a tap asks what it is like there.
 * What stands on the land comes from the host as a scene; this file owns the camera, the fingers and the order of drawing.
 */
import type { Pos, Relief } from '@av/pilot';
import { metresPerUnit } from '@av/pilot';
import type { View } from '../camera.ts';
import {
  axes,
  lens,
  lookFrom,
  project,
  startChip,
  times,
  type Axes,
  type Chip,
  type Mat4,
  type Program,
  type Vec3
} from './gl.ts';
import { SHADERS, type ShaderName } from './shaders.ts';
import { FIELD_N, FINE, LIGHT_N, TALL, WIDE, World, type Box, type Corners, type Sun } from './world.ts';

/** Where the camera goes for a subject: the place, kilometres away, the compass direction it looks along (null: as before), and how steep. */
interface Aim {
  readonly at: Pos;
  readonly far: number;
  readonly along: number | null;
  readonly pitch: number;
  readonly up?: number;
}
export interface Moment {
  readonly sun: Sun;
  /** 0 a clear sky, 1 a grey one. */
  readonly dull: number;
  readonly night: boolean;
  readonly wet: boolean;
  readonly lid: { readonly at: number; readonly strength: number } | null;
  readonly deck: { readonly base: number; readonly top: number; readonly cover: number } | null;
  /** Base of a thunderstorm over the middle, m. */
  readonly storm: number | null;
  /** How strongly the lines show on the slopes: top of the lift, cloud base, freezing height. */
  readonly lines: Vec3;
  heights(x: number, y: number): readonly [top: number, base: number, freeze: number];
}
/** One cloud: kinds 0 to 3 are small, 4 is a tower. */
export interface Puff {
  readonly at: Pos;
  readonly z: number;
  readonly wide: number;
  readonly kind: 0 | 1 | 2 | 3 | 4;
  readonly strength: number;
}
export interface Kit {
  readonly world: World;
  readonly axes: Axes;
  readonly eye: Vec3;
  /** Kilometres to what the picture is about: lines get thicker with it. */
  readonly zoom: number;
  readonly standing: boolean;
  /** Seconds since the last frame, 0 for people who ask for less motion. */
  readonly dt: number;
  readonly w: number;
  readonly h: number;
  /** On the screen, and how far away; null outside the picture. */
  screen(point: Vec3): Vec3 | null;
  /** Out of sight behind a ridge. */
  hidden(point: Vec3): boolean;
}
export interface ReliefScene {
  /** The camera starts over when this changes. */
  readonly subject: string;
  readonly aim: Aim;
  /** Changes when the picture of the land does, and when the air does. */
  readonly look: string;
  readonly hour: string;
  readonly t: number;
  readonly photo: boolean;
  readonly moment: Moment;
  readonly puffs: readonly Puff[];
  /** The eye on launch, or null for the view from outside. */
  readonly stand: { readonly at: Pos; readonly z: number } | null;
  paint(box: Box, size: number): TexImageSource;
  /** Everything of flat colour: hidden behind the land, and drawn over it. `moves`: draw again right away. */
  build(kit: Kit): { readonly flat: Corners; readonly free: Corners; readonly moves: boolean };
  words(kit: Kit): void;
}
interface ReliefHost {
  scene(world: World | null): ReliefScene | null;
  /** Heights of a box about `cell` metres apart, or null while they load. */
  relief(box: Box, cell: number): Relief | null;
  /** The flat map: the picture tilts up from exactly there. */
  flat(): View;
  size(): { readonly w: number; readonly h: number };
  clouds(): Promise<TexImageSource | null>;
  tap(at: Pos): void;
  calm(): boolean;
}

interface Camera {
  yaw: number;
  pitch: number;
  d: number;
  x: number;
  y: number;
  z: number;
}
const KEYS = ['yaw', 'pitch', 'd', 'x', 'y', 'z'] as const;
const TURN = Math.PI * 2;
const DEG = 180 / Math.PI;
/** Half the height of the picture at distance one, outside and on launch. */
const LENS = 0.447;
const OPEN = 0.66;
const NEAREST = 2.5;
const FARTHEST = 40;
const TAP_PX = 6;
const TWICE_MS = 320;
const FLIGHT_MS = 620;
const TILT_MS = 700;
const clamp = (v: number, a = 0, b = 1): number => Math.max(a, Math.min(b, v));
const mix = (a: number, b: number, k: number): number => a + (b - a) * k;
const soft = (a: number, b: number, v: number): number => {
  const k = clamp((v - a) / (b - a));
  return k * k * (3 - 2 * k);
};
const blend = (a: Vec3, b: Vec3, k: number): Vec3 => [mix(a[0], b[0], k), mix(a[1], b[1], k), mix(a[2], b[2], k)];
const scaled = ([a, b, c]: Vec3, k: number): Vec3 => [a * k, b * k, c * k];
const easeInOut = (u: number): number => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);
const SPRITE: readonly (readonly [number, number, number, number])[] = [
  [0, 0.5, 0.195, 0],
  [0.195, 0.5, 0.39, 0],
  [0.39, 0.5, 0.586, 0],
  [0.586, 0.5, 0.78, 0],
  [0, 1, 0.234, 0.5]
];

interface Works extends Chip {
  readonly programs: Readonly<Record<ShaderName, Program>>;
  readonly fine: WebGLBuffer;
  readonly wide: WebGLBuffer;
  readonly any: WebGLBuffer;
  readonly quad: WebGLBuffer;
  readonly tex: Readonly<
    Record<'base' | 'wideBase' | 'light' | 'wideLight' | 'field' | 'noField' | 'land' | 'cloud', WebGLTexture>
  >;
  fineOrder: { readonly buffer: WebGLBuffer; readonly count: number } | null;
  wideOrder: { readonly buffer: WebGLBuffer; readonly count: number } | null;
}

export class ReliefView {
  readonly canvas = Object.assign(document.createElement('canvas'), { className: 'relief-canvas' });
  /** Turning on launch. */
  readonly look = { yaw: 0, pitch: 0.12, zoom: 1 };
  private readonly cam: Camera = { yaw: -0.5, pitch: 0.55, d: 13, x: 0, y: 1.4, z: 0 };
  private readonly host: ReliefHost;
  private readonly works: Works | null;
  private world: World | null = null;
  private subject = '';
  private readonly made = new Map<string, string>();
  private el: HTMLElement | null = null;
  private frame = 0;
  private flight = 0;
  private coming = false;
  private clock = 0;
  private rider: { now: Vec3; head: number; readonly back: number } | null = null;

  constructor(host: ReliefHost) {
    this.host = host;
    const chip = startChip(this.canvas);
    this.works = chip && {
      ...chip,
      programs: Object.fromEntries(
        Object.entries(SHADERS).map(([name, parts]) => [name, chip.program(...parts)])
      ) as Record<ShaderName, Program>,
      fine: chip.buffer(),
      wide: chip.buffer(),
      any: chip.buffer(),
      quad: chip.buffer(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1])),
      fineOrder: null,
      wideOrder: null,
      tex: {
        base: chip.texture(),
        wideBase: chip.texture(),
        light: chip.texture(),
        wideLight: chip.texture(),
        field: chip.texture(),
        noField: chip.texture(),
        land: chip.texture(),
        cloud: chip.texture()
      }
    };
    if (!this.works) return;
    this.works.cells(this.works.tex.noField, 1, 1, new Uint8Array([255, 255, 255]), true);
    void host.clouds().then(picture => {
      if (!picture || !this.works) return;
      const { gl } = this.works;
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      this.works.picture(this.works.tex.cloud, picture);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      this.redraw();
    });
  }
  get works3d(): boolean {
    return this.works !== null;
  }
  /** Compass turn of the picture, degrees. */
  get turn(): number {
    return (this.standing ? this.look.yaw : this.cam.yaw) * DEG;
  }
  private standing = false;

  show(el: HTMLElement): void {
    if (this.el !== el) {
      this.el = el;
      this.subject = '';
      this.coming = !this.host.calm();
      el.prepend(this.canvas);
      if (this.coming) el.style.setProperty('opacity', '0');
      el.addEventListener('pointerdown', event => this.down(event));
      el.addEventListener('wheel', event => this.wheel(event), { passive: false });
    }
    this.redraw();
  }
  /** Back down to the flat map; then `done`. Answers where the picture was about. */
  leave(done: (middle: Pos | null) => void): void {
    this.land();
    const { world, cam } = this;
    const at = world?.back([cam.x, 0, cam.z]) ?? null;
    const middle: Pos | null = at && [at[0], at[1]];
    const was = { ...cam };
    if (!world || !this.el?.isConnected || this.host.calm()) {
      this.el = null;
      done(middle);
      return;
    }
    this.tilt(was, this.flatPose(middle ?? undefined), false, () => {
      this.el = null;
      Object.assign(cam, { yaw: was.yaw, pitch: was.pitch });
      done(middle);
    });
  }
  redraw(): void {
    if (!this.frame)
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        if (this.el?.isConnected) this.draw();
      });
  }
  north(): void {
    const turning = this.standing ? this.look : this.cam;
    const from = turning.yaw;
    const to = TURN * Math.round(from / TURN);
    this.fly(320, u => {
      turning.yaw = mix(from, to, u);
    });
  }
  /** Looks along a compass direction from launch. */
  face(degrees: number): void {
    this.look.yaw = this.nearest(degrees);
    this.look.pitch = 0.16;
    this.look.zoom = 1;
  }

  /* ---- moving the camera: one flight at a time ---- */
  private fly(ms: number, step: (u: number) => void, done?: () => void, ease = easeInOut): void {
    const id = ++this.flight;
    const from = performance.now();
    if (this.host.calm()) {
      step(1);
      this.redraw();
      done?.();
      return;
    }
    const tick = (now: number): void => {
      if (id !== this.flight || !this.el?.isConnected) return;
      const u = clamp((now - from) / ms);
      step(ease(u));
      this.draw();
      if (u < 1) requestAnimationFrame(tick);
      else done?.();
    };
    requestAnimationFrame(tick);
  }
  private land(): void {
    this.flight++;
    this.rider = null;
    this.el?.style.removeProperty('opacity');
  }
  private to(a: Camera, b: Camera, u: number): void {
    for (const key of KEYS) this.cam[key] = mix(a[key], b[key], u);
  }
  private nearest(degrees: number): number {
    const yaw = -degrees / DEG;
    return yaw + TURN * Math.round((this.cam.yaw - yaw) / TURN);
  }
  /** The camera that shows what the flat map shows. */
  private flatPose(at?: Pos): Camera {
    const { x, y, k } = this.host.flat();
    const middle = this.world!.at(...(at ?? [x, y]), 0);
    const { h } = this.host.size();
    return {
      yaw: TURN * Math.round(this.cam.yaw / TURN),
      pitch: 1.5,
      d: ((h / 2 / LENS) * metresPerUnit(y)) / (k * 1000),
      x: middle[0],
      y: this.cam.y || 1,
      z: middle[2]
    };
  }
  private tilt(from: Camera, to: Camera, inward: boolean, done?: () => void): void {
    Object.assign(this.cam, from);
    this.fly(
      TILT_MS,
      u => {
        this.to(from, to, u);
        this.el?.style.setProperty('opacity', String(clamp((inward ? u : 1 - u) * 14)));
      },
      () => {
        if (inward) this.el?.style.removeProperty('opacity');
        done?.();
      }
    );
  }
  /** Along a line of positions and heights, `ms` long. A finger ends it. */
  ride(path: readonly Vec3[], ms: number, back: number, step: (share: number) => void, done: () => void): void {
    if (path.length < 3 || this.host.calm()) {
      done();
      return;
    }
    const sums = [0];
    for (let i = 1; i < path.length; i++)
      sums.push(
        sums[i - 1]! +
          Math.hypot(path[i]![0] - path[i - 1]![0], path[i]![1] - path[i - 1]![1]) * metresPerUnit(path[i]![1])
      );
    const all = sums.at(-1)!;
    const spot = (metres: number): Vec3 => {
      let i = 1;
      while (i < sums.length - 1 && sums[i]! < metres) i++;
      const u = clamp((metres - sums[i - 1]!) / (sums[i]! - sums[i - 1]! || 1));
      return blend(path[i - 1]!, path[i]!, u);
    };
    const rider = (this.rider = { now: path[0]!, head: NaN, back });
    this.fly(
      ms,
      u => {
        if (this.rider !== rider) return;
        const metres = u * all;
        const on = spot(Math.min(all, metres + 700));
        const was = spot(Math.max(0, metres - 250));
        const course = Math.atan2(on[0] - was[0], was[1] - on[1]);
        rider.head = Number.isNaN(rider.head)
          ? course
          : rider.head + Math.atan2(Math.sin(course - rider.head), Math.cos(course - rider.head)) * 0.06;
        rider.now = spot(metres);
        step(u);
      },
      () => {
        this.rider = null;
        done();
        this.redraw();
      },
      u => u
    );
  }
  get riding(): Vec3 | null {
    return this.rider?.now ?? null;
  }
  stopRide(): void {
    if (this.rider) {
      this.land();
      this.redraw();
    }
  }

  /* ---- where the eye is ---- */
  private pose(scene: ReliefScene): {
    readonly axes: Axes;
    readonly eye: Vec3;
    readonly tan: number;
    readonly zoom: number;
    readonly standing: boolean;
  } {
    const world = this.world!;
    const { cam, look, rider } = this;
    const over = ([ex, ey, ez]: Vec3, room: number): Vec3 => {
      const [x, y] = world.back([ex, ey, ez]);
      return [ex, Math.max(ey, world.at(x, y, world.land(x, y) + room)[1]), ez];
    };
    if (rider) {
      const own = axes(-rider.head, 0.3);
      const [x, y, z] = world.at(...rider.now);
      return {
        axes: own,
        eye: over([x + own.z[0] * rider.back, y + own.z[1] * rider.back, z + own.z[2] * rider.back], 90),
        tan: OPEN * 0.8,
        zoom: 1.4,
        standing: false
      };
    }
    if (scene.stand)
      return {
        axes: axes(look.yaw, look.pitch),
        eye: world.at(...scene.stand.at, scene.stand.z + 26),
        tan: OPEN / look.zoom,
        zoom: 1.7,
        standing: true
      };
    const own = axes(cam.yaw, cam.pitch);
    return {
      axes: own,
      eye: over([cam.x + own.z[0] * cam.d, cam.y + own.z[1] * cam.d, cam.z + own.z[2] * cam.d], 160),
      tan: LENS,
      zoom: cam.d,
      standing: false
    };
  }
  /** Brings the ground and the camera to what the scene is about. */
  private settle(scene: ReliefScene): boolean {
    if (this.world && scene.subject === this.subject) return true;
    const { at, far, along, pitch, up = 0 } = scene.aim;
    const fine = this.host.relief([at[0] - FINE / 2, at[1] - FINE / 2, at[0] + FINE / 2, at[1] + FINE / 2], 110);
    const wide = this.host.relief([at[0] - WIDE / 2, at[1] - WIDE / 2, at[0] + WIDE / 2, at[1] + WIDE / 2], 600);
    if (!fine || !wide) return false;
    const old = this.world;
    const first = this.subject === '';
    const world = (this.world = new World(at, fine, wide));
    const foot = world.at(...at, world.land(...at));
    const goal: Camera = {
      yaw: along === null ? this.cam.yaw : this.nearest(along),
      pitch,
      d: far,
      x: foot[0],
      y: foot[1] + up,
      z: foot[2]
    };
    this.subject = scene.subject;
    this.made.clear();
    if (this.coming) {
      this.coming = false;
      this.tilt(this.flatPose(), goal, true);
      return true;
    }
    if (first || !old || this.host.calm()) {
      Object.assign(this.cam, goal);
      return true;
    }
    /* same mountains, other corner: carry the old view over into the new middle and glide on from there */
    const [x, y] = old.back([this.cam.x, 0, this.cam.z]);
    const p = world.at(x, y, 0);
    const from = { ...this.cam, x: p[0], z: p[2] };
    Object.assign(this.cam, from);
    this.fly(FLIGHT_MS, u => this.to(from, goal, u));
    return true;
  }
  /** Out of sight behind a ridge? */
  private hides(eye: Vec3, p: Vec3): boolean {
    for (let i = 1; i < 26; i++) {
      const [x, y, z] = this.world!.back(blend(eye, p, i / 26));
      const ground = this.world!.ground(x, y);
      if (ground !== null && ground > z + 45) return true;
    }
    return false;
  }
  /** The ground under a place on the screen. */
  under(px: number, py: number): Pos | null {
    const scene = this.host.scene(this.world);
    if (!this.world || !scene) return null;
    const {
      axes: { x, y, z },
      eye,
      tan
    } = this.pose(scene);
    const { w, h } = this.host.size();
    const sx = ((px / w) * 2 - 1) * tan * (w / h);
    const sy = (1 - (py / h) * 2) * tan;
    const d = [0, 1, 2].map(i => x[i]! * sx + y[i]! * sy - z[i]!);
    const n = Math.hypot(...d);
    const out = (far: number): Vec3 =>
      this.world!.back([eye[0] + (d[0]! / n) * far, eye[1] + (d[1]! / n) * far, eye[2] + (d[2]! / n) * far]);
    for (let q = 0.15, last = 0; q < 60; last = q, q *= 1.02) {
      const [a, b, height] = out(q);
      const ground = this.world.ground(a, b);
      if (ground === null) {
        if (q > 1) return null;
        continue;
      }
      if (height < ground) {
        const [u, v] = out((last + q) / 2);
        return [u, v];
      }
    }
    return null;
  }

  /* ---- build only what changed ---- */
  private once(name: string, key: string, make: () => void): void {
    if (this.made.get(name) !== key) {
      this.made.set(name, key);
      make();
    }
  }
  private build(scene: ReliefScene): void {
    const works = this.works!;
    const world = this.world!;
    const { tex } = works;
    const { moment } = scene;
    this.once('land', 'land', () => {
      const fine = world.fine();
      const wide = world.wide();
      works.fill(works.fine, fine.corners);
      works.fill(works.wide, wide.corners);
      works.fineOrder ??= works.index(fine.order);
      works.wideOrder = works.index(wide.order);
      works.cells(tex.land, LIGHT_N, LIGHT_N, world.shape());
    });
    this.once('look', scene.look, () => {
      works.picture(tex.base, scene.paint(world.box(FINE), 1024), true);
      works.picture(tex.wideBase, scene.paint(world.box(WIDE), 512));
    });
    this.once('hour', scene.hour, () => {
      works.cells(tex.light, LIGHT_N, LIGHT_N, world.light(FINE, moment.sun), true);
      works.cells(tex.wideLight, LIGHT_N, LIGHT_N, world.light(WIDE, moment.sun), true);
      works.cells(
        tex.field,
        FIELD_N,
        FIELD_N,
        world.field((x, y) => moment.heights(x, y)),
        true
      );
    });
  }
  /** Colours of light and air from the height of the sun: warm and low in the morning, white at noon, blue at dusk. */
  private mood({ sun: { height }, dull, night, deck }: Moment) {
    const day = soft(-6, 8, height);
    const warm = 1 - soft(4, 26, height);
    const dark = night ? 0.82 : 1;
    const shine = deck ? 1 : 1 - dull * 0.85;
    return {
      sun: scaled(blend([0.72, 0.67, 0.58], [1.04, 0.7, 0.4], warm), soft(-1, 5, height) * shine * dark),
      sky: scaled(blend([0.22, 0.28, 0.42], blend([0.44, 0.5, 0.6], [0.68, 0.71, 0.76], dull), day), dark),
      air: blend(
        [0.2, 0.27, 0.42],
        blend(blend([0.77, 0.85, 0.93], [0.95, 0.8, 0.66], warm * 0.55), [0.74, 0.78, 0.83], dull),
        day
      ),
      high: blend([0.07, 0.11, 0.24], blend([0.36, 0.6, 0.86], [0.62, 0.68, 0.75], dull), day),
      glow: scaled(blend([1, 0.95, 0.8], [1, 0.62, 0.3], warm), (1 - dull) * soft(-3, 2, height)),
      lit: Math.max(0.5, 0.62 + 0.4 * soft(0, 20, height) - (deck ? 0 : dull * 0.18))
    };
  }

  private draw(): void {
    const { works, canvas } = this;
    const scene = works && this.host.scene(this.world);
    const { w, h } = this.host.size();
    const density = Math.min(2, devicePixelRatio || 1);
    if (!works || !scene || w < 40 || h < 40) return;
    if (canvas.width !== Math.round(w * density) || canvas.height !== Math.round(h * density)) {
      canvas.width = Math.round(w * density);
      canvas.height = Math.round(h * density);
      canvas.style.setProperty('width', `${w}px`);
      canvas.style.setProperty('height', `${h}px`);
    }
    this.standing = scene.stand !== null;
    if (!this.settle(scene)) {
      setTimeout(() => this.redraw(), 200);
      return;
    }
    this.build(scene);
    const { gl, programs, tex, any } = works;
    const world = this.world!;
    const { moment, puffs } = scene;
    const { deck, lid } = moment;
    const pose = this.pose(scene);
    const { eye, standing } = pose;
    const aspect = w / h;
    const m: Mat4 = times(lens(pose.tan, aspect, standing ? 0.02 : 0.05, 130), lookFrom(pose.axes, eye));
    const mood = this.mood(moment);
    const eyeM = (eye[1] / TALL) * 1000;
    const inCloud = deck !== null && deck.cover > 0.6 && eyeM > deck.base && eyeM < deck.top + (standing ? 60 : 0);
    const far = inCloud && standing ? 1.1 : standing ? 46 : 34 + this.cam.d * 0.7;
    const common = { m, eye, airC: mood.air, far };
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.clear(gl.DEPTH_BUFFER_BIT | gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    const { sky, ground, flat, sheet, cloud } = programs;
    const up = moment.sun.height / DEG;
    const from = moment.sun.from / DEG;
    sky.use();
    sky.bind(works.quad);
    sky.set({
      rx: pose.axes.x,
      ry: pose.axes.y,
      rz: pose.axes.z,
      sun: [Math.sin(from) * Math.cos(up), Math.sin(up), -Math.cos(from) * Math.cos(up)],
      low: mood.air,
      high: mood.high,
      glow: mood.glow,
      lens: [pose.tan * aspect, pose.tan]
    });
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    sky.free();

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    ground.use();
    ground.set({
      ...common,
      sunC: scene.photo ? scaled(mood.sun, 0.55) : mood.sun,
      skyC: scene.photo ? scaled(mood.sky, 1.35) : mood.sky,
      ex: TALL,
      wet: moment.wet ? 0.5 : 0,
      lid: lid ? [lid.at / 1000, lid.strength] : [0, 0],
      roof: deck ? [deck.top / 1000, 1 - deck.cover * 0.9] : [0, 1],
      on: moment.lines
    });
    const land = (
      corners: WebGLBuffer,
      order: Works['fineOrder'],
      base: WebGLTexture,
      light: WebGLTexture,
      field: WebGLTexture
    ): void => {
      if (!order) return;
      ground.set({
        base: { texture: base, unit: 0 },
        light: { texture: light, unit: 1 },
        field: { texture: field, unit: 2 }
      });
      ground.bind(corners);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, order.buffer);
      gl.drawElements(gl.TRIANGLES, order.count, gl.UNSIGNED_SHORT, 0);
    };
    land(works.wide, works.wideOrder, tex.wideBase, tex.wideLight, tex.noField);
    land(works.fine, works.fineOrder, tex.base, tex.light, tex.field);
    ground.free();

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    const { lit } = mood;
    const lay = (z: number, col: Vec3, alpha: number, rough: number): void => {
      const R = 60;
      const y = (z / 1000) * TALL;
      sheet.use();
      sheet.set({
        ...common,
        land: { texture: tex.land, unit: 0 },
        col,
        alpha,
        rough,
        drift: scene.t * 0.15,
        ex: TALL,
        half_: world.half
      });
      sheet.bind(works.fill(any, new Float32Array([-R, y, -R, R, y, -R, -R, y, R, R, y, R]), true));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      sheet.free();
    };
    /* fog and closed cloud lie across the valleys; what stands out of them stands out of the picture */
    if (deck) {
      const { base, top, cover } = deck;
      const bright: Vec3 = [Math.min(1, lit * 1.02), Math.min(1, lit * 1.03), Math.min(1, lit * 1.06)];
      const shade: Vec3 = [lit * 0.74, lit * 0.79, lit * 0.86];
      const alpha = top > 3400 ? 0.5 : 0.9 * clamp(cover * 1.15);
      const rough = 1 - cover;
      if (eyeM > (base + top) / 2) {
        lay(base, shade, alpha * 0.7, rough);
        lay(mix(base, top, 0.55), bright, alpha * 0.75, rough);
        lay(top, bright, alpha, rough);
      } else {
        lay(top, bright, alpha * 0.4, rough);
        lay(base, shade, alpha * 0.82, rough);
      }
    }
    if (moment.storm !== null) lay(moment.storm, [lit * 0.5, lit * 0.55, lit * 0.63], standing ? 0.9 : 0.42, 0.55);
    this.drawPuffs(works, cloud, common, puffs, pose, moment, lit);

    const now = performance.now();
    const dt = this.host.calm() ? 0 : clamp((now - this.clock) / 1000, 0, 0.05);
    const kit: Kit = {
      world,
      axes: pose.axes,
      eye,
      zoom: pose.zoom,
      standing,
      dt,
      w,
      h,
      screen: point => {
        const q = project(m, point);
        return q && Math.abs(q[0]) < 1.05 && Math.abs(q[1]) < 1.05
          ? [((q[0] + 1) / 2) * w, ((1 - q[1]) / 2) * h, q[2]]
          : null;
      },
      hidden: point => this.hides(eye, point)
    };
    this.clock = now;
    const parts = scene.build(kit);
    const paint = (corners: Corners, over: boolean): void => {
      if (!corners.length) return;
      if (over) gl.disable(gl.DEPTH_TEST);
      flat.use();
      flat.set(common);
      flat.bind(works.fill(any, new Float32Array(corners), true));
      gl.drawArrays(gl.TRIANGLES, 0, corners.length / 7);
      flat.free();
      gl.enable(gl.DEPTH_TEST);
    };
    paint(parts.flat, false);
    paint(parts.free, true);
    gl.depthMask(true);
    scene.words(kit);
    if (parts.moves && dt > 0.001) this.redraw();
    else if (parts.moves) requestAnimationFrame(() => this.redraw());
  }
  /** Single clouds, far ones first. They float at their real base. */
  private drawPuffs(
    works: Works,
    cloud: Program,
    common: Readonly<Record<string, number | Vec3 | Mat4>>,
    puffs: readonly Puff[],
    { axes: { x: right }, eye, standing }: { readonly axes: Axes; readonly eye: Vec3; readonly standing: boolean },
    { storm }: Moment,
    lit: number
  ): void {
    if (!puffs.length) return;
    const world = this.world!;
    const near = standing ? 0.8 : 1.6;
    const list = puffs
      .map(puff => {
        const at = world.at(...puff.at, puff.z);
        return { puff, at, d: Math.hypot(at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]) };
      })
      .filter(({ puff, d }) => d > (puff.kind === 4 ? (standing ? 3 : this.cam.d * 1.12) : near))
      .sort((a, b) => b.d - a.d);
    const lowest = Math.min(...puffs.map(({ z }) => z));
    const over = storm === null && eye[1] > (lowest / 1000) * TALL + 1.2 && !standing ? 0.62 : 0.94;
    const corners: number[] = [];
    for (const { puff, at, d } of list) {
      const [u0, v0, u1, v1] = SPRITE[puff.kind]!;
      const w = puff.wide * 0.62;
      const h = puff.kind === 4 ? puff.wide * 1.25 : puff.wide * 0.72;
      const alpha = puff.strength * over * soft(near, near * 2.1, d);
      const corner = (sx: number, sy: number, u: number, v: number) =>
        corners.push(at[0] + right[0] * w * sx, at[1] + h * sy, at[2] + right[2] * w * sx, u, v, alpha);
      corner(-1, 0, u0, v0);
      corner(1, 0, u1, v0);
      corner(-1, 1, u0, v1);
      corner(-1, 1, u0, v1);
      corner(1, 0, u1, v0);
      corner(1, 1, u1, v1);
    }
    cloud.use();
    cloud.set({ ...common, pic: { texture: works.tex.cloud, unit: 0 }, tone: [lit, lit, Math.min(1, lit * 1.04)] });
    cloud.bind(works.fill(works.any, new Float32Array(corners), true));
    works.gl.drawArrays(works.gl.TRIANGLES, 0, corners.length / 6);
    cloud.free();
  }

  /* ---- fingers ---- */
  private readonly touches = new Map<number, readonly [number, number]>();
  private moved = 0;
  private span = 0;
  private center: readonly [number, number] = [0, 0];
  private tapped = 0;
  private hit: Element | null = null;
  private down(event: PointerEvent): void {
    if (event.button > 0) return;
    this.land();
    this.touches.set(event.pointerId, [event.clientX, event.clientY]);
    if (this.touches.size === 1) {
      this.moved = 0;
      this.hit = (event.target as Element).closest('[data-act]');
    }
    if (this.touches.size === 2) [this.span, this.center] = this.pinch();
    const move = (e: PointerEvent): void => this.move(e);
    const up = (e: PointerEvent): void => {
      if (e.pointerId !== event.pointerId) return;
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      removeEventListener('pointercancel', up);
      this.up(e);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
  }
  private pinch(): [number, readonly [number, number]] {
    const [a = [0, 0], b = a] = [...this.touches.values()];
    return [Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!), [(a[0]! + b[0]!) / 2, (a[1]! + b[1]!) / 2]];
  }
  private move(event: PointerEvent): void {
    const old = this.touches.get(event.pointerId);
    if (!old) return;
    const dx = event.clientX - old[0];
    const dy = event.clientY - old[1];
    const { cam, look, standing } = this;
    this.moved += Math.hypot(dx, dy);
    this.touches.set(event.pointerId, [event.clientX, event.clientY]);
    if (this.moved < 5) return;
    if (this.touches.size === 2) {
      const [span, center] = this.pinch();
      if (standing) look.zoom = clamp((look.zoom * span) / (this.span || span), 0.8, 4);
      else {
        cam.d = clamp((cam.d * this.span) / (span || 1), NEAREST, FARTHEST);
        this.pan(center[0] - this.center[0], center[1] - this.center[1]);
      }
      this.span = span;
      this.center = center;
    } else if (standing) {
      look.yaw += (dx * 0.0042) / look.zoom;
      look.pitch = clamp(look.pitch - (dy * 0.0042) / look.zoom, -0.9, 1.1);
    } else {
      cam.yaw -= dx * 0.006;
      cam.pitch = clamp(cam.pitch + dy * 0.005, 0.06, 1.45);
    }
    this.redraw();
  }
  private pan(dx: number, dy: number): void {
    const { cam, world } = this;
    if (!world) return;
    const k = (cam.d * LENS * 2) / this.host.size().h;
    const { x: right, z: back } = axes(cam.yaw, 0);
    const rim = world.half * 0.8;
    cam.x = clamp(cam.x - right[0] * dx * k - back[0] * dy * k * 1.4, -rim, rim);
    cam.z = clamp(cam.z - right[2] * dx * k - back[2] * dy * k * 1.4, -rim, rim);
    const [x, y] = world.back([cam.x, 0, cam.z]);
    cam.y = mix(cam.y, world.at(x, y, world.land(x, y))[1], 0.2);
  }
  private up(event: PointerEvent): void {
    const at = this.touches.get(event.pointerId);
    this.touches.delete(event.pointerId);
    if (!at || this.touches.size || this.moved > TAP_PX || event.type !== 'pointerup' || this.hit) return;
    const box = this.canvas.getBoundingClientRect();
    const ground = this.under(at[0] - box.left, at[1] - box.top);
    const now = performance.now();
    const { cam, world } = this;
    if (!ground || !world) return;
    if (now - this.tapped < TWICE_MS) {
      const to = world.at(...ground, world.land(...ground));
      const from = { ...cam };
      const goal = { ...cam, x: to[0], y: to[1], z: to[2], d: Math.max(3.5, cam.d * 0.55) };
      this.tapped = 0;
      this.fly(420, u => this.to(from, goal, u));
      return;
    }
    this.tapped = now;
    if (!this.standing)
      setTimeout(() => {
        if (this.tapped === now) this.host.tap(ground);
      }, TWICE_MS + 10);
  }
  private wheel(event: WheelEvent): void {
    event.preventDefault();
    if (this.standing) this.look.zoom = clamp(this.look.zoom * Math.exp(-event.deltaY * 0.0012), 0.8, 4);
    else this.cam.d = clamp(this.cam.d * Math.exp(event.deltaY * 0.0012), NEAREST, FARTHEST);
    this.redraw();
  }
}
