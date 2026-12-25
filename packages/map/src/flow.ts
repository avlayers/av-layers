/**
 * Flowing wind lines on a canvas of their own. Knows nothing about maps: the host hands over wind on a small grid in screen pixels and
 * calls `step` once a frame. Old trails fade by themselves, so a frame only draws new line ends.
 */
import { clamp } from '@av/sky/math';

interface WindGrid {
  /** Columns, rows and the pixels between them. */
  readonly nx: number;
  readonly ny: number;
  readonly gap: number;
  /** m/s to the right and down on the screen; NaN where there is no wind to show. */
  readonly u: Float32Array;
  readonly v: Float32Array;
}
/** What a flow draws with, few enough to be written down by a test. */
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
  readonly line: string;
  readonly edge: string;
  readonly width: number;
}

type Wind = readonly [right: number, down: number];
/** Wind at a pixel, straight between the four samples around it; null outside of the grid and beside a sample without wind. */
function windIn({ nx, ny, gap, u, v }: WindGrid, x: number, y: number): Wind | null {
  const [column, row] = [Math.floor(x / gap), Math.floor(y / gap)];
  if (column < 0 || row < 0 || column >= nx - 1 || row >= ny - 1) return null;
  const [p, q] = [x / gap - column, y / gap - row];
  const k = row * nx + column;
  const at = (grid: Float32Array): number =>
    grid[k]! * (1 - p) * (1 - q) + grid[k + 1]! * p * (1 - q) + grid[k + nx]! * (1 - p) * q + grid[k + nx + 1]! * p * q;
  const right = at(u);
  return Number.isNaN(right) ? null : [right, at(v)];
}

/** One line for so many square pixels, within limits. */
const AREA = 780;
const COUNT = { least: 60, most: 1800 };
/** Frames a line lives: at least, and up to so many more. */
const LIFE = { least: 34, more: 60 };
/** What is left of the trails after a frame. */
const FADE = 0.94;
/** Pixels a line moves in a frame: light wind still moves, strong wind does not race off the screen, and calm air stands. */
const PACE = { least: 0.5, perMetre: 0.14 };
const CALM = 0.4;
/** The pale edge around a line, px. */
const EDGE = 1.6;
/** Frames in a picture that stands still. */
const STILL_FRAMES = 46;

interface Mote {
  x: number;
  y: number;
  age: number;
  life: number;
}
export class Flow {
  private readonly w: number;
  private readonly h: number;
  private readonly look: FlowLook;
  private readonly motes: readonly Mote[];
  private grid: WindGrid | null = null;
  private seed = 1;
  constructor(w: number, h: number, look: FlowLook) {
    this.w = w;
    this.h = h;
    this.look = look;
    const count = Math.round(clamp((w * h) / AREA, COUNT.least, COUNT.most));
    this.motes = Array.from({ length: count }, () => ({ ...this.born(), age: this.random() * LIFE.more }));
  }
  setGrid(grid: WindGrid): void {
    this.grid = grid;
  }
  /** Always the same numbers in the same order, so a picture that stands still never changes. */
  private random(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }
  private born(): Mote {
    const [x, y] = [this.random() * this.w, this.random() * this.h];
    return { x, y, age: 0, life: LIFE.least + this.random() * LIFE.more };
  }
  /** The map moved under the trails: they stay with the air they are in. */
  shift(dx: number, dy: number): void {
    for (const mote of this.motes) {
      mote.x += dx;
      mote.y += dy;
    }
  }
  /** Moves a line on, and draws the way it went. */
  private carry(c: FlowPen, grid: WindGrid, mote: Mote): void {
    const { x, y } = mote;
    const wind = mote.age++ > mote.life ? null : windIn(grid, x, y);
    if (!wind) {
      Object.assign(mote, this.born());
      return;
    }
    const speed = Math.hypot(...wind);
    if (speed < CALM) return;
    const pace = (PACE.least + speed * PACE.perMetre) / speed;
    mote.x += wind[0] * pace;
    mote.y += wind[1] * pace;
    c.moveTo(x, y);
    c.lineTo(mote.x, mote.y);
  }
  step(c: FlowPen): void {
    const { grid, look } = this;
    c.globalCompositeOperation = 'destination-in';
    c.globalAlpha = 1;
    c.fillStyle = `rgba(0,0,0,${FADE})`;
    c.fillRect(0, 0, this.w, this.h);
    c.globalCompositeOperation = 'source-over';
    if (!grid) return;
    c.lineCap = 'round';
    c.beginPath();
    for (const mote of this.motes) this.carry(c, grid, mote);
    /* the edge goes under what is there already, so that a trail is one clean line and not a string of beads */
    c.globalCompositeOperation = 'destination-over';
    c.strokeStyle = look.edge;
    c.lineWidth = look.width + EDGE;
    c.stroke();
    c.globalCompositeOperation = 'source-over';
    c.strokeStyle = look.line;
    c.lineWidth = look.width;
    c.stroke();
  }
  /** The flow in one picture, for people who ask for less motion. */
  still(c: FlowPen): void {
    c.clearRect(0, 0, this.w, this.h);
    for (let i = 0; i < STILL_FRAMES; i++) this.step(c);
  }
}
