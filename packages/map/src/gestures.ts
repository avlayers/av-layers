/**
 * Touch and mouse input on an element: drag, pinch, tap, double tap, double tap and drag, long press, wheel. Positions are px from the corner
 * of the element.
 */
export type Point = readonly [x: number, y: number];
/** At dispatch, a newer completed tap can replace a pending selection. */
export type TapGuard = (superseded?: boolean) => boolean;
/** Something that can be dragged. Called from the first real movement on. */
export interface Drag<T> {
  move(target: T): void;
  end?(): void;
  /** Editable objects can discard a preview if the browser interrupts the gesture. */
  cancel?(): void;
}
interface GestureHandlers<T> {
  /** The place at a position, or null where a tap has no effect. */
  placeAt(at: Point): T | null;
  /** Touch down. Returns true if it stopped a movement: then it can drag, but its tap is ignored. */
  touchStart(): boolean;
  /** Drag. */
  drag(dx: number, dy: number): void;
  /** Drag with the right mouse button, or with Shift. Without it Shift changes nothing. */
  slide?(dx: number, dy: number): void;
  /** Pinch: `by` is the zoom factor around the centre, which moved by `dx` and `dy`. */
  pinch(by: number, middle: Point, dx: number, dy: number): void;
  /** Wheel, or double tap and drag: zooms around a position, or around the centre. */
  zoom(by: number, at: Point | null): void;
  /** Whether a tap that started now is still valid on release and after the double-tap delay. */
  tapGuard?(): TapGuard;
  /** A tap outside of marks. */
  tap(target: T): void;
  /** A tap on a mark, or Enter. */
  pressMark?(mark: HTMLElement): void;
  doubleTap(at: Point): void;
  /** A long press outside of marks, or a click with the right mouse button. */
  longPress?(target: T): void;
  /** What a drag from here moves; null moves the picture. */
  startDrag?(mark: HTMLElement | null, target: T): Drag<T> | null;
  /** The end of a drag or pinch, with its speed in px/ms. */
  release(velocity: Point): void;
}
interface GestureOptions {
  /** Selector of what can be tapped or dragged by itself. */
  readonly marks?: string;
  /** Selector of controls whose taps the page handles. */
  readonly buttons?: string;
}

/** Duration of a long press, ms. */
export const HOLD_MS = 450;
/** Movements up to this far are still a tap, px. */
export const TAP_PX = 8;
/** Number of the right mouse button. */
const RIGHT = 2;
/** Second tap of a double tap: within this time, ms, and this distance, px. */
const DOUBLE_TAP_MS = 260;
export const DOUBLE_TAP_PX = 28;
/** The speed of a release is measured over this time, ms. */
const TRAIL_MS = 90;
const FRESH_MS = 50;
const SHORTEST_MS = 12;
/** Zoom per px of a drag after a double tap, per px of the wheel, and per px of a pinch on a trackpad. */
const DRAG_ZOOM = 0.009;
const WHEEL_ZOOM = 0.0016;
const TRACKPAD_ZOOM = 0.01;

/** What the current touch does. */
type Mode = 'pan' | 'slide' | 'pinch' | 'zoom' | 'object' | 'held';
interface Moment {
  readonly t: number;
  readonly at: Point;
}
/** Distance and centre of two fingers. */
interface Grip {
  readonly span: number;
  readonly middle: Point;
}
/** Position and CSS scale of the element, cached while pointers are down. */
interface BoxFrame {
  readonly left: number;
  readonly top: number;
  readonly scale: number;
}
const NO_GRIP: Grip = { span: 1, middle: [0, 0] };
const distance = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

export class Gestures<T> {
  private readonly el: HTMLElement;
  private readonly handlers: GestureHandlers<T>;
  private readonly options: GestureOptions;
  private readonly touches = new Map<number, Point>();
  private mode: Mode = 'pan';
  /** The touch has not moved yet and can become a tap. */
  private isStill = true;
  private start: Point = [0, 0];
  private grip = NO_GRIP;
  private trail: Moment[] = [];
  /** The element at touch down, and what a drag moves. */
  private mark: HTMLElement | null = null;
  private isButton = false;
  /** The touch down stopped a movement. */
  private hasStoppedMotion = false;
  /** After a long press the release is no tap. */
  private isHeld = false;
  private dragged: Drag<T> | null = null;
  /** The touch that can still become a long press: its start, and what it does then. */
  private holding: { readonly since: number; press(): void } | null = null;
  /** A tap that waits for a second one. */
  private firstTap: (Moment & { valid: TapGuard; target: T }) | null = null;
  private validTap: TapGuard = () => true;
  /** Element rect cached only for active pointers; cleared when touches become empty. */
  private boxFrame: BoxFrame | null = null;

  constructor(el: HTMLElement, handlers: GestureHandlers<T>, options: GestureOptions = {}) {
    this.el = el;
    this.handlers = handlers;
    this.options = options;
    el.addEventListener('pointerdown', event => this.down(event));
    el.addEventListener('pointermove', event => this.move(event));
    el.addEventListener('pointerup', event => this.up(event));
    el.addEventListener('pointercancel', event => this.up(event));
    el.addEventListener('lostpointercapture', event => this.up(event));
    el.addEventListener('wheel', event => this.wheel(event), { passive: false });
    /* a mark that has the keyboard focus */
    el.addEventListener('click', event => {
      const mark = event.detail ? null : this.closest(event, options.marks);
      if (mark) handlers.pressMark?.(mark);
    });
  }
  private closest(event: Event, selector: string | undefined): HTMLElement | null {
    return selector ? (event.target as Element).closest<HTMLElement>(selector) : null;
  }
  private measure(): BoxFrame {
    const box = this.el.getBoundingClientRect();
    return { left: box.left, top: box.top, scale: box.width / this.el.clientWidth || 1 };
  }
  private pointOf({ clientX, clientY }: PointerEvent | WheelEvent, frame = this.boxFrame ?? this.measure()): Point {
    return [(clientX - frame.left) / frame.scale, (clientY - frame.top) / frame.scale];
  }

  /* ---- touch down ---- */
  private down(event: PointerEvent): void {
    const isCarrying = this.touches.size > 0 && this.mode === 'object' && !this.isStill;
    if ((event.button > 0 && event.button !== RIGHT) || isCarrying) return;
    const hasStopped = this.handlers.touchStart();
    if (this.touches.size === 0 || (this.touches.size === 1 && this.touches.has(event.pointerId)))
      this.boxFrame = this.measure();
    const at = this.pointOf(event);
    this.touches.set(event.pointerId, at);
    if (this.touches.size === 1) {
      this.hasStoppedMotion = hasStopped;
      this.begin(event, at);
    } else this.pinch();
    if (!this.isButton) this.capture(event.pointerId);
  }
  private slides({ button, shiftKey }: PointerEvent): boolean {
    return button === RIGHT || (this.handlers.slide !== undefined && button === 0 && shiftKey);
  }
  private capture(id: number): void {
    try {
      this.el.setPointerCapture(id);
    } catch {
      /* the pointer is gone already */
    }
  }
  private begin(event: PointerEvent, at: Point): void {
    const now = performance.now();
    this.isStill = true;
    this.isHeld = false;
    this.start = at;
    this.validTap = this.handlers.tapGuard?.() ?? (() => true);
    this.trail = [{ t: now, at }];
    this.mark = this.closest(event, this.options.marks);
    this.isButton = this.closest(event, this.options.buttons) !== null;
    if (this.slides(event)) {
      this.mode = 'slide';
      return;
    }
    const { firstTap } = this;
    if (
      firstTap?.valid() &&
      !this.mark &&
      now - firstTap.t < DOUBLE_TAP_MS &&
      distance(at, firstTap.at) < DOUBLE_TAP_PX
    ) {
      this.firstTap = null;
      this.mode = 'zoom';
      return;
    }
    this.mode = 'pan';
    if (!this.isButton && !this.hasStoppedMotion) this.prepare(at, event);
  }
  /** Starts the drag of an object, or the timer of a long press. */
  private prepare(at: Point, { pointerType, timeStamp }: PointerEvent): void {
    const { handlers, mark } = this;
    const target = handlers.startDrag || handlers.longPress ? handlers.placeAt(at) : null;
    if (target === null) return;
    this.dragged = handlers.startDrag?.(mark, target) ?? null;
    if (this.dragged) this.mode = 'object';
    /* the mouse can be down for any time before a drag */
    if (pointerType === 'mouse') return;
    const own = {
      since: timeStamp,
      press: (): void => {
        if (this.holding !== own) return;
        this.holding = null;
        this.isHeld = true;
        if (mark || this.dragged || !handlers.longPress || !this.validTap()) return;
        this.mode = 'held';
        handlers.longPress(target);
      }
    };
    this.holding = own;
    /* a busy page gets the movements so far with its next frame, and before them this timer */
    setTimeout(() => requestAnimationFrame(own.press), HOLD_MS);
  }
  /** A second finger starts a pinch. */
  private pinch(): void {
    this.holding = null;
    this.mode = 'pinch';
    this.isStill = false;
    this.grip = this.gripNow();
  }
  private gripNow(): Grip {
    const [a, b] = [...this.touches.values()] as [Point, Point];
    return { span: distance(a, b) || 1, middle: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
  }

  /* ---- move ---- */
  private move(event: PointerEvent): void {
    const before = this.touches.get(event.pointerId);
    if (!before) return;
    const at = this.pointOf(event);
    if (this.isStill && distance(at, this.start) <= TAP_PX) return;
    /* a button keeps the pointer for its tap, but not for a drag */
    if (this.isStill && this.isButton) this.capture(event.pointerId);
    this.isStill = false;
    this.holding = null;
    this.touches.set(event.pointerId, at);
    const [dx, dy] = [at[0] - before[0], at[1] - before[1]];
    if (this.mode === 'pinch') this.movePinch();
    else if (this.mode === 'slide') this.handlers.slide?.(dx, dy);
    else if (this.mode === 'zoom') this.handlers.zoom(Math.exp(dy * DRAG_ZOOM), null);
    else if (this.mode === 'pan') {
      this.handlers.drag(dx, dy);
      this.record(at);
    } else if (this.mode === 'object') {
      this.firstTap = null;
      const target = this.handlers.placeAt(at);
      if (target !== null) this.dragged!.move(target);
    }
  }
  private movePinch(): void {
    const { span, middle } = this.grip;
    this.grip = this.gripNow();
    const [x, y] = this.grip.middle;
    this.handlers.pinch(this.grip.span / span, this.grip.middle, x - middle[0], y - middle[1]);
  }
  private record(at: Point): void {
    const now = performance.now();
    this.trail.push({ t: now, at });
    while (this.trail.length > 2 && now - this.trail[0]!.t > TRAIL_MS) this.trail.shift();
  }
  private get velocity(): Point {
    const [a, b] = [this.trail[0], this.trail.at(-1)];
    const ms = a && b ? b.t - a.t : 0;
    if (!a || !b || ms <= SHORTEST_MS || performance.now() - b.t >= FRESH_MS) return [0, 0];
    return [(b.at[0] - a.at[0]) / ms, (b.at[1] - a.at[1]) / ms];
  }

  /* ---- release ---- */
  private up(event: PointerEvent): void {
    const at = this.touches.get(event.pointerId);
    if (!at) return;
    this.touches.delete(event.pointerId);
    const others = this.touches.size;
    if (others === 0) this.boxFrame = null;
    /* on a busy page the end of a long press can come before its timer */
    if (event.type === 'pointerup' && this.holding && event.timeStamp - this.holding.since >= HOLD_MS)
      this.holding.press();
    this.holding = null;
    if (others > 1) this.pinch();
    else if (others === 1) {
      this.mode = 'pan';
      this.trail = [];
    } else if (!this.isStill || this.hasStoppedMotion) this.finish(event.type === 'pointerup');
    else if (event.type === 'pointerup') this.endTap(at);
    // If the timer elapsed under a second press, its release decides which selection stands.
    if (!others && this.firstTap && performance.now() - this.firstTap.t >= DOUBLE_TAP_MS) this.flushTap();
  }
  private flushTap(superseded = false): void {
    const tap = this.firstTap;
    this.firstTap = null;
    if (tap?.valid(superseded)) this.handlers.tap(tap.target);
  }
  private finish(commit: boolean): void {
    if (this.mode !== 'object') return this.handlers.release(this.mode === 'pan' ? this.velocity : [0, 0]);
    const drag = this.dragged;
    this.dragged = null;
    if (!commit && drag?.cancel) drag.cancel();
    else drag?.end?.();
  }
  /** A touch that did not move. */
  private endTap(at: Point): void {
    const { mode, mark, handlers } = this;
    if (this.isHeld || this.isButton || !this.validTap()) return;
    if (mode === 'zoom') handlers.doubleTap(at);
    else if (mode === 'slide') this.clickRight(at);
    else if (mark) {
      this.firstTap = null;
      handlers.pressMark?.(mark);
    } else this.tap(at);
  }
  private clickRight(at: Point): void {
    const target = this.handlers.placeAt(at);
    if (target !== null) this.handlers.longPress?.(target);
  }
  /** Outside of marks a tap waits, because it can become a double tap. */
  private tap(at: Point): void {
    const target = this.handlers.placeAt(at);
    if (target === null) return;
    this.flushTap(true);
    const tap = { t: performance.now(), at, valid: this.validTap, target };
    this.firstTap = tap;
    setTimeout(() => {
      if (this.firstTap === tap && !this.touches.size) this.flushTap();
    }, DOUBLE_TAP_MS);
  }

  private wheel(event: WheelEvent): void {
    event.preventDefault();
    this.handlers.touchStart();
    this.handlers.zoom(
      Math.exp(-event.deltaY * (event.ctrlKey ? TRACKPAD_ZOOM : WHEEL_ZOOM)),
      this.pointOf(event, this.measure())
    );
  }
}
