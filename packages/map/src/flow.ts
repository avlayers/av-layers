/**
 * Flowing wind lines on a canvas of their own. Knows nothing about maps: the host hands over wind on a small grid
 * in screen pixels and calls `step` once a frame. Old trails fade by themselves, so a frame only draws new line ends.
 */
import { clamp } from '@av/sky/math';

interface WindGrid {
  /** Columns, rows and the pixels between them. */
  readonly nx: number;
  readonly ny: number;
  readonly gap: number;
  /** m/s to the right and down on screen, NaN where there is no wind to show (outside, below ground). */
  readonly u: Float32Array;
  readonly v: Float32Array;
}
interface Ctx {
  // the few canvas calls used, so this can be tested without a browser
  globalCompositeOperation: string;
  globalAlpha: number;
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineCap: string;
  fillRect(x: number, y: number, w: number, h: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
}
interface FlowLook {
  readonly line: string;
  readonly edge: string;
  readonly width: number;
}

/** Wind at a pixel, straight between grid points. */
function windIn(g: WindGrid, x: number, y: number, out: [number, number]): boolean {
  const a = x / g.gap;
  const b = y / g.gap;
  const i = Math.floor(a);
  const j = Math.floor(b);
  if (i < 0 || j < 0 || i >= g.nx - 1 || j >= g.ny - 1) return false;
  const p = a - i;
  const q = b - j;
  const k = j * g.nx + i;
  const w = [(1 - p) * (1 - q), p * (1 - q), (1 - p) * q, p * q];
  const n = [k, k + 1, k + g.nx, k + g.nx + 1];
  let u = 0;
  let v = 0;
  for (let m = 0; m < 4; m++) {
    u += g.u[n[m]] * w[m];
    v += g.v[n[m]] * w[m];
  }
  if (Number.isNaN(u)) return false;
  out[0] = u;
  out[1] = v;
  return true;
}

export class Flow {
  private parts = new Float32Array(0); // x, y, age, life
  private grid: WindGrid | null = null;
  private seed = 1;
  private readonly hit: [number, number] = [0, 0];
  private readonly w: number;
  private readonly h: number;
  private readonly look: FlowLook;
  constructor(w: number, h: number, look: FlowLook, density = 1) {
    this.w = w;
    this.h = h;
    this.look = look;
    const n = Math.round(clamp((w * h) / 780, 60, 1800) * density);
    this.parts = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      this.born(i);
      this.parts[i * 4 + 2] = this.rand() * 60;
    }
  }
  setGrid(grid: WindGrid): void {
    this.grid = grid;
  }
  get count(): number {
    return this.parts.length / 4;
  }
  private rand(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }
  private born(i: number): void {
    const p = this.parts;
    const k = i * 4;
    p[k] = this.rand() * this.w;
    p[k + 1] = this.rand() * this.h;
    p[k + 2] = 0;
    p[k + 3] = 34 + this.rand() * 60;
  }
  /** Move the map under the trails: particles stay where the air is. */
  shift(dx: number, dy: number): void {
    const p = this.parts;
    for (let k = 0; k < p.length; k += 4) {
      p[k] += dx;
      p[k + 1] += dy;
    }
  }
  /** One frame. `speed` is pixels a frame for 1 m/s. */
  step(c: Ctx, speed = 0.14, fade = 0.94): void {
    const g = this.grid;
    const p = this.parts;
    c.globalCompositeOperation = 'destination-in';
    c.globalAlpha = 1;
    c.fillStyle = `rgba(0,0,0,${fade})`;
    c.fillRect(0, 0, this.w, this.h);
    c.globalCompositeOperation = 'source-over';
    if (!g) return;
    const seg: number[] = [];
    for (let i = 0; i < p.length / 4; i++) {
      const k = i * 4;
      const x = p[k];
      const y = p[k + 1];
      if (p[k + 2]++ > p[k + 3] || !windIn(g, x, y, this.hit)) {
        this.born(i);
        continue;
      }
      /* light wind still moves, strong wind does not race off the screen */
      const ms = Math.hypot(this.hit[0], this.hit[1]);
      const pace = ms < 0.4 ? 0 : (0.5 + ms * speed) / ms;
      const nx = x + this.hit[0] * pace;
      const ny = y + this.hit[1] * pace;
      if (pace) seg.push(x, y, nx, ny);
      p[k] = nx;
      p[k + 1] = ny;
    }
    c.lineCap = 'round';
    c.beginPath();
    for (let i = 0; i < seg.length; i += 4) {
      c.moveTo(seg[i], seg[i + 1]);
      c.lineTo(seg[i + 2], seg[i + 3]);
    }
    /* the pale edge goes under what is there already, so that a trail is one clean line and not a string of beads */
    c.globalCompositeOperation = 'destination-over';
    c.strokeStyle = this.look.edge;
    c.lineWidth = this.look.width + 1.6;
    c.stroke();
    c.globalCompositeOperation = 'source-over';
    c.strokeStyle = this.look.line;
    c.lineWidth = this.look.width;
    c.stroke();
  }
  /** A still picture of the flow, for people who ask for less motion, and for printing. */
  still(c: Ctx, frames = 46): void {
    c.clearRect(0, 0, this.w, this.h);
    for (let i = 0; i < frames; i++) this.step(c);
  }
}
