/**
 * The 3D view with the sun of the hour. One finger turns, two fingers zoom and move, a tap selects a place. The host supplies a scene; this
 * file connects camera, input and painter.
 */
import { squareAround, type Box, type Pos, type Relief } from '@av/pilot';
import { clamp, RAD } from '@av/sky/math';
import type { View } from '../camera.ts';
import { Gestures, type Point } from '../gestures.ts';
import type { Pose } from './camera.ts';
import { project, type Mat4, type Vec3 } from './gl.ts';
import { Painter } from './painter.ts';
import { groundAt, isHidden } from './pick.ts';
import { Rig } from './rig.ts';
import type { FrameContext, ReliefScene, Subject } from './scene.ts';
import { FINE, WIDE, World } from './world.ts';

interface ReliefHost {
  subject(): Subject;
  scene(world: World): ReliefScene;
  /** Heights of a box, about `cell` metres apart. The host requests a new frame when they arrive. */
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
/** Metres between heights of the fine and of the wide ground. */
const FINE_CELL = 110;
const WIDE_CELL = 600;
/** A smaller element has no size yet, px. */
const MIN_PX = 40;

export class ReliefView {
  readonly canvas = Object.assign(document.createElement('canvas'), { className: 'relief-canvas' });
  private readonly host: ReliefHost;
  private readonly rig: Rig;
  private painter: Painter | null;
  private world: World | null = null;
  private subject = '';
  /** The camera of the last frame. */
  private pose: Pose | null = null;
  private el: HTMLElement | null = null;
  /** The first frame looks like the flat map, and so does the last one. */
  private isOpening = false;
  private isClosing = false;
  private frame = 0;
  private clock = 0;

  constructor(host: ReliefHost) {
    this.host = host;
    this.rig = new Rig({
      flat: () => host.flat(),
      size: () => host.size(),
      isStill: () => host.isStill(),
      isOnPage: () => this.el?.isConnected === true,
      draw: () => this.draw(),
      fade: opacity => this.canvas.style.setProperty('opacity', String(opacity))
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
  /** Direction of the view, radians. */
  get yaw(): number {
    return this.rig.yaw;
  }
  /** The position of the flight that is followed. */
  get flightPosition(): Vec3 | null {
    return this.rig.flightPosition;
  }
  /** The place it looks at from outside; null without a picture. */
  get middle(): Pos | null {
    return this.world && this.rig.middleIn(this.world);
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
      this.canvas.style.setProperty('opacity', this.isOpening ? '0' : '1');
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
    this.rig.stop();
    const { world, middle } = this;
    this.isClosing = true;
    this.setLive(false);
    const end = (): void => {
      this.el = null;
      done(middle);
    };
    if (world && this.el?.isConnected && !this.host.isStill()) this.rig.sink(world, end);
    else end();
  }
  north(): void {
    this.rig.north();
  }
  /** Looks in a compass direction from launch. */
  face(degrees: number): void {
    this.rig.face(degrees);
  }
  /** Follows a line of positions and heights for `ms`, `back` km behind. Touch ends it. `done` is always called. */
  followPath(path: readonly Vec3[], ms: number, back: number, step: (share: number) => void, done: () => void): void {
    this.rig.follow(path, ms, back, step, () => {
      done();
      this.redraw();
    });
  }
  stopFollowing(): void {
    this.rig.stop();
  }
  /** Turns like a finger that moves by this distance, px. */
  turn(dx: number, dy: number): void {
    this.move(() => this.rig.turn(dx, dy));
  }
  zoom(by: number): void {
    this.move(() => this.rig.zoom(by));
  }

  /* ---- input ---- */
  private listen(el: HTMLElement): void {
    new Gestures<Pos>(
      el,
      {
        placeAt: at => this.placeAt(at),
        touchStart: () => {
          const wasFlying = this.rig.flightPosition !== null;
          if (!this.isClosing) this.rig.stop();
          return wasFlying;
        },
        drag: (dx, dy) => this.turn(dx, dy),
        pinch: (by, _, dx, dy) =>
          this.move(() => {
            this.rig.zoom(by);
            if (this.world) this.rig.pan(this.world, dx, dy);
          }),
        zoom: by => this.zoom(by),
        tap: at => this.host.tap(at),
        doubleTap: spot => {
          const { world } = this;
          const at = this.placeAt(spot);
          if (world && at) this.rig.closer(world.toPoint(...at, world.land(...at)));
        },
        release: () => {}
      },
      { buttons: '[data-act]' }
    );
  }
  private move(change: () => void): void {
    if (this.isClosing) return;
    this.rig.stop();
    change();
    this.redraw();
  }
  /** The place under a tap. None from launch, and none on the way back to the flat map. */
  private placeAt(point: Point): Pos | null {
    const { world, pose } = this;
    if (!world || !pose || pose.isFromLaunch || this.isClosing) return null;
    return groundAt(world, pose, point, this.host.size());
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
    if (!this.isOpening) this.rig.stop();
    const ground = this.groundAround(subject.at);
    if (ground === 'lost') this.host.failed();
    if (typeof ground === 'string') return null;
    const old = this.world;
    this.world = new World(subject.at, ...ground);
    this.subject = subject.id;
    if (this.isOpening) this.rig.rise(subject, this.world);
    else this.rig.goTo(subject, this.world, old);
    this.isOpening = false;
    return this.world;
  }
  /** Loads the same ground again, because failed tiles may have loaded since. */
  private updated(world: World): World {
    const ground = this.groundAround(world.middle);
    if (typeof ground === 'string' || world.isMadeOf(...ground)) return world;
    this.world = new World(world.middle, ...ground);
    return this.world;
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
    const pose = this.rig.poseIn(world, scene.launchView);
    this.pose = pose;
    const shared = painter.paint({ scene, world, pose, w, h });
    const context = this.contextFor(world, pose, shared.camera, w, h);
    const { flat, free, moves } = scene.build(context);
    painter.flat(flat, shared, false);
    painter.flat(free, shared, true);
    scene.drawLabels(context);
    this.setLive(!this.isClosing);
    this.host.drawn(this.yaw / RAD);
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
      isHidden: point => isHidden(world, pose.eye, point)
    };
  }
}
