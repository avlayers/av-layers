/**
 * The mountains from the side, lit by the sun of the hour. One finger turns, two fingers zoom and move, a tap asks what it is like there.
 * What stands on the land comes from the host as a scene; this file brings camera, fingers and painter together.
 */
import { squareAround, type Box, type Pos, type Relief } from '@av/pilot';
import { clamp, mix } from '@av/sky/math';
import type { View } from '../camera.ts';
import { Fingers, type Spot } from '../fingers.ts';
import {
  between,
  blend,
  DEG,
  flatOrbit,
  gazeTurned,
  gazeZoomed,
  panned,
  pathOf,
  poseOf,
  steered,
  TURN,
  turned,
  yawTowards,
  zoomed,
  type Gaze,
  type Orbit,
  type Pose,
  type Rider
} from './camera.ts';
import { Flight, steady } from './flight.ts';
import { project, type Mat4, type Vec3 } from './gl.ts';
import { Painter } from './painter.ts';
import type { Kit, ReliefScene, Subject } from './scene.ts';
import { FINE, WIDE, World } from './world.ts';

interface ReliefHost {
  subject(): Subject;
  scene(world: World): ReliefScene;
  /** Heights of a box about `cell` metres apart. The host asks for a new picture when they come. */
  relief(box: Box, cell: number): Relief | 'coming' | 'lost';
  /** The ground cannot be had: there will be no picture. */
  lost(): void;
  /** The flat map: the picture tilts up from exactly there. */
  flat(): View;
  size(): { readonly w: number; readonly h: number };
  clouds(): Promise<TexImageSource | null>;
  tap(at: Pos): void;
  calm(): boolean;
}
/** Times of the movements, ms. */
const FLIGHT_MS = 620;
const TILT_MS = 700;
const CLOSER_MS = 420;
const NORTH_MS = 320;
/** Metres between heights of the fine and of the wide ground. */
const FINE_CELL = 110;
const WIDE_CELL = 600;
/** A picture smaller than this has no size yet, px. */
const LEAST_PX = 40;

export class ReliefView {
  readonly canvas = Object.assign(document.createElement('canvas'), { className: 'relief-canvas' });
  private readonly host: ReliefHost;
  private readonly flight: Flight;
  private painter: Painter | null;
  private orbit: Orbit = { yaw: -0.5, pitch: 0.55, d: 13, x: 0, y: 1.4, z: 0 };
  private gaze: Gaze = { yaw: 0, pitch: 0.12, zoom: 1 };
  private rider: Rider | null = null;
  /** What happens when the ride ends, however it does. */
  private afterRide: (() => void) | null = null;
  /** The finger that came down ended a ride: its tap means nothing else. */
  private isCaught = false;
  private world: World | null = null;
  private subject = '';
  private standing = false;
  private el: HTMLElement | null = null;
  /** The first picture tilts up out of the flat map, and the last one back down into it. */
  private isComing = false;
  private isLeaving = false;
  private frame = 0;
  private clock = 0;

  constructor(host: ReliefHost) {
    this.host = host;
    this.flight = new Flight({
      calm: () => host.calm(),
      alive: () => this.el?.isConnected === true,
      draw: () => this.draw()
    });
    this.painter = this.startPainter();
    /* a phone may take the graphics card away from a page that is not looked at, and give it back later */
    this.canvas.addEventListener('webglcontextlost', event => {
      event.preventDefault();
      this.painter = null;
      this.mark('live', false);
    });
    this.canvas.addEventListener('webglcontextrestored', () => {
      this.painter = this.startPainter();
      this.redraw();
    });
  }
  private startPainter(): Painter | null {
    const painter = Painter.start(this.canvas);
    if (painter)
      void this.host.clouds().then(picture => {
        if (!picture || painter !== this.painter) return;
        painter.setClouds(picture);
        this.redraw();
      });
    return painter;
  }
  /** The phone can show it. */
  get works3d(): boolean {
    return this.painter !== null;
  }
  /** Compass turn of the picture, degrees. */
  get turn(): number {
    return this.yaw * DEG;
  }
  /** The way the eye looks, radians: around the subject, or on launch. */
  get yaw(): number {
    return this.standing ? this.gaze.yaw : this.orbit.yaw;
  }
  /** Where the rider is while somebody is followed. */
  get riding(): Vec3 | null {
    return this.rider?.now ?? null;
  }
  /** For the style sheet: `live` while there is a picture that takes fingers, `waits` while its ground loads. */
  private mark(state: 'live' | 'waits', is: boolean): void {
    this.el?.toggleAttribute(`data-${state}`, is);
  }

  show(el: HTMLElement): void {
    if (this.el !== el) {
      this.el = el;
      this.subject = '';
      this.isComing = !this.host.calm();
      this.isLeaving = false;
      el.prepend(this.canvas);
      if (this.isComing) el.style.setProperty('opacity', '0');
      this.listen(el);
    }
    this.redraw();
  }
  redraw(): void {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      if (this.el?.isConnected) this.draw();
    });
  }
  /** Back down to the flat map, which has its fingers again at once; then `done`. Answers where the picture was about. */
  leave(done: (middle: Pos | null) => void): void {
    this.land();
    const { world, orbit } = this;
    this.isLeaving = true;
    this.mark('live', false);
    if (!world || !this.el?.isConnected || this.host.calm()) {
      this.el = null;
      done(world && this.middleOf(world));
      return;
    }
    const middle = this.middleOf(world);
    this.tilt(orbit, this.flatOrbit(world, middle), 'down', () => {
      this.el = null;
      this.orbit = { ...this.orbit, yaw: orbit.yaw, pitch: orbit.pitch };
      done(middle);
    });
  }
  north(): void {
    const from = this.yaw;
    const to = TURN * Math.round(from / TURN);
    const { standing } = this;
    this.flight.start(NORTH_MS, share => {
      const yaw = mix(from, to, share);
      if (standing) this.gaze = { ...this.gaze, yaw };
      else this.orbit = { ...this.orbit, yaw };
    });
  }
  /** Looks along a compass direction from launch. */
  face(degrees: number): void {
    this.gaze = { yaw: yawTowards(degrees, this.orbit.yaw), pitch: 0.16, zoom: 1 };
  }
  /** Follows somebody along a line of positions and heights, `ms` long and `back` kilometres behind. A finger ends it; `done` comes in any case. */
  ride(path: readonly Vec3[], ms: number, back: number, step: (share: number) => void, done: () => void): void {
    this.land();
    if (path.length < 3 || this.host.calm()) {
      done();
      return;
    }
    const along = pathOf(path);
    const start = along(0);
    this.rider = { now: start.at, head: start.course, back };
    this.afterRide = done;
    this.flight.start(
      ms,
      share => {
        if (!this.rider) return;
        const { at, course } = along(share);
        this.rider = { now: at, head: steered(this.rider.head, course), back };
        step(share);
      },
      () => this.stopRide(),
      steady
    );
  }
  stopRide(): void {
    this.land();
    this.redraw();
  }

  /* ---- fingers ---- */
  private listen(el: HTMLElement): void {
    new Fingers<Pos>(
      el,
      {
        aim: at => this.aimAt(at),
        begin: () => {
          if (this.isLeaving) return;
          this.isCaught = this.rider !== null;
          this.land();
        },
        drag: (dx, dy) => this.steer(gazeTurned(this.gaze, dx, dy), turned(this.orbit, dx, dy)),
        pinch: (by, _, dx, dy) => {
          const closer = zoomed(this.orbit, by);
          const { h } = this.host.size();
          this.steer(gazeZoomed(this.gaze, by), this.world ? panned(this.world, closer, dx, dy, h) : closer);
        },
        zoom: by => this.steer(gazeZoomed(this.gaze, by), zoomed(this.orbit, by)),
        tap: at => {
          if (!this.isCaught) this.host.tap(at);
        },
        twice: at => this.closer(at),
        release: () => {}
      },
      { buttons: '[data-act]' }
    );
  }
  /** On launch the eye turns, outside the camera moves. */
  private steer(gaze: Gaze, orbit: Orbit): void {
    if (this.isLeaving) return;
    if (this.standing) this.gaze = gaze;
    else this.orbit = orbit;
    this.redraw();
  }
  /** The ground a tap means. On launch a tap means nothing, and nothing on the way back down. */
  private aimAt([x, y]: Spot): Pos | null {
    return this.standing || this.isLeaving ? null : this.under(x, y);
  }
  private closer(spot: Spot): void {
    const { world, orbit } = this;
    const at = this.aimAt(spot);
    if (!world || !at) return;
    const [x, y, z] = world.at(...at, world.land(...at));
    this.glide(orbit, { ...orbit, x, y, z, d: Math.max(3.5, orbit.d * 0.55) }, CLOSER_MS);
  }

  /* ---- movement ---- */
  /** Ends every movement where it is. */
  private land(): void {
    this.flight.stop();
    this.el?.style.removeProperty('opacity');
    if (!this.rider) return;
    this.rider = null;
    this.afterRide?.();
  }
  private glide(from: Orbit, to: Orbit, ms: number): void {
    this.flight.start(ms, share => {
      this.orbit = between(from, to, share);
    });
  }
  /** Between the flat map and the view from the side: the picture fades where the map takes over. */
  private tilt(from: Orbit, to: Orbit, way: 'up' | 'down', done: () => void): void {
    this.orbit = from;
    this.flight.start(
      TILT_MS,
      share => {
        this.orbit = between(from, to, share);
        this.el?.style.setProperty('opacity', String(clamp((way === 'up' ? share : 1 - share) * 14)));
      },
      done
    );
  }
  private middleOf(world: World): Pos {
    const [x, y] = world.back([this.orbit.x, 0, this.orbit.z]);
    return [x, y];
  }
  private flatOrbit(world: World, at?: Pos): Orbit {
    const { x, y, k } = this.host.flat();
    return flatOrbit(world, at ?? [x, y], k, this.host.size().h, this.orbit);
  }

  /* ---- the picture ---- */
  /** Brings the ground and the camera to what the picture is about. null while the ground is missing. */
  private settle({ id, at, far, along, pitch, up = 0 }: Subject): World | null {
    if (this.world && id === this.subject) return this.world;
    const fine = this.host.relief(squareAround(at, FINE / 2), FINE_CELL);
    const wide = this.host.relief(squareAround(at, WIDE / 2), WIDE_CELL);
    if (fine === 'lost' || wide === 'lost') this.host.lost();
    if (typeof fine === 'string' || typeof wide === 'string') return null;
    const old = this.subject ? this.world : null;
    const world = new World(at, fine, wide);
    const [x, y, z] = world.at(...at, world.land(...at));
    const { orbit } = this;
    const yaw = along === null ? orbit.yaw : yawTowards(along, orbit.yaw);
    const goal: Orbit = { yaw, pitch, d: far, x, y: y + up, z };
    this.world = world;
    this.subject = id;
    if (this.isComing) {
      this.isComing = false;
      this.tilt(this.flatOrbit(world), goal, 'up', () => this.el?.style.removeProperty('opacity'));
    } else if (!old || this.host.calm()) this.orbit = goal;
    else {
      /* same mountains, other corner: carry the old view over into the new middle and glide on from there */
      const [east, , south] = world.at(...this.middleOf(old), 0);
      this.orbit = { ...orbit, x: east, z: south };
      this.glide(this.orbit, goal, FLIGHT_MS);
    }
    return world;
  }
  /** Out of sight behind a ridge? */
  private hides(world: World, eye: Vec3, point: Vec3): boolean {
    for (let i = 1; i < 26; i++) {
      const [x, y, z] = world.back(blend(eye, point, i / 26));
      const ground = world.ground(x, y);
      if (ground !== null && ground > z + 45) return true;
    }
    return false;
  }
  /** The ground under a place on the screen. */
  under(px: number, py: number): Pos | null {
    const { world } = this;
    if (!world) return null;
    const scene = this.host.scene(world);
    const { w, h } = this.host.size();
    const { axes, eye, tan } = poseOf(world, this.orbit, this.gaze, scene.stand, this.rider);
    const right = ((px / w) * 2 - 1) * tan * (w / h);
    const up = (1 - (py / h) * 2) * tan;
    const way = ([0, 1, 2] as const).map(i => axes.x[i] * right + axes.y[i] * up - axes.z[i]);
    const length = Math.hypot(...way);
    const out = (far: number): Vec3 =>
      world.back([0, 1, 2].map(i => eye[i]! + (way[i]! / length) * far) as unknown as Vec3);
    for (let far = 0.15, last = 0; far < 60; last = far, far *= 1.02) {
      const [x, y, z] = out(far);
      const ground = world.ground(x, y);
      if (ground === null && far > 1) return null;
      if (ground !== null && z < ground) {
        const [east, south] = out((last + far) / 2);
        return [east, south];
      }
    }
    return null;
  }
  private fit(w: number, h: number): void {
    const density = Math.min(2, devicePixelRatio || 1);
    const [width, height] = [Math.round(w * density), Math.round(h * density)];
    const { canvas } = this;
    if (canvas.width === width && canvas.height === height) return;
    canvas.width = width;
    canvas.height = height;
    canvas.style.setProperty('width', `${w}px`);
    canvas.style.setProperty('height', `${h}px`);
  }
  private draw(): void {
    const { painter } = this;
    const { w, h } = this.host.size();
    if (!painter || w < LEAST_PX || h < LEAST_PX) return;
    const world = this.settle(this.host.subject());
    this.mark('waits', !world);
    if (!world) return;
    const scene = this.host.scene(world);
    this.fit(w, h);
    this.standing = scene.stand !== null;
    const pose = poseOf(world, this.orbit, this.gaze, scene.stand, this.rider);
    const shared = painter.paint({ scene, world, pose, w, h });
    const kit = this.kitFor(world, pose, shared.camera, w, h);
    const { flat, free, moves } = scene.build(kit);
    painter.flat(flat, shared, false);
    painter.flat(free, shared, true);
    scene.words(kit);
    this.mark('live', !this.isLeaving);
    if (moves && !this.host.calm()) this.redraw();
  }
  private kitFor(world: World, pose: Pose, camera: Mat4, w: number, h: number): Kit {
    const now = performance.now();
    const dt = this.host.calm() ? 0 : clamp((now - this.clock) / 1000, 0, 0.05);
    this.clock = now;
    return {
      ...pose,
      world,
      dt,
      w,
      h,
      screen: point => {
        const seen = project(camera, point);
        if (!seen || Math.abs(seen[0]) >= 1.05 || Math.abs(seen[1]) >= 1.05) return null;
        return [((seen[0] + 1) / 2) * w, ((1 - seen[1]) / 2) * h, seen[2]];
      },
      hidden: point => this.hides(world, pose.eye, point)
    };
  }
}
