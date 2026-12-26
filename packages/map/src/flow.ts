/**
 * Trails that move with the wind, on a canvas of their own. The host supplies the wind on a grid in px and calls `step` for each frame.
 * Trails fade, so a frame only adds their new ends.
 */
import { isCalm } from '@av/sky';
import { bilinear, clamp } from '@av/sky/math';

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
/** Frames a trail lasts, and how many more it can. */
const LIFE = { min: 34, more: 60 };
/** What is left of the trails after a frame. */
const FADE = 0.94;
/** Pixels in a frame: a least step, and more for each m/s. Calm air does not move. */
const STEP = { min: 0.5, perMetre: 0.14 };
/** Frames in a still picture. */
const STILL_FRAMES = 46;

interface Trail {
  x: number;
  y: number;
  age: number;
  life: number;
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
    return { x, y, age: 0, life: LIFE.min + this.random() * LIFE.more };
  }
  /** After a move of the map. */
  shift(dx: number, dy: number): void {
    for (const trail of this.trails) {
      trail.x += dx;
      trail.y += dy;
    }
  }
  /** Moves a trail on and draws the step. */
  private advance(c: FlowPen, grid: WindGrid, trail: Trail): void {
    const { x, y } = trail;
    const wind = trail.age++ > trail.life ? null : windIn(grid, x, y);
    if (!wind) {
      Object.assign(trail, this.newTrail());
      return;
    }
    const speed = Math.hypot(...wind);
    if (isCalm(speed)) return;
    const factor = (STEP.min + speed * STEP.perMetre) / speed;
    trail.x += wind[0] * factor;
    trail.y += wind[1] * factor;
    c.moveTo(x, y);
    c.lineTo(trail.x, trail.y);
  }
  step(c: FlowPen): void {
    const { grid, look } = this;
    c.globalCompositeOperation = 'destination-in';
    c.globalAlpha = FADE;
    c.fillStyle = 'black';
    c.fillRect(0, 0, this.w, this.h);
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
    if (!grid) return;
    c.lineCap = 'round';
    c.beginPath();
    for (const trail of this.trails) this.advance(c, grid, trail);
    /* below what is there already, or the edge of each step would cut the trail into beads */
    c.globalCompositeOperation = 'destination-over';
    c.strokeStyle = look.edge;
    c.lineWidth = look.edgeWidth;
    c.stroke();
    c.globalCompositeOperation = 'source-over';
    c.strokeStyle = look.color;
    c.lineWidth = look.width;
    c.stroke();
  }
  /** One picture, for reduced motion. */
  still(c: FlowPen): void {
    c.clearRect(0, 0, this.w, this.h);
    for (let i = 0; i < STILL_FRAMES; i++) this.step(c);
  }
}
