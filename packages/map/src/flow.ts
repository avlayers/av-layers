/**
 * Trails that move with the wind, on a canvas of their own. The host supplies the wind on a grid in px and calls `step` for each frame.
 * Trails fade, so a frame only adds their new ends.
 */
import { isCalm } from '@av/air';
import { bilinear, clamp } from '@av/air/math';

interface WindGrid {
  /** Columns, rows and the pixels between them. */
  readonly nx: number;
  readonly ny: number;
  readonly gap: number;
  /** m/s to the right and down on the screen; NaN where there is no wind to show. */
  readonly u: Float32Array;
  readonly v: Float32Array;
}
/** The part of a canvas that is used, so a test can record it. */
export type FlowPen = Pick<
  CanvasRenderingContext2D,
  | 'globalCompositeOperation'
  | 'globalAlpha'
  | 'fillStyle'
  | 'strokeStyle'
  | 'lineWidth'
  | 'lineCap'
  | 'fillRect'
  | 'clearRect'
  | 'beginPath'
  | 'moveTo'
  | 'lineTo'
  | 'stroke'
>;
interface FlowLook {
  readonly color: string;
  readonly edge: string;
  readonly width: number;
  readonly edgeWidth: number;
}

type Wind = readonly [right: number, down: number];
/** Wind at a pixel; null outside of the grid and beside a sample without wind. */
function windIn({ nx, ny, gap, u, v }: WindGrid, x: number, y: number): Wind | null {
  const [column, row] = [x / gap, y / gap];
  if (column < 0 || row < 0 || column >= nx - 1 || row >= ny - 1) return null;
  const right = bilinear(u, nx, ny, column, row);
  return Number.isNaN(right) ? null : [right, bilinear(v, nx, ny, column, row)];
}

/** Square pixels for each trail, and the least and most trails. */
const AREA_PER_TRAIL = 780;
const COUNT = { min: 60, max: 1800 };
/** Speed on the screen at every scale of the map, px/s for each m/s: twice the wind is twice as fast, and its trails are twice as long. */
const PACE = 8;
/** Seconds a trail lasts, and how many more it can. */
const LIFE = { min: 0.8, more: 1.6 };
/** What is left of the trails after a second. */
const FADE = 0.03;
/** Light wind has thinner trails: `share` of the full width above `over` and up to `most`, m/s. */
const WIDTHS = [
  { over: 0, most: 1.6, share: 0.5 },
  { over: 1.6, most: 3.5, share: 0.75 },
  { over: 3.5, most: Infinity, share: 1 }
] as const;
/** Frames in a still picture, and the length of one, ms. */
const STILL = { frames: 46, ms: 1000 / 60 };

const wrap = (position: number, size: number): number => position - Math.floor(position / size) * size;

interface Trail {
  x: number;
  y: number;
  age: number;
  life: number;
  /** The last step, px to the right and down, and its wind, m/s. All 0 without one. */
  right: number;
  down: number;
  speed: number;
}
export class Flow {
  private readonly w: number;
  private readonly h: number;
  private readonly look: FlowLook;
  private readonly trails: readonly Trail[];
  private grid: WindGrid | null = null;
  private seed = 1;
  constructor(w: number, h: number, look: FlowLook) {
    this.w = w;
    this.h = h;
    this.look = look;
    const count = Math.round(clamp((w * h) / AREA_PER_TRAIL, COUNT.min, COUNT.max));
    this.trails = Array.from({ length: count }, () => ({ ...this.newTrail(), age: this.random() * LIFE.more }));
  }
  setGrid(grid: WindGrid): void {
    this.grid = grid;
  }
  /** The same sequence every time, so a still picture does not change. */
  private random(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }
  private newTrail(): Trail {
    const [x, y] = [this.random() * this.w, this.random() * this.h];
    return { x, y, age: 0, life: LIFE.min + this.random() * LIFE.more, right: 0, down: 0, speed: 0 };
  }
  /** Reuse departing tips on the incoming edge. Their next stroke needs the moved grid. */
  shift(dx: number, dy: number): void {
    this.grid = null;
    for (const trail of this.trails) {
      trail.x = wrap(trail.x + dx, this.w);
      trail.y = wrap(trail.y + dy, this.h);
    }
  }
  private advance(grid: WindGrid, trail: Trail, seconds: number): void {
    const wind = trail.age > trail.life ? null : windIn(grid, trail.x, trail.y);
    trail.age += seconds;
    if (!wind) {
      Object.assign(trail, this.newTrail());
      return;
    }
    const speed = Math.hypot(...wind);
    /* On a new grid, show direction immediately with one pixel of stroke per m/s. Keep the tips in place. */
    const step = seconds ? PACE * seconds : 1;
    const pace = isCalm(speed) ? 0 : step;
    trail.speed = pace && speed;
    trail.right = wind[0] * pace;
    trail.down = wind[1] * pace;
    if (seconds) {
      trail.x += trail.right;
      trail.y += trail.down;
    }
  }
  private fade(c: FlowPen, seconds: number): void {
    c.globalCompositeOperation = 'destination-in';
    c.globalAlpha = FADE ** seconds;
    c.fillStyle = 'black';
    c.fillRect(0, 0, this.w, this.h);
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
  }
  /** Draws the last step of the trails with one width. */
  private draw(c: FlowPen, { over, most, share }: (typeof WIDTHS)[number]): void {
    const { look } = this;
    let isEmpty = true;
    c.beginPath();
    for (const { x, y, right, down, speed } of this.trails) {
      if (speed <= over || speed > most) continue;
      isEmpty = false;
      c.moveTo(x - right, y - down);
      c.lineTo(x, y);
    }
    if (isEmpty) return;
    /* below what is there already, or the edge of each step would cut the trail into beads */
    c.globalCompositeOperation = 'destination-over';
    c.strokeStyle = look.edge;
    c.lineWidth = look.edgeWidth * share;
    c.stroke();
    c.globalCompositeOperation = 'source-over';
    c.strokeStyle = look.color;
    c.lineWidth = look.width * share;
    c.stroke();
  }
  /** Elapsed time in ms. Pass zero for the first stroke of a new wind on a cleared canvas. */
  step(c: FlowPen, ms: number): void {
    const { grid } = this;
    if (ms) this.fade(c, ms / 1000);
    if (!grid) return;
    for (const trail of this.trails) this.advance(grid, trail, ms / 1000);
    c.lineCap = 'round';
    for (const width of WIDTHS) this.draw(c, width);
  }
  /** One picture, for reduced motion. */
  still(c: FlowPen): void {
    c.clearRect(0, 0, this.w, this.h);
    for (let i = 0; i < STILL.frames; i++) this.step(c, STILL.ms);
  }
}
