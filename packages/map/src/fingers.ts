/**
 * Fingers on a picture: drag, pinch, tap, tap twice, tap and pull to zoom with one thumb, wait. The mouse and its wheel count as one.
 * Places are pixels from the corner of the element.
 */
export type Spot = readonly [x: number, y: number];
export interface Drag<T> {
  move(target: T): void;
  end?(target: T): void;
}
export interface Hands<T> {
  /** What a place in the picture stands for, or null where a tap means nothing. */
  aim(at: Spot): T | null;
  /** A finger came down: what still moves by itself stops. */
  begin(): void;
  /** One finger moves the picture. */
  drag(dx: number, dy: number): void;
  /** Two fingers: `by` times larger around their middle, which moved by `dx` and `dy`. */
  pinch(by: number, middle: Spot, dx: number, dy: number): void;
  /** The wheel, or a thumb after two taps: larger around a place, or around the middle of the picture. */
  zoom(by: number, at: Spot | null): void;
  tap(target: T, on: HTMLElement | null): void;
  twice(at: Spot): void;
  /** A finger that waits on bare ground. */
  hold?(target: T): void;
  /** Something a finger can take along; null lets the picture move. */
  take?(on: HTMLElement | null, target: T): Drag<T> | null;
  /** The last finger left after moving the picture, this fast, pixels a millisecond. */
  release(velocity: Spot): void;
}
interface FingerOptions {
  /** What can be tapped or taken along by itself. */
  readonly marks?: string;
  /** What has an action of its own: the page hears a tap on it. */
  readonly buttons?: string;
}

const HOLD_MS = 520;
/** A finger that moved less than this is still, and the picture starts to follow a little earlier, px. */
const TAP_PX = 6;
const DRAG_PX = 4;
/** A second tap this soon and this close makes one of two. */
const TWICE_MS = 260;
const TWICE_PX = 28;
/** The speed of a release is taken from its last moments, ms. */
const TRAIL_MS = 90;
const FRESH_MS = 50;
const SHORTEST_MS = 12;
/** Growth for a pixel of the thumb, for a pixel of the wheel, and for one of a pinch on a trackpad. */
const PULL = 0.009;
const WHEEL = 0.0016;
const TRACKPAD = 0.01;

/** What a single finger does: move the picture, wait, or zoom because it stayed down after two taps. */
type Mode = 'none' | 'picture' | 'held' | 'thumb';
interface Moment {
  readonly t: number;
  readonly at: Spot;
}
const apart = (a: Spot, b: Spot): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

export class Fingers<T> {
  private readonly el: HTMLElement;
  private readonly hands: Hands<T>;
  private readonly options: FingerOptions;
  private readonly touches = new Map<number, Spot>();
  private mode: Mode = 'none';
  private moved = 0;
  private span = 0;
  private middle: Spot = [0, 0];
  private trail: Moment[] = [];
  /** What the first finger came down on, and what it carries. */
  private on: HTMLElement | null = null;
  private isButton = false;
  private carried: Drag<T> | null = null;
  private holding: ReturnType<typeof setTimeout> | undefined;
  /** A tap that waits for a second one. */
  private first: (Moment & { readonly timer: ReturnType<typeof setTimeout> }) | null = null;

  constructor(el: HTMLElement, hands: Hands<T>, options: FingerOptions = {}) {
    this.el = el;
    this.hands = hands;
    this.options = options;
    el.addEventListener('pointerdown', event => this.down(event));
    el.addEventListener('pointermove', event => this.move(event));
    el.addEventListener('pointerup', event => this.up(event));
    el.addEventListener('pointercancel', event => this.up(event));
    el.addEventListener('wheel', event => this.wheel(event), { passive: false });
    /* a mark reached with the keyboard */
    el.addEventListener('click', event => {
      const mark = event.detail ? null : this.closest(event, options.marks);
      const target = mark && hands.aim([0, 0]);
      if (target) hands.tap(target, mark);
    });
  }
  private closest(event: Event, selector: string | undefined): HTMLElement | null {
    return selector ? (event.target as Element).closest<HTMLElement>(selector) : null;
  }
  private placeOf({ clientX, clientY }: PointerEvent | WheelEvent): Spot {
    const box = this.el.getBoundingClientRect();
    const scale = box.width / this.el.clientWidth || 1;
    return [(clientX - box.left) / scale, (clientY - box.top) / scale];
  }

  private down(event: PointerEvent): void {
    if (event.button > 0) return;
    this.hands.begin();
    const at = this.placeOf(event);
    this.touches.set(event.pointerId, at);
    if (this.touches.size === 1) this.start(event, at);
    else if (this.touches.size === 2) {
      clearTimeout(this.holding);
      this.measure();
    }
    if (!this.isButton) this.capture(event.pointerId);
  }
  private capture(id: number): void {
    try {
      this.el.setPointerCapture(id);
    } catch {
      /* the finger left already */
    }
  }
  private start(event: PointerEvent, at: Spot): void {
    const now = performance.now();
    this.moved = 0;
    this.carried = null;
    this.mode = 'picture';
    this.trail = [{ t: now, at }];
    this.on = this.closest(event, this.options.marks);
    this.isButton = this.closest(event, this.options.buttons) !== null;
    clearTimeout(this.holding);
    const { first } = this;
    if (first && !this.on && now - first.t < TWICE_MS && apart(at, first.at) < TWICE_PX) {
      clearTimeout(first.timer);
      this.first = null;
      this.mode = 'thumb';
      return;
    }
    const { hands } = this;
    const target = this.isButton || !(hands.take || hands.hold) ? null : hands.aim(at);
    if (target === null) return;
    this.carried = hands.take?.(this.on, target) ?? null;
    if (this.on || this.carried) return;
    this.holding = setTimeout(() => {
      if (this.moved >= TAP_PX || this.touches.size !== 1) return;
      this.mode = 'held';
      hands.hold?.(target);
    }, HOLD_MS);
  }
  /** Takes the distance and the middle of two fingers, and tells how they changed. */
  private measure(): { readonly by: number; readonly dx: number; readonly dy: number } {
    const [a, b] = [...this.touches.values()] as [Spot, Spot];
    const span = apart(a, b) || 1;
    const middle: Spot = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const change = { by: span / (this.span || span), dx: middle[0] - this.middle[0], dy: middle[1] - this.middle[1] };
    this.span = span;
    this.middle = middle;
    return change;
  }

  private move(event: PointerEvent): void {
    const before = this.touches.get(event.pointerId);
    if (!before) return;
    const at = this.placeOf(event);
    this.moved += apart(at, before);
    this.touches.set(event.pointerId, at);
    if (this.moved > TAP_PX) clearTimeout(this.holding);
    if (this.carried) {
      const target = this.hands.aim(at);
      if (target !== null) this.carried.move(target);
    } else if (this.mode === 'thumb') {
      if (this.moved > TAP_PX) this.hands.zoom(Math.exp((at[1] - before[1]) * PULL), null);
    } else if (this.touches.size === 2) {
      const { by, dx, dy } = this.measure();
      this.hands.pinch(by, this.middle, dx, dy);
    } else if (this.moved > DRAG_PX && this.mode === 'picture') {
      this.hands.drag(at[0] - before[0], at[1] - before[1]);
      this.follow(at);
    }
  }
  private follow(at: Spot): void {
    const now = performance.now();
    this.trail.push({ t: now, at });
    while (this.trail.length > 2 && now - this.trail[0]!.t > TRAIL_MS) this.trail.shift();
  }
  private get velocity(): Spot {
    const [a, b] = [this.trail[0], this.trail.at(-1)];
    const ms = a && b ? b.t - a.t : 0;
    if (!a || !b || ms <= SHORTEST_MS || performance.now() - b.t >= FRESH_MS) return [0, 0];
    return [(b.at[0] - a.at[0]) / ms, (b.at[1] - a.at[1]) / ms];
  }

  private up(event: PointerEvent): void {
    const at = this.touches.get(event.pointerId);
    if (!at) return;
    this.touches.delete(event.pointerId);
    clearTimeout(this.holding);
    if (this.touches.size) {
      this.trail = [];
      return;
    }
    const { mode, carried } = this;
    const isTap = this.moved <= TAP_PX;
    const isLifted = event.type === 'pointerup';
    this.mode = 'none';
    this.carried = null;
    if (mode === 'thumb') {
      if (isTap && isLifted) this.hands.twice(at);
      else this.hands.release([0, 0]);
    } else if (carried && !isTap) {
      const target = this.hands.aim(at);
      if (target !== null) carried.end?.(target);
    } else if (!isTap) this.hands.release(this.velocity);
    else if (isLifted && mode !== 'held' && !this.isButton) this.tap(at);
  }
  /** Bare ground waits a moment: a second tap means something else. */
  private tap(at: Spot): void {
    const { on, hands } = this;
    const target = hands.aim(at);
    if (target === null) return;
    if (on) {
      hands.tap(target, on);
      return;
    }
    const timer = setTimeout(() => {
      this.first = null;
      hands.tap(target, null);
    }, TWICE_MS);
    this.first = { t: performance.now(), at, timer };
  }
  private wheel(event: WheelEvent): void {
    event.preventDefault();
    this.hands.begin();
    this.hands.zoom(Math.exp(-event.deltaY * (event.ctrlKey ? TRACKPAD : WHEEL)), this.placeOf(event));
  }
}
