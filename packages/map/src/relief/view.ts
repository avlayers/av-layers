/**
 * The 3D view with the sun of the hour. One finger turns, two fingers zoom and move, as does the right mouse button; a tap selects a place. The host supplies a scene; this
 * file connects camera, input and painter.
 */
import type { Pos, View } from '@av/pilot';
import { clamp, RAD } from '@av/air/math';
import { Gestures, type Point } from '../gestures.ts';
import { scaleOf, type Pose, type PictureSize } from './camera.ts';
import { project, type Mat4 } from './gl.ts';
import { Painter } from './painter.ts';
import { groundAt, isHidden } from './pick.ts';
import { Rig } from './rig.ts';
import type { FrameContext, ReliefScene, Subject } from './scene.ts';
import { groundAround, World, type ReadHeights } from './world.ts';

/** What the picture shows. */
export interface Sight {
  /** The place it looks at, and the scale there, px per unit. */
  readonly middle: Pos;
  readonly scale: number;
  /** Direction of north, degrees clockwise. */
  readonly north: number;
  /** Whether a place is in the picture. */
  has(at: Pos): boolean;
}
interface ReliefHost {
  subject(): Subject;
  /** What the picture shows, asked for after `redraw` and for other ground. Between two scenes only the camera and the wind move. */
  scene(world: World): ReliefScene;
  /** Heights of a box, about `cell` metres apart. The host requests a new frame when they arrive. */
  readonly relief: ReadHeights;
  /** The ground could not be loaded: there is no picture. */
  failed(): void;
  /** The view of the flat map, where the animation starts. */
  flat(): View;
  size(): PictureSize;
  clouds(): Promise<TexImageSource | null>;
  tap(at: Pos): void;
  /** The pilot moved over the land. */
  moved(): void;
  /** Ends a flight at the touch of a finger. False without one. */
  stopsFlight(): boolean;
  isStill(): boolean;
  /** After every frame in which the picture covers the flat map. Null when it does not any more: then the flat map takes the input. */
  shows(sight: Sight | null): void;
  /** After every scene draw or early-return draw attempt (not on cached-scene animation frames). */
  afterDraw?(): void;
}
/** A smaller element has no size yet, px. */
const MIN_PX = 40;
/** Longest frame, s, so movements continue where they were after a pause. */
const LONGEST = 0.05;
/** Least time between two streak frames, ms, matching the 2D wind trails on 120 Hz screens. */
const LEAST_STEP_MS = 12;

export class ReliefView {
  readonly canvas = Object.assign(document.createElement('canvas'), { className: 'relief-canvas' });
  private readonly host: ReliefHost;
  private readonly rig: Rig;
  private painter: Painter | null;
  private world: World | null = null;
  /** Null when it has to be made again. */
  private scene: ReliefScene | null = null;
  /** The camera for which the painter's static shapes were built. */
  private builtCamera: Mat4 | null = null;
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
      this.tell(null);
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
  /** The camera still looks at the place where the view opened. */
  get isAtStart(): boolean {
    return this.world !== null && this.rig.isAtStart(this.world);
  }
  private tell(sight: Sight | null): void {
    this.el?.toggleAttribute('data-live', sight !== null);
    this.host.shows(sight);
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
    this.scene = null;
    this.request();
  }
  private request(): void {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      if (!this.el?.isConnected) return;
      if (this.scene && performance.now() - this.clock <= LEAST_STEP_MS) {
        this.request();
        return;
      }
      this.draw();
    });
  }
  /** Tilts back to the flat map, which takes input again at once, then calls `done`. */
  leave(done: () => void): void {
    this.rig.stop();
    const { world } = this;
    this.isClosing = true;
    this.tell(null);
    if (world && this.el?.isConnected && !this.host.isStill()) this.rig.sink(world, done);
    else done();
  }
  /** Its element leaves the page: every movement ends. */
  hide(): void {
    if (this.frame) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
    this.rig.stop();
    this.tell(null);
    this.el = null;
  }
  /** Moves the camera to the subject again. */
  aim(): void {
    this.subject = '';
    this.redraw();
  }
  north(): void {
    this.rig.north();
  }
  /** Looks in a compass direction from launch. */
  face(degrees: number): void {
    this.rig.face(degrees);
  }
  /** Turns like a finger that moves by this distance, px. */
  turn(dx: number, dy: number): void {
    this.move(() => this.rig.turn(dx, dy));
  }
  /** Moves over the land like a finger that moves it by this distance, px. */
  pan(dx: number, dy: number): void {
    this.move(() => {
      if (!this.world) return;
      this.rig.pan(this.world, dx, dy);
      this.host.moved();
    });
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
          if (!this.isClosing) this.rig.stop();
          return this.host.stopsFlight();
        },
        drag: (dx, dy) => this.turn(dx, dy),
        slide: (dx, dy) => this.pan(dx, dy),
        pinch: (by, _, dx, dy) => {
          this.zoom(by);
          this.pan(dx, dy);
        },
        zoom: by => this.zoom(by),
        tap: at => this.host.tap(at),
        doubleTap: spot => {
          const { world } = this;
          const at = this.placeAt(spot);
          if (world && at) this.rig.closer(world, at);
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
  /** The ground of the subject, null while it loads. */
  private prepareWorld(): World | null {
    const subject = this.host.subject();
    if (this.world && (subject.id === this.subject || this.isClosing)) return this.updated(this.world);
    if (!this.isOpening) this.rig.stop();
    const ground = groundAround(subject.at, this.host.relief);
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
  /** The same ground with the tiles that have loaded since. The change takes time, so it waits for the end of a flight. */
  private updated(world: World): World {
    const ground = groundAround(world.middle, this.host.relief);
    if (typeof ground === 'string' || this.rig.isFlying || world.isMadeOf(...ground)) return world;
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
    let shouldNotify = true;
    try {
      const { painter } = this;
      const size = this.host.size();
      const { w, h } = size;
      if (!painter || w < MIN_PX || h < MIN_PX) return;
      const { world: before } = this;
      const world = this.prepareWorld();
      this.el?.toggleAttribute('data-waits', !world);
      if (!world) return;
      if (!this.scene || world !== before) {
        this.scene = this.host.scene(world);
        this.builtCamera = null;
      } else {
        shouldNotify = false;
      }
      const { scene } = this;
      this.resizeCanvas(w, h);
      const dt = this.tick();
      const pose = this.rig.poseIn(world, scene, dt);
      this.pose = pose;
      const shared = painter.paint({ scene, world, pose, size });
      const { camera } = shared;
      const context = this.contextFor(world, pose, camera, size);
      const moving = scene.moving(context, dt);
      if (!this.builtCamera?.every((v, i) => v === camera[i])) {
        painter.setShapes(scene.build(context));
        this.builtCamera = camera;
      }
      painter.flat(moving, shared, false);
      painter.drawShapes(shared);
      if (!this.isClosing) this.tell(this.sightOf(world, pose, context));
      if (moving.length && !this.host.isStill()) this.request();
    } finally {
      if (shouldNotify) this.host.afterDraw?.();
    }
  }
  private sightOf(world: World, pose: Pose, { h, toScreen }: FrameContext): Sight {
    const [x, y] = pose.isFromLaunch ? world.fromPoint(pose.eye) : this.rig.middleIn(world);
    return {
      middle: [x, y],
      scale: scaleOf(pose, h) / world.units,
      north: this.rig.yaw / RAD,
      has: at => world.ground(...at) !== null && toScreen(world.toPoint(...at, world.land(...at))) !== null
    };
  }
  /** Seconds since the last frame, at most `LONGEST`, and 0 with reduced motion. */
  private tick(): number {
    const now = performance.now();
    const dt = this.host.isStill() ? 0 : clamp((now - this.clock) / 1000, 0, LONGEST);
    this.clock = now;
    return dt;
  }
  private contextFor(world: World, pose: Pose, camera: Mat4, { w, h }: PictureSize): FrameContext {
    return {
      ...pose,
      world,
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
