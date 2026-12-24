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
  /** Told when more of the land arrived. */
  onChange(listener: () => void): void;
  destroy(): void;
}

/** Sheets from the ground up. Names and numbers lie above the moving wind, so nothing strikes through them. */
const SHEETS = ['colours', 'lines', 'flow', 'top'] as const;
type Sheet = (typeof SHEETS)[number];
export interface Drag {
  move(at: Pos): void;
  end?(at: Pos): void;
}
interface MapHands {
  tap(at: Pos, on: HTMLElement | null): void;
  /** A finger that waits on bare ground. */
  hold(at: Pos): void;
  /** Something a finger can take along; null lets the map move. */
  take?(on: HTMLElement | null, at: Pos): Drag | null;
  /** A finger or the wheel took the map: nobody else steers it now. */
  moved?(): void;
  /** The map came to rest. */
  settled?(): void;
}

const HOLD_MS = 520;
const TAP_PX = 6;
const TWICE_MS = 260;
const TWICE_PX = 28;
const REST_MS = 90;
const GLIDE_MS = 240;
const STEP = 1.9;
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
  private readonly densities = {} as Record<Sheet, number>;
  private ground: Ground | null = null;
  private frame = 0;
  private resting = 0;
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
    this.listen();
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
    ground.onChange(() => this.redraw());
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
    const density = Math.max(1, Math.min(3, devicePixelRatio || 1));
    if (!w || !h) return;
    if (w !== this.size.w || h !== this.size.h) {
      this.size = { ...this.size, w, h };
      for (const name of SHEETS) {
        const { canvas } = this.sheets[name];
        const d = (this.densities[name] = name === 'top' ? density : Math.min(2, density));
        canvas.width = Math.round(w * d);
        canvas.height = Math.round(h * d);
      }
      this.ground?.resize(w, h, Math.min(2, density));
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
  melt(name: Sheet, ms = 300): void {
    if (calm() || !this.size.w) return;
    const { canvas } = this.sheets[name];
    const ghost = canvas.cloneNode() as HTMLCanvasElement;
    ghost.getContext('2d')!.drawImage(canvas, 0, 0);
    canvas.after(ghost);
    ghost.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: ms,
      easing: 'ease-in-out',
      fill: 'forwards'
    }).onfinish = () => ghost.remove();
    setTimeout(() => ghost.remove(), ms + 200);
  }
  zoom(factor: number, px = edges(this.size)[0] / 2, py = edges(this.size)[1] / 2): void {
    zoomAt(this.view, this.size, this.range, px, py, factor);
    this.rest();
    this.redraw();
  }
  destroy(): void {
    this.ground?.destroy();
    if (this.frame) cancelAnimationFrame(this.frame);
    this.el.remove();
  }

  /* ---- fingers: drag and let it run on, pinch, tap, tap twice (and pull to zoom with one thumb), wait ---- */
  private rest(): void {
    clearTimeout(this.resting);
    this.resting = window.setTimeout(() => {
      this.busy = false;
      this.hands.settled?.();
      this.redraw();
    }, REST_MS);
  }
  private listen(): void {
    const { el, view } = this;
    const fingers = new Map<number, [number, number]>();
    let moved = 0;
    let waiting = 0;
    let spread = 0;
    let on: HTMLElement | null = null;
    let drag: Drag | null = null;
    let held = false;
    let glide = 0;
    let thumb: { y: number } | null = null;
    let late = 0;
    let last: { readonly at: number; readonly x: number; readonly y: number } | null = null;
    let trail: { readonly t: number; readonly x: number; readonly y: number }[] = [];
    const where = (event: PointerEvent | WheelEvent): [number, number] => {
      const box = el.getBoundingClientRect();
      const s = box.width / el.clientWidth || 1;
      return [(event.clientX - box.left) / s, (event.clientY - box.top) / s];
    };
    const pan = (dx: number, dy: number) => {
      view.x -= dx / view.k;
      view.y -= dy / view.k;
      this.redraw();
    };
    const steer = () => {
      if (!this.busy) {
        this.busy = true;
        this.hands.moved?.();
      }
    };

    const run = (vx: number, vy: number, was: number) => {
      glide = requestAnimationFrame(now => {
        const dt = Math.min(40, now - was);
        const fade = Math.exp(-dt / GLIDE_MS);
        pan(vx * dt, vy * dt);
        if (Math.hypot(vx, vy) * fade > 0.02) run(vx * fade, vy * fade, now);
        else {
          glide = 0;
          this.rest();
        }
      });
    };
    const stop = () => {
      if (glide) cancelAnimationFrame(glide);
      glide = 0;
    };

    el.addEventListener('pointerdown', event => {
      if (event.button > 0) return;
      stop();
      const p = where(event);
      const now = performance.now();
      fingers.set(event.pointerId, p);
      try {
        el.setPointerCapture(event.pointerId);
      } catch {
        /* the finger left already */
      }
      if (fingers.size === 1) {
        moved = 0;
        held = false;
        drag = null;
        trail = [{ t: now, x: p[0], y: p[1] }];
        on = (event.target as Element).closest<HTMLElement>('[data-mark]');
        clearTimeout(waiting);
        if (last && !on && now - last.at < TWICE_MS && Math.hypot(p[0] - last.x, p[1] - last.y) < TWICE_PX) {
          clearTimeout(late);
          thumb = { y: p[1] };
          last = null;
          return;
        }
        drag = this.hands.take?.(on, this.back(...p)) ?? null;
        if (!on && !drag)
          waiting = window.setTimeout(() => {
            if (moved < TAP_PX && fingers.size === 1) {
              held = true;
              this.hands.hold(this.back(...p));
            }
          }, HOLD_MS);
      } else if (fingers.size === 2) {
        clearTimeout(waiting);
        const [a, b] = [...fingers.values()] as [[number, number], [number, number]];
        spread = Math.hypot(a[0] - b[0], a[1] - b[1]);
      }
    });
    el.addEventListener('pointermove', event => {
      const old = fingers.get(event.pointerId);
      if (!old) return;
      const p = where(event);
      const dx = p[0] - old[0];
      const dy = p[1] - old[1];
      moved += Math.hypot(dx, dy);
      fingers.set(event.pointerId, p);
      if (moved > TAP_PX) clearTimeout(waiting);
      if (drag) {
        drag.move(this.back(...p));
        return;
      }
      if (thumb) {
        if (moved > TAP_PX) {
          steer();
          this.zoom(Math.exp((p[1] - thumb.y) * 0.009));
        }
        thumb.y = p[1];
        return;
      }
      if (fingers.size === 2) {
        const [a, b] = [...fingers.values()] as [[number, number], [number, number]];
        const wide = Math.hypot(a[0] - b[0], a[1] - b[1]);
        steer();
        pan(dx / 2, dy / 2);
        this.zoom(wide / (spread || wide), (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
        spread = wide;
        return;
      }
      if (moved <= TAP_PX - 2 || held) return;
      steer();
      pan(dx, dy);
      const now = performance.now();
      trail.push({ t: now, x: p[0], y: p[1] });
      while (trail.length > 2 && now - trail[0]!.t > 90) trail.shift();
    });
    const up = (event: PointerEvent): void => {
      const p = fingers.get(event.pointerId);
      if (!p) return;
      fingers.delete(event.pointerId);
      clearTimeout(waiting);
      if (fingers.size) {
        trail = [];
        return;
      }
      if (thumb) {
        if (moved <= TAP_PX) this.zoom(STEP, ...p);
        thumb = null;
        this.rest();
        return;
      }
      if (drag) {
        const one = drag;
        drag = null;
        if (moved > TAP_PX) {
          one.end?.(this.back(...p));
          return;
        }
      }
      if (moved <= TAP_PX) {
        if (event.type !== 'pointerup' || held) return;
        if (on) {
          this.hands.tap(this.back(...p), on);
          return;
        }
        /* bare ground waits a moment: a second tap means zoom */
        last = { at: performance.now(), x: p[0], y: p[1] };
        const at = this.back(...p);
        late = window.setTimeout(() => {
          last = null;
          this.hands.tap(at, null);
        }, TWICE_MS);
        return;
      }
      const a = trail[0];
      const b = trail.at(-1);
      const dt = a && b ? b.t - a.t : 0;
      const now = performance.now();
      if (a && b && dt > 12 && now - b.t < 50 && !calm()) {
        const vx = (b.x - a.x) / dt;
        const vy = (b.y - a.y) / dt;
        if (Math.hypot(vx, vy) > 0.25) {
          run(vx, vy, now);
          return;
        }
      }
      this.rest();
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener(
      'wheel',
      event => {
        event.preventDefault();
        stop();
        steer();
        this.zoom(Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0016)), ...where(event));
      },
      { passive: false }
    );
    /* a mark reached with the keyboard */
    el.addEventListener('click', event => {
      const mark = event.detail ? null : (event.target as Element).closest<HTMLElement>('[data-mark]');
      if (mark) this.hands.tap(this.back(0, 0), mark);
    });
  }
}
