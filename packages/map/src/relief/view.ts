/**
 * The 3D view with the sun of the hour. One finger turns, two fingers zoom and move, a tap selects a place. The host supplies a scene; this
 * file connects camera, input and painter.
 */
import { squareAround, type Box, type Pos, type Relief } from '@av/pilot';
import { clamp, mix } from '@av/sky/math';
import type { View } from '../camera.ts';
import { Gestures, type Point } from '../gestures.ts';
import { Animation, linear } from './animation.ts';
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
  type Chase,
  type Gaze,
  type Orbit,
  type Pose
} from './camera.ts';
import { project, type Mat4, type Vec3 } from './gl.ts';
import { Painter } from './painter.ts';
import type { FrameContext, ReliefScene, Subject } from './scene.ts';
import { FINE, WIDE, World } from './world.ts';

interface ReliefHost {
  subject(): Subject;
  scene(world: World): ReliefScene;
  /** Heights of a box, about `cell` metres apart. The host asks for a new frame when they arrive. */
  relief(box: Box, cell: number): Relief | 'coming' | 'lost';
  /** The ground could not be loaded: there is no picture. */
  failed(): void;
  /** The view of the flat map, where the animation starts. */
  flat(): View;
  size(): { readonly w: number; readonly h: number };
  clouds(): Promise<TexImageSource | null>;
  tap(at: Pos): void;
  isStill(): boolean;
  /** Whether the picture covers the flat map and takes its input. */
  setLive(is: boolean): void;
  /** After every frame, with the direction of north in it, degrees clockwise. */
  drawn(north: number): void;
}
/** Durations of the animations, ms. */
const FLIGHT_MS = 620;
const TILT_MS = 700;
const ZOOM_MS = 420;
const NORTH_MS = 320;
/** Metres between heights of the fine and of the wide ground. */
const FINE_CELL = 110;
const WIDE_CELL = 600;
/** A smaller element has no size yet, px. */
const MIN_PX = 40;

export class ReliefView {
  readonly canvas = Object.assign(document.createElement('canvas'), { className: 'relief-canvas' });
  private readonly host: ReliefHost;
  private readonly animation: Animation;
  private painter: Painter | null;
  private orbit: Orbit = { yaw: -0.5, pitch: 0.55, d: 13, x: 0, y: 1.4, z: 0 };
  private gaze: Gaze = { yaw: 0, pitch: 0.12, zoom: 1 };
  private chase: Chase | null = null;
  /** Called at the end of a flight, however it ends. */
  private afterFlight: (() => void) | null = null;
  private world: World | null = null;
  private subject = '';
  private isFromLaunch = false;
  private el: HTMLElement | null = null;
  /** The first frame looks like the flat map, and so does the last one. */
  private isOpening = false;
  private isClosing = false;
  private frame = 0;
  private clock = 0;

  constructor(host: ReliefHost) {
    this.host = host;
    this.animation = new Animation({
      isStill: () => host.isStill(),
      isOnPage: () => this.el?.isConnected === true,
      draw: () => this.draw()
    });
    this.painter = this.startPainter();
    /* browsers drop the context of a page in the background and restore it later; a canvas without one is white */
    this.canvas.addEventListener('webglcontextlost', event => {
      event.preventDefault();
      this.painter = null;
      this.canvas.hidden = true;
      this.setLive(false);
    });
    this.canvas.addEventListener('webglcontextrestored', () => {
      this.painter = this.startPainter();
      this.canvas.hidden = false;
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
  /** WebGL is available. */
  get works3d(): boolean {
    return this.painter !== null;
  }
  /** Direction of the view, radians: behind a flight, from launch, or around the subject. */
  get yaw(): number {
    if (this.chase) return -this.chase.heading;
    return this.isFromLaunch ? this.gaze.yaw : this.orbit.yaw;
  }
  /** The position of the flight that is followed. */
  get flightPosition(): Vec3 | null {
    return this.chase?.at ?? null;
  }
  private setLive(is: boolean): void {
    this.el?.toggleAttribute('data-live', is);
    this.host.setLive(is);
  }

  show(el: HTMLElement): void {
    if (this.el !== el) {
      this.el = el;
      this.world = null;
      this.isOpening = !this.host.isStill();
      this.isClosing = false;
      this.fade(this.isOpening ? 0 : 1);
      el.prepend(this.canvas);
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
  /** Returns to the flat map, which takes input again at once, then calls `done`. Returns the position of the subject. */
  leave(done: (middle: Pos | null) => void): void {
    this.stopAnimations();
    const { world, orbit } = this;
    this.isClosing = true;
    this.setLive(false);
    if (!world || !this.el?.isConnected || this.host.isStill()) {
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
    const { isFromLaunch } = this;
    this.animation.start(NORTH_MS, share => {
      const yaw = mix(from, to, share);
      if (isFromLaunch) this.gaze = { ...this.gaze, yaw };
      else this.orbit = { ...this.orbit, yaw };
    });
  }
  /** Looks in a compass direction from launch. */
  face(degrees: number): void {
    this.gaze = { yaw: yawTowards(degrees, this.orbit.yaw), pitch: 0.16, zoom: 1 };
  }
  /** Follows a line of positions and heights for `ms`, `back` km behind. Touch ends it. `done` is always called. */
  followPath(path: readonly Vec3[], ms: number, back: number, step: (share: number) => void, done: () => void): void {
    this.stopAnimations();
    if (path.length < 3 || this.host.isStill()) {
      done();
      return;
    }
    const along = pathOf(path);
    const start = along(0);
    this.chase = { at: start.at, heading: start.course, distance: back };
    this.afterFlight = done;
    this.animation.start(
      ms,
      share => {
        if (!this.chase) return;
        const { at, course } = along(share);
        this.chase = { at: at, heading: steered(this.chase.heading, course), distance: back };
        step(share);
      },
      () => this.stopFollowing(),
      linear
    );
  }
  stopFollowing(): void {
    this.stopAnimations();
    this.redraw();
  }

  /* ---- input ---- */
  private listen(el: HTMLElement): void {
    new Gestures<Pos>(
      el,
      {
        placeAt: at => this.placeAt(at),
        touchStart: () => {
          const wasRiding = this.chase !== null;
          if (!this.isClosing) this.stopAnimations();
          return wasRiding;
        },
        drag: (dx, dy) => this.turnCamera(gazeTurned(this.gaze, dx, dy), turned(this.orbit, dx, dy)),
        pinch: (by, _, dx, dy) => {
          const zoomTo = zoomed(this.orbit, by);
          const { h } = this.host.size();
          this.turnCamera(gazeZoomed(this.gaze, by), this.world ? panned(this.world, zoomTo, dx, dy, h) : zoomTo);
        },
        zoom: by => this.turnCamera(gazeZoomed(this.gaze, by), zoomed(this.orbit, by)),
        tap: at => this.host.tap(at),
        doubleTap: at => this.closer(at),
        release: () => {}
      },
      { buttons: '[data-act]' }
    );
  }
  /** On launch the view turns, outside the camera moves. */
  private turnCamera(gaze: Gaze, orbit: Orbit): void {
    if (this.isClosing) return;
    if (this.isFromLaunch) this.gaze = gaze;
    else this.orbit = orbit;
    this.redraw();
  }
  /** The place under a tap. None from launch, and none on the way back to the flat map. */
  private placeAt([x, y]: Point): Pos | null {
    return this.isFromLaunch || this.isClosing ? null : this.groundAt(x, y);
  }
  private closer(spot: Point): void {
    const { world, orbit } = this;
    const at = this.placeAt(spot);
    if (!world || !at) return;
    const [x, y, z] = world.toPoint(...at, world.land(...at));
    this.moveCamera(orbit, { ...orbit, x, y, z, d: Math.max(3.5, orbit.d * 0.55) }, ZOOM_MS);
  }

  /* ---- movement ---- */
  private fade(opacity: number): void {
    this.canvas.style.setProperty('opacity', String(opacity));
  }
  /** Stops all animations. */
  private stopAnimations(): void {
    this.animation.stop();
    this.fade(1);
    if (!this.chase) return;
    this.chase = null;
    this.afterFlight?.();
  }
  private moveCamera(from: Orbit, to: Orbit, ms: number): void {
    this.animation.start(ms, share => {
      this.orbit = between(from, to, share);
    });
  }
  /** Between the flat map and the 3D view: the picture fades where the map takes over. */
  private tilt(from: Orbit, to: Orbit, way: 'up' | 'down', done: () => void): void {
    this.orbit = from;
    this.animation.start(
      TILT_MS,
      share => {
        this.orbit = between(from, to, share);
        this.fade(clamp((way === 'up' ? share : 1 - share) * 14));
      },
      done
    );
  }
  private middleOf(world: World): Pos {
    const [x, y] = world.fromPoint([this.orbit.x, 0, this.orbit.z]);
    return [x, y];
  }
  private flatOrbit(world: World, at?: Pos): Orbit {
    const { x, y, k } = this.host.flat();
    return flatOrbit(world, at ?? [x, y], k, this.host.size().h, this.orbit);
  }

  /* ---- the picture ---- */
  private groundAround(at: Pos): readonly [fine: Relief, wide: Relief] | 'coming' | 'lost' {
    const fine = this.host.relief(squareAround(at, FINE / 2), FINE_CELL);
    const wide = this.host.relief(squareAround(at, WIDE / 2), WIDE_CELL);
    if (fine === 'lost' || wide === 'lost') return 'lost';
    return fine === 'coming' || wide === 'coming' ? 'coming' : [fine, wide];
  }
  /** The ground of the subject, null while it loads. */
  private prepareWorld(): World | null {
    const subject = this.host.subject();
    if (this.world && (subject.id === this.subject || this.isClosing)) return this.updated(this.world);
    if (!this.isOpening) this.stopAnimations();
    const ground = this.groundAround(subject.at);
    if (ground === 'lost') this.host.failed();
    if (typeof ground === 'string') return null;
    const old = this.world;
    this.world = new World(subject.at, ...ground);
    this.subject = subject.id;
    this.moveTo(subject, this.world, old);
    return this.world;
  }
  /** Loads the same ground again, because failed tiles may have loaded since. */
  private updated(world: World): World {
    const ground = this.groundAround(world.middle);
    if (typeof ground === 'string' || world.isMadeOf(...ground)) return world;
    this.world = new World(world.middle, ...ground);
    return this.world;
  }
  /** Moves the camera to a new subject. */
  private moveTo({ at, far, along, pitch, up = 0 }: Subject, world: World, old: World | null): void {
    const { orbit } = this;
    const [x, y, z] = world.toPoint(...at, world.land(...at));
    const yaw = along === null ? orbit.yaw : yawTowards(along, orbit.yaw);
    const goal: Orbit = { yaw, pitch, d: far, x, y: y + up, z };
    if (this.isOpening) {
      this.isOpening = false;
      this.tilt(this.flatOrbit(world), goal, 'up', () => this.fade(1));
    } else if (!old || this.host.isStill()) this.orbit = goal;
    else {
      /* continue from the current camera, in the coordinates of the new world */
      const [east, , south] = world.toPoint(...this.middleOf(old), 0);
      this.orbit = { ...orbit, x: east, z: south };
      this.moveCamera(this.orbit, goal, FLIGHT_MS);
    }
  }
  /** Hidden by a ridge. */
  private isHidden(world: World, eye: Vec3, point: Vec3): boolean {
    for (let i = 1; i < 26; i++) {
      const [x, y, z] = world.fromPoint(blend(eye, point, i / 26));
      const ground = world.ground(x, y);
      if (ground !== null && ground > z + 45) return true;
    }
    return false;
  }
  /** The ground at a position on the screen. */
  groundAt(px: number, py: number): Pos | null {
    const { world } = this;
    if (!world) return null;
    const scene = this.host.scene(world);
    const { w, h } = this.host.size();
    const { axes, eye, tan } = poseOf(world, this.orbit, this.gaze, scene.launchView, this.chase);
    const right = ((px / w) * 2 - 1) * tan * (w / h);
    const up = (1 - (py / h) * 2) * tan;
    const way = ([0, 1, 2] as const).map(i => axes.x[i] * right + axes.y[i] * up - axes.z[i]);
    const length = Math.hypot(...way);
    const out = (far: number): Vec3 =>
      world.fromPoint([0, 1, 2].map(i => eye[i]! + (way[i]! / length) * far) as unknown as Vec3);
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
  private resizeCanvas(w: number, h: number): void {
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
    if (!painter || w < MIN_PX || h < MIN_PX) return;
    const world = this.prepareWorld();
    this.el?.toggleAttribute('data-waits', !world);
    if (!world) return;
    const scene = this.host.scene(world);
    this.resizeCanvas(w, h);
    this.isFromLaunch = scene.launchView !== null;
    const pose = poseOf(world, this.orbit, this.gaze, scene.launchView, this.chase);
    const shared = painter.paint({ scene, world, pose, w, h });
    const context = this.contextFor(world, pose, shared.camera, w, h);
    const { flat, free, moves } = scene.build(context);
    painter.flat(flat, shared, false);
    painter.flat(free, shared, true);
    scene.drawLabels(context);
    this.setLive(!this.isClosing);
    this.host.drawn(this.yaw * DEG);
    if (moves && !this.host.isStill()) this.redraw();
  }
  private contextFor(world: World, pose: Pose, camera: Mat4, w: number, h: number): FrameContext {
    const now = performance.now();
    const dt = this.host.isStill() ? 0 : clamp((now - this.clock) / 1000, 0, 0.05);
    this.clock = now;
    return {
      ...pose,
      world,
      dt,
      w,
      h,
      toScreen: point => {
        const seen = project(camera, point);
        if (!seen || Math.abs(seen[0]) >= 1.05 || Math.abs(seen[1]) >= 1.05) return null;
        return [((seen[0] + 1) / 2) * w, ((1 - seen[1]) / 2) * h, seen[2]];
      },
      isHidden: point => this.isHidden(world, pose.eye, point)
    };
  }
}
