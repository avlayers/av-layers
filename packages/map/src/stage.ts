/**
 * The map on the screen: a ground, transparent sheets over it, one camera and the fingers that move it. It draws at most once per frame and
 * only when something changed. What lies on the sheets is the host's business.
 */
import type { Pos } from '@av/pilot';
import {
  clampView,
  edges,
  toScreen,
  toWorld,
  viewBounds,
  WHOLE_WORLD,
  zoomAt,
  type Range,
  type Size,
  type View
} from './camera.ts';
import { Fingers, type Drag, type Spot } from './fingers.ts';
import type { Name } from './names.ts';

export type GroundLook = 'stone' | 'chart' | 'classic' | 'slate' | 'sat';
export interface Credit {
  readonly name: string;
  readonly url: string;
}
/** The land itself. MapLibre draws the real one, a plain canvas the sample. */
export interface Ground {
  readonly el: HTMLElement;
  readonly range: Range;
  readonly credits: readonly Credit[];
  resize(width: number, height: number, density: number): void;
  /** Puts this view on the screen before it returns, so land and sheets never drift apart. */
  draw(view: View, size: Size): void;
  look(look: GroundLook): void;
  /** A square of the land as a picture `size` pixels wide, for the view from the side. Without it that view paints the land by height. */
  picture?(box: readonly [number, number, number, number], size: number): HTMLCanvasElement;
  /** Towns and summits around the view. */
  names(): readonly Name[];
  /** Land that comes in pieces tells when there is more of it. */
  onChange?(listener: () => void): void;
  destroy(): void;
}

/** Sheets from the ground up. Names and numbers lie above the moving wind, so nothing strikes through them. */
const SHEETS = ['colours', 'lines', 'flow', 'top'] as const;
type Sheet = (typeof SHEETS)[number];
/** Something of the map that a finger takes along. */
export type MapDrag = Drag<Pos>;
interface MapHands {
  /** A tap on bare ground. */
  tap(at: Pos): void;
  /** A tap on a mark, or Enter. */
  press(mark: HTMLElement): void;
  /** A finger that waits on bare ground. */
  hold(at: Pos): void;
  /** Something a finger can take along; null lets the map move. */
  take?(mark: HTMLElement | null, at: Pos): MapDrag | null;
  /** A finger or the wheel took the map: nobody else steers it now. */
  moved?(): void;
  /** The map came to rest. */
  settled?(): void;
}

/** The map is at rest after this long without a movement, ms. */
const REST_MS = 90;
/** A thrown map slows down over this time, ms, from at least this speed to that one, pixels a millisecond. */
const GLIDE_MS = 240;
const THROWN = 0.25;
const STOPPED = 0.02;
/** Longest frame of a glide, ms: after a pause it goes on where it was. */
const FRAME_MS = 40;
/** Growth for two taps. */
const TWICE = 1.9;
/** One picture melts into the next in this time, ms. */
const MELT_MS = 300;
/** Pixels on the screen for one on a sheet, at most. Names need to be the sharpest. */
const SHARP = { top: 3, others: 2 };
const calm = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export class Stage {
  readonly el: HTMLElement;
  /** Marks live here as real buttons. */
  readonly marks: HTMLElement;
  readonly view: View;
  size: Size = { w: 0, h: 0, below: 0 };
  /** Set while a finger moves the map; marks then only follow. */
  busy = false;
  private readonly sheets = {} as Record<Sheet, CanvasRenderingContext2D>;
  /** Pixels of the phone for one of the page: on the whole, and on each sheet. */
  private density = 0;
  private readonly densities = {} as Record<Sheet, number>;
  private ground: Ground | null = null;
  private frame = 0;
  private glide = 0;
  private resting: ReturnType<typeof setTimeout> | undefined;
  private readonly paint: (stage: Stage) => void;
  private readonly hands: MapHands;

  constructor(view: View, hands: MapHands, paint: (stage: Stage) => void) {
    this.view = view;
    this.hands = hands;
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
    new Fingers<Pos>(
      this.el,
      {
        aim: at => this.back(...at),
        begin: () => this.stop(),
        drag: (dx, dy) => {
          this.steer();
          this.pan(dx, dy);
        },
        pinch: (by, [x, y], dx, dy) => {
          this.steer();
          this.pan(dx, dy);
          this.zoom(by, x, y);
        },
        zoom: (by, at) => {
          this.steer();
          this.zoom(by, ...(at ?? []));
        },
        tap: at => hands.tap(at),
        press: mark => hands.press(mark),
        twice: at => this.zoom(TWICE, ...at),
        hold: at => hands.hold(at),
        take: (mark, at) => hands.take?.(mark, at) ?? null,
        release: velocity => this.release(velocity)
      },
      { marks: '[data-mark]' }
    );
    /* the page around it decides how large the map is; a new size is drawn before anybody sees the old one stretched */
    new ResizeObserver(() => {
      this.measure();
      this.draw();
    }).observe(this.el);
  }

  use(ground: Ground): void {
    this.ground?.destroy();
    this.ground = ground;
    this.el.prepend(ground.el);
    ground.onChange?.(() => this.redraw());
    this.size = { ...this.size, w: 0, h: 0 };
    this.measure();
  }
  get land(): Ground | null {
    return this.ground;
  }
  /** Marks do not wait for the land: until it is here, or where it cannot be drawn, they stand on plain paper. */
  get range(): Range {
    return this.ground?.range ?? WHOLE_WORLD;
  }
  sheet(name: Sheet): CanvasRenderingContext2D {
    return this.sheets[name];
  }
  clear(name: Sheet): CanvasRenderingContext2D {
    const c = this.sheets[name];
    const d = this.densities[name]!;
    c.setTransform(d, 0, 0, d, 0, 0);
    c.clearRect(0, 0, this.size.w, this.size.h);
    return c;
  }
  show(name: Sheet, on: boolean): void {
    this.sheets[name].canvas.hidden = !on;
  }
  /** Drawing in world units on a sheet; lines get their width divided by the zoom. */
  world(name: Sheet, draw: (c: CanvasRenderingContext2D, k: number) => void): void {
    const c = this.sheets[name];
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
  back(px: number, py: number): Pos {
    return toWorld(this.view, this.size, px, py);
  }
  bounds(margin = 0): [number, number, number, number] {
    return viewBounds(this.view, this.size, margin);
  }

  /** Takes the size of the page. */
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
        const sharp = Math.min(density, name === 'top' ? SHARP.top : SHARP.others);
        this.densities[name] = sharp;
        canvas.width = Math.round(w * sharp);
        canvas.height = Math.round(h * sharp);
      }
      this.ground?.resize(w, h, Math.min(SHARP.others, density));
    }
    this.redraw();
  }
  /** Pixels a pane covers at the bottom and on the right. */
  cover(below: number, beside = 0): void {
    if (below !== this.size.below || beside !== (this.size.beside ?? 0)) {
      this.size = { ...this.size, below, beside };
      this.redraw();
    }
  }

  redraw(): void {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }
  draw(): void {
    if (!this.size.w || !this.el.isConnected) return;
    clampView(this.view, this.size, this.range);
    this.ground?.draw(this.view, this.size);
    this.paint(this);
  }
  /** Lets a sheet melt from what it shows now into what it shows next. */
  melt(name: Sheet): void {
    if (calm() || !this.size.w) return;
    const { canvas } = this.sheets[name];
    const ghost = canvas.cloneNode() as HTMLCanvasElement;
    ghost.getContext('2d')!.drawImage(canvas, 0, 0);
    canvas.after(ghost);
    ghost.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: MELT_MS,
      easing: 'ease-in-out',
      fill: 'forwards'
    }).onfinish = () => ghost.remove();
    setTimeout(() => ghost.remove(), MELT_MS + 200);
  }
  zoom(factor: number, px = edges(this.size)[0] / 2, py = edges(this.size)[1] / 2): void {
    zoomAt(this.view, this.size, this.range, px, py, factor);
    this.rest();
    this.redraw();
  }
  destroy(): void {
    this.ground?.destroy();
    this.stop();
    cancelAnimationFrame(this.frame);
    this.el.remove();
  }

  /* ---- movement ---- */
  private pan(dx: number, dy: number): void {
    this.view.x -= dx / this.view.k;
    this.view.y -= dy / this.view.k;
    this.redraw();
  }
  /** Fingers have the map now. */
  private steer(): void {
    if (this.busy) return;
    this.busy = true;
    this.hands.moved?.();
  }
  private release([vx, vy]: Spot): void {
    if (Math.hypot(vx, vy) > THROWN && !calm()) this.glideOn(vx, vy, performance.now());
    else this.rest();
  }
  /** A thrown map runs on and slows down. */
  private glideOn(vx: number, vy: number, before: number): void {
    this.glide = requestAnimationFrame(now => {
      const ms = Math.min(FRAME_MS, now - before);
      const left = Math.exp(-ms / GLIDE_MS);
      this.pan(vx * ms, vy * ms);
      if (Math.hypot(vx, vy) * left > STOPPED) {
        this.glideOn(vx * left, vy * left, now);
        return;
      }
      this.glide = 0;
      this.rest();
    });
  }
  /** Returns whether the map was still moving. */
  private stop(): boolean {
    const wasGliding = this.glide !== 0;
    cancelAnimationFrame(this.glide);
    this.glide = 0;
    return wasGliding;
  }
  private rest(): void {
    clearTimeout(this.resting);
    this.resting = setTimeout(() => {
      this.busy = false;
      this.hands.settled?.();
      this.redraw();
    }, REST_MS);
  }
}
