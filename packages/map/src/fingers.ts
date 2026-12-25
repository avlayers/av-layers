/**
 * Fingers on a picture: drag, pinch, tap, tap twice, tap and pull to zoom with one thumb, wait. The mouse and its wheel count as one.
 * Places are pixels from the corner of the element.
 */
export type Spot = readonly [x: number, y: number];
/** Something a finger takes along. Both are told only once the finger really moves. */
export interface Drag<T> {
  move(target: T): void;
  end?(): void;
}
interface Hands<T> {
  /** What a place in the picture stands for, or null where a tap means nothing. */
  aim(at: Spot): T | null;
  /** A finger came down. Returns true if that stopped a movement; the finger can then drag, but its tap is ignored. */
  begin(): boolean;
  /** One finger moves the picture. */
  drag(dx: number, dy: number): void;
  /** Two fingers: `by` times larger around their middle, which moved by `dx` and `dy`. */
  pinch(by: number, middle: Spot, dx: number, dy: number): void;
  /** The wheel, or a thumb after two taps: larger around a place, or around the middle of the picture. */
  zoom(by: number, at: Spot | null): void;
  /** A tap on bare ground. */
  tap(target: T): void;
  /** A tap on a mark, or Enter. */
  press?(mark: HTMLElement): void;
  twice(at: Spot): void;
  /** A finger that waits on bare ground. */
  hold?(target: T): void;
  /** What a finger can take along from a mark, or from bare ground; null lets the picture move. */
  take?(mark: HTMLElement | null, target: T): Drag<T> | null;
  /** The last finger left after moving the picture, this fast, pixels a millisecond. */
  release(velocity: Spot): void;
}
interface FingerOptions {
  /** What can be tapped or taken along by itself. */
  readonly marks?: string;
  /** What has an action of its own: the page hears a tap on it. */
  readonly buttons?: string;
}

/** A finger that rests this long is a long press, ms. */
export const HOLD_MS = 450;
/** Within this distance of where it came down a finger is still, px. */
const STILL_PX = 6;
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

/** What the fingers do: move the picture, pinch it, zoom with a thumb that stayed down after two taps, take something along, or wait. */
type Mode = 'picture' | 'pinch' | 'thumb' | 'carry' | 'held';
interface Moment {
  readonly t: number;
  readonly at: Spot;
}
/** Two fingers: how far apart, and what lies between them. */
interface Grip {
  readonly span: number;
  readonly middle: Spot;
}
const NO_GRIP: Grip = { span: 1, middle: [0, 0] };
const apart = (a: Spot, b: Spot): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

export class Fingers<T> {
  private readonly el: HTMLElement;
  private readonly hands: Hands<T>;
  private readonly options: FingerOptions;
  private readonly touches = new Map<number, Spot>();
  private mode: Mode = 'picture';
  /** One finger, close to where it came down: this may still become a tap. */
  private isStill = true;
  private start: Spot = [0, 0];
  private grip = NO_GRIP;
  private trail: Moment[] = [];
  /** What the first finger came down on, and what it takes along. */
  private mark: HTMLElement | null = null;
  private isButton = false;
  /** The finger stopped a movement when it came down. */
  private isCatch = false;
  /** A long press: lifting the finger is no tap. */
  private isHeld = false;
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
      if (mark) hands.press?.(mark);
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

  /* ---- a finger comes down ---- */
  private down(event: PointerEvent): void {
    const isCarrying = this.touches.size > 0 && this.mode === 'carry' && !this.isStill;
    if (event.button > 0 || isCarrying) return;
    const hasStopped = this.hands.begin();
    const at = this.placeOf(event);
    this.touches.set(event.pointerId, at);
    if (this.touches.size === 1) {
      this.isCatch = hasStopped;
      this.begin(event, at);
    } else this.pinch();
    if (!this.isButton) this.capture(event.pointerId);
  }
  private capture(id: number): void {
    try {
      this.el.setPointerCapture(id);
    } catch {
      /* the finger left already */
    }
  }
  private begin(event: PointerEvent, at: Spot): void {
    const now = performance.now();
    this.isStill = true;
    this.isHeld = false;
    this.start = at;
    this.trail = [{ t: now, at }];
    this.mark = this.closest(event, this.options.marks);
    this.isButton = this.closest(event, this.options.buttons) !== null;
    const { first } = this;
    if (first && !this.mark && now - first.t < TWICE_MS && apart(at, first.at) < TWICE_PX) {
      clearTimeout(first.timer);
      this.first = null;
      this.mode = 'thumb';
      return;
    }
    this.mode = 'picture';
    if (!this.isButton && !this.isCatch) this.reach(at);
  }
  /** Takes what is under the finger and waits for a long press. On a mark that shows its name, on bare ground it calls `hold`. */
  private reach(at: Spot): void {
    const { hands, mark } = this;
    const target = hands.take || hands.hold ? hands.aim(at) : null;
    if (target === null) return;
    this.carried = hands.take?.(mark, target) ?? null;
    if (this.carried) this.mode = 'carry';
    this.holding = setTimeout(() => {
      this.isHeld = true;
      if (mark || this.carried || !hands.hold) return;
      this.mode = 'held';
      hands.hold(target);
    }, HOLD_MS);
  }
  /** The first two fingers have the picture from here on. */
  private pinch(): void {
    clearTimeout(this.holding);
    this.mode = 'pinch';
    this.isStill = false;
    this.grip = this.gripNow();
  }
  private gripNow(): Grip {
    const [a, b] = [...this.touches.values()] as [Spot, Spot];
    return { span: apart(a, b) || 1, middle: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
  }

  /* ---- it moves ---- */
  private move(event: PointerEvent): void {
    const before = this.touches.get(event.pointerId);
    if (!before) return;
    const at = this.placeOf(event);
    if (this.isStill && apart(at, this.start) <= STILL_PX) return;
    this.isStill = false;
    clearTimeout(this.holding);
    this.touches.set(event.pointerId, at);
    const [dx, dy] = [at[0] - before[0], at[1] - before[1]];
    if (this.mode === 'pinch') this.stretch();
    else if (this.mode === 'thumb') this.hands.zoom(Math.exp(dy * PULL), null);
    else if (this.mode === 'picture') {
      this.hands.drag(dx, dy);
      this.follow(at);
    } else if (this.mode === 'carry') {
      const target = this.hands.aim(at);
      if (target !== null) this.carried!.move(target);
    }
  }
  private stretch(): void {
    const { span, middle } = this.grip;
    this.grip = this.gripNow();
    const [x, y] = this.grip.middle;
    this.hands.pinch(this.grip.span / span, this.grip.middle, x - middle[0], y - middle[1]);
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

  /* ---- it leaves ---- */
  private up(event: PointerEvent): void {
    const at = this.touches.get(event.pointerId);
    if (!at) return;
    this.touches.delete(event.pointerId);
    clearTimeout(this.holding);
    const others = this.touches.size;
    if (others > 1) this.pinch();
    else if (others === 1) {
      this.mode = 'picture';
      this.trail = [];
    } else if (!this.isStill || this.isCatch) this.finish();
    else if (event.type === 'pointerup') this.touched(at);
  }
  private finish(): void {
    if (this.mode === 'carry') this.carried?.end?.();
    else this.hands.release(this.mode === 'picture' ? this.velocity : [0, 0]);
  }
  /** The finger never moved. */
  private touched(at: Spot): void {
    const { mode, mark, hands } = this;
    if (this.isHeld || this.isButton) return;
    if (mode === 'thumb') hands.twice(at);
    else if (mark) hands.press?.(mark);
    else this.tap(at);
  }
  /** Bare ground waits a moment: a second tap means something else. */
  private tap(at: Spot): void {
    const target = this.hands.aim(at);
    if (target === null) return;
    const timer = setTimeout(() => {
      this.first = null;
      this.hands.tap(target);
    }, TWICE_MS);
    this.first = { t: performance.now(), at, timer };
  }

  private wheel(event: WheelEvent): void {
    event.preventDefault();
    this.hands.begin();
    this.hands.zoom(Math.exp(-event.deltaY * (event.ctrlKey ? TRACKPAD : WHEEL)), this.placeOf(event));
  }
}
