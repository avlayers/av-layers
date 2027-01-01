/**
 * The map on the screen: land, transparent canvases over it, a camera, and touch and mouse input. A change requests a frame, and the host
 * draws on the canvases.
 */
import type { Pos, View } from '@av/pilot';
import { clamp } from '@av/air/math';
import { durations, type LandTheme } from '@av/tokens';
import {
  clampView,
  edges,
  toScreen,
  toWorld,
  viewBounds,
  WHOLE_WORLD,
  zoomAt,
  type Range,
  type Size
} from './camera.ts';
import { Gestures, type Drag, type Point, type TapGuard } from './gestures.ts';
import type { Name } from './names.ts';

/** The tiles of satellite pictures: their address, their size in px, and the deepest zoom that has any. */
export interface Photo {
  readonly tiles: string;
  readonly size: number;
  readonly deepest: number;
}
export interface Credit {
  readonly name: string;
  readonly what: string;
  readonly url: string;
}
/** The land. MapLibre draws the real one, a canvas the sample. */
export interface Ground {
  readonly el: HTMLElement;
  readonly range: Range;
  readonly credits: readonly Credit[];
  resize(width: number, height: number, density: number): void;
  /** Synchronous, so the land and the canvases move together. */
  draw(view: View, size: Size): void;
  /** Satellite pictures belong to the look `sat`; null shows the relief below them. */
  look(look: LandTheme, photo?: Photo | null): void;
  /** Towns and summits near the view. */
  names(): readonly Name[];
  /** Calls back when tiles have changed it. */
  onChange?(listener: () => void): void;
}

/** Canvases from the bottom up. Names and numbers are above the wind trails. */
const SHEETS = ['colours', 'lines', 'flow', 'top'] as const;
type Sheet = (typeof SHEETS)[number];
/** What a frame draws: everything, or only what keeps clear of the panes: marks, names and numbers. */
export type Parts = 'all' | 'labels';
/** Something on the map that can be dragged. */
export type MapDrag = Drag<Pos>;
interface MapHandlers {
  /** Capture the view that should receive a delayed tap. */
  tapGuard?(): TapGuard;
  /** A tap on the map. */
  tap(at: Pos): void;
  /** A tap on a mark, or Enter. */
  pressMark(mark: HTMLElement): void;
  /** A long press on the map. */
  longPress(at: Pos): void;
  /** What a drag from here moves; null moves the map. */
  startDrag?(mark: HTMLElement | null, at: Pos): MapDrag | null;
  /** Touch or mouse has taken over the map. */
  moved?(): void;
  /** The map is at rest. */
  settled?(): void;
  /** Reduced motion: no throws and no cross-fades. */
  isStill(): boolean;
}

/** The map is at rest after this long without a movement, ms. */
const REST_MS = 90;
/** A thrown map slows down over this time, ms. The least speed of a throw, and the speed at which it stops, px/ms. */
const GLIDE_MS = 240;
const MIN_THROW = 0.25;
const MIN_SPEED = 0.02;
/** Longest frame of a glide, ms, so it continues where it was after a pause. */
const FRAME_MS = 40;
/** Zoom factor of a double tap. */
const DOUBLE_TAP_ZOOM = 1.9;
/** Device pixels per CSS pixel, at most. Names need the most. */
const MAX_DENSITY = { top: 3, others: 2 };

export class Stage {
  readonly el: HTMLElement;
  /** Marks are buttons in here. */
  readonly marks: HTMLElement;
  readonly view: View;
  size: Size = { w: 0, h: 0, below: 0 };
  /** True while touch or mouse moves the map. */
  busy = false;
  private readonly sheets = {} as Record<Sheet, CanvasRenderingContext2D>;
  /** Canvases without a drawing. They are hidden, because every visible one costs time in each frame. */
  private readonly blank = new Set<Sheet>();
  /** Device pixels per CSS pixel: of the screen, and of each canvas. */
  private density = 0;
  private readonly densities = {} as Record<Sheet, number>;
  private ground: Ground | null = null;
  /** The land has changed since its last drawing. */
  private hasNewLand = false;
  private frame = 0;
  private afterFrame: (() => void) | undefined;
  /** What the next frame has to draw. */
  private parts: Parts = 'labels';
  private glide = 0;
  private restTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly paint: (stage: Stage, parts: Parts) => void;
  private readonly handlers: MapHandlers;

  constructor(view: View, handlers: MapHandlers, paint: (stage: Stage, parts: Parts) => void) {
    this.view = view;
    this.handlers = handlers;
    this.paint = paint;
    this.el = Object.assign(document.createElement('div'), { className: 'map-stage' });
    this.el.dataset['map'] = '';
    for (const name of SHEETS) {
      const canvas = document.createElement('canvas');
      canvas.dataset['sheet'] = name;
      canvas.setAttribute('aria-hidden', 'true');
      this.sheets[name] = canvas.getContext('2d')!;
      this.el.append(canvas);
    }
    this.marks = Object.assign(document.createElement('div'), { className: 'map-marks' });
    this.el.append(this.marks);
    new Gestures<Pos>(
      this.el,
      {
        placeAt: at => this.toWorld(...at),
        touchStart: () => this.stop(),
        drag: (dx, dy) => this.pan(dx, dy),
        pinch: (by, middle, dx, dy) => {
          this.pan(dx, dy);
          this.zoom(by, ...middle);
        },
        zoom: (by, at) => this.zoom(by, ...(at ?? [])),
        ...(handlers.tapGuard && { tapGuard: handlers.tapGuard }),
        tap: at => handlers.tap(at),
        pressMark: mark => handlers.pressMark(mark),
        doubleTap: at => this.zoom(DOUBLE_TAP_ZOOM, ...at),
        longPress: at => handlers.longPress(at),
        startDrag: (mark, at) => handlers.startDrag?.(mark, at) ?? null,
        release: velocity => this.release(velocity)
      },
      { marks: '[data-mark]' }
    );
    /* draw a new size before the browser shows the old one stretched */
    new ResizeObserver(() => {
      this.measure();
      this.draw();
    }).observe(this.el);
  }

  /** Called once: the land takes a while to load. */
  use(ground: Ground): void {
    this.ground = ground;
    this.el.prepend(ground.el);
    ground.onChange?.(() => {
      this.hasNewLand = true;
      this.request('labels');
    });
    this.size = { ...this.size, w: 0, h: 0 };
    this.measure();
  }
  get land(): Ground | null {
    return this.ground;
  }
  /** Without land, or before it has loaded, the marks are on a plain background. */
  get range(): Range {
    return this.ground?.range ?? WHOLE_WORLD;
  }
  /** Whether a retained picture needs repainting, even at the same size. */
  isBlank(name: Sheet): boolean {
    return this.blank.has(name);
  }
  /** A canvas to draw on. Call it only if there is something to draw. */
  sheet(name: Sheet): CanvasRenderingContext2D {
    const c = this.sheets[name];
    if (this.blank.delete(name)) {
      const d = this.densities[name]!;
      c.setTransform(d, 0, 0, d, 0, 0);
      c.clearRect(0, 0, this.size.w, this.size.h);
    }
    return c;
  }
  clear(name: Sheet): void {
    this.blank.add(name);
  }
  /** Draws in world units. `k` is px per unit, for line widths. */
  world(name: Sheet, draw: (c: CanvasRenderingContext2D, k: number) => void): void {
    const c = this.sheet(name);
    const d = this.densities[name]!;
    const { k } = this.view;
    const [x, y] = this.at(0, 0);
    c.save();
    c.setTransform(d * k, 0, 0, d * k, d * x, d * y);
    draw(c, k);
    c.restore();
  }

  at(x: number, y: number): [number, number] {
    return toScreen(this.view, this.size, x, y);
  }
  toWorld(px: number, py: number): Pos {
    return toWorld(this.view, this.size, px, py);
  }
  bounds(margin = 0): [number, number, number, number] {
    return viewBounds(this.view, this.size, margin);
  }

  /** Takes the size of the element. */
  measure(): void {
    const w = this.el.clientWidth;
    const h = this.el.clientHeight;
    const density = Math.max(1, devicePixelRatio || 1);
    if (!w || !h) return;
    if (w !== this.size.w || h !== this.size.h || density !== this.density) {
      this.density = density;
      this.size = { ...this.size, w, h };
      for (const name of SHEETS) {
        const { canvas } = this.sheets[name];
        const sharp = Math.min(density, name === 'top' ? MAX_DENSITY.top : MAX_DENSITY.others);
        this.densities[name] = sharp;
        canvas.width = Math.round(w * sharp);
        canvas.height = Math.round(h * sharp);
        /* a new size empties a canvas and resets its scale, which `sheet` sets */
        this.blank.add(name);
      }
      this.ground?.resize(w, h, Math.min(MAX_DENSITY.others, density));
    }
    this.redraw();
  }
  /** Pixels a pane covers. */
  cover(by: Pick<Size, 'below' | 'beside' | 'behind'>): void {
    const { below, beside } = this.size;
    this.size = { ...this.size, ...by };
    this.request(by.below === below && by.beside === beside ? 'labels' : 'all');
  }

  /** Below another view its marks cannot get the focus, and it follows that view also out of its range. */
  setCovered(is: boolean): void {
    this.marks.inert = is;
    if (!is) this.redraw();
  }

  /** Repeated requests share one frame and its completion, even when drawing is skipped. */
  redraw(finish?: () => void): void {
    if (finish) this.afterFrame = finish;
    this.request('all');
  }
  private request(parts: Parts): void {
    if (parts === 'all') this.parts = parts;
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      const finish = this.afterFrame;
      this.afterFrame = undefined;
      try {
        this.draw(this.parts);
      } finally {
        finish?.();
      }
    });
  }
  draw(asked: Parts = 'all'): void {
    if (!this.size.w || !this.el.isConnected) return;
    this.parts = 'labels';
    const parts = this.clamp() ? 'all' : asked;
    if (parts === 'all' || this.hasNewLand) this.ground?.draw(this.view, this.size);
    this.hasNewLand = false;
    this.paint(this, parts);
    for (const name of SHEETS) this.sheets[name].canvas.hidden = this.isBlank(name);
  }
  /** Keeps the view in its range. Returns whether that has moved the map. */
  private clamp(): boolean {
    if (this.marks.inert) return false;
    const { x, y, k } = this.view;
    clampView(this.view, this.size, this.range);
    return x !== this.view.x || y !== this.view.y || k !== this.view.k;
  }
  /** Cross-fades a canvas from what it shows now to what it shows next. */
  crossFade(name: Sheet): void {
    if (this.handlers.isStill() || !this.size.w) return;
    const { canvas } = this.sheets[name];
    const copy = canvas.cloneNode() as HTMLCanvasElement;
    copy.getContext('2d')!.drawImage(canvas, 0, 0);
    canvas.after(copy);
    copy.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: durations.fade,
      easing: 'ease-in-out',
      fill: 'forwards'
    });
    setTimeout(() => copy.remove(), durations.fade);
  }
  zoom(factor: number, px = edges(this.size)[0] / 2, py = edges(this.size)[1] / 2): void {
    this.takeOver();
    zoomAt(this.view, this.size, this.range, px, py, factor);
    this.rest();
    this.redraw();
  }
  /** Moves the map like a finger that moves by this distance, px. */
  drag(dx: number, dy: number): void {
    this.pan(dx, dy);
    this.rest();
  }

  /* ---- movement ---- */
  private pan(dx: number, dy: number): void {
    this.takeOver();
    this.view.x -= dx / this.view.k;
    this.view.y -= dy / this.view.k;
    this.redraw();
  }
  /** Reports the start of a movement, so animations of the camera end. */
  private takeOver(): void {
    if (this.busy) return;
    this.busy = true;
    this.handlers.moved?.();
  }
  private release([vx, vy]: Point): void {
    if (Math.hypot(vx, vy) > MIN_THROW && !this.handlers.isStill()) this.continueGlide(vx, vy, performance.now());
    else this.rest();
  }
  /** A thrown map slows down. */
  private continueGlide(vx: number, vy: number, before: number): void {
    this.glide = requestAnimationFrame(now => {
      /* the time of a frame can be earlier than that of the touch before it */
      const ms = clamp(now - before, 0, FRAME_MS);
      const left = Math.exp(-ms / GLIDE_MS);
      this.pan(vx * ms, vy * ms);
      if (Math.hypot(vx, vy) * left > MIN_SPEED) {
        this.continueGlide(vx * left, vy * left, now);
        return;
      }
      this.glide = 0;
      this.rest();
    });
  }
  /** Returns whether the map was moving. */
  private stop(): boolean {
    const wasGliding = this.glide !== 0;
    cancelAnimationFrame(this.glide);
    this.glide = 0;
    return wasGliding;
  }
  private rest(): void {
    clearTimeout(this.restTimer);
    this.restTimer = setTimeout(() => {
      this.busy = false;
      this.handlers.settled?.();
      this.redraw();
    }, REST_MS);
  }
}
