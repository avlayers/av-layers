/** The ground as solid shape: a fine square around the place, everything else out to the horizon, and the sun on both. Kilometres: east, up, south; the middle is the origin. */
import { metresPerUnit, sunlight, type Pos, type Relief } from '@av/pilot';
import type { Vec3 } from './gl.ts';

/** Heights are drawn a little taller than they are. */
export const TALL = 1.15;
/** Units across the fine square and the wide one, and corners a side of both, of the light and of the fields of the air. */
export const FINE = 360;
export const WIDE = 1016;
export const LIGHT_N = 181;
export const FIELD_N = 25;
const FINE_N = 241;
const WIDE_N = 128;
/** Bytes hold heights up to this, m. */
const MOST_M = 5000;
export type Box = readonly [number, number, number, number];
const byte = (metres: number): number => Math.max(0, Math.min(255, (metres / MOST_M) * 255));

const grid = (n: number, keep?: (column: number, row: number) => boolean): Uint16Array => {
  const out: number[] = [];
  for (let j = 0; j < n - 1; j++)
    for (let i = 0; i < n - 1; i++) {
      if (keep && !keep(i, j)) continue;
      const a = j * n + i;
      out.push(a, a + n, a + 1, a + 1, a + n, a + n + 1);
    }
  return Uint16Array.from(out);
};
export interface Sun {
  readonly height: number;
  readonly from: number;
}
/** Steady light from the north-west that keeps the shape readable at noon. */
const STEADY: Sun = { height: 48, from: 315 };

export class World {
  readonly middle: Pos;
  private readonly unit: number;
  private readonly fineRelief: Relief;
  private readonly wideRelief: Relief;
  constructor(middle: Pos, fine: Relief, wide: Relief) {
    this.middle = middle;
    this.unit = metresPerUnit(middle[1]) / 1000;
    this.fineRelief = fine;
    this.wideRelief = wide;
  }

  /** World position and metres above the sea, as a point. */
  at(x: number, y: number, z: number): Vec3 {
    return [(x - this.middle[0]) * this.unit, (z / 1000) * TALL, (y - this.middle[1]) * this.unit];
  }
  back([x, y, z]: Vec3): Vec3 {
    return [x / this.unit + this.middle[0], z / this.unit + this.middle[1], (y * 1000) / TALL];
  }
  /** Kilometres in half the fine square. */
  get half(): number {
    return (FINE / 2) * this.unit;
  }
  /** Units in a kilometre. */
  get units(): number {
    return 1 / this.unit;
  }
  box(size: number): Box {
    const [x, y] = this.middle;
    const h = size / 2;
    return [x - h, y - h, x + h, y + h];
  }
  /** Ground, m; null where nobody knows it. */
  ground(x: number, y: number): number | null {
    return this.fineRelief.at(x, y) ?? this.wideRelief.at(x, y);
  }
  land(x: number, y: number): number {
    return this.ground(x, y) ?? 500;
  }
  inside(x: number, y: number, rim = 4): boolean {
    return Math.abs(x - this.middle[0]) < FINE / 2 - rim && Math.abs(y - this.middle[1]) < FINE / 2 - rim;
  }

  private mesh(size: number, n: number, height: (x: number, y: number) => number): Float32Array {
    const [x0, y0] = this.box(size);
    const out = new Float32Array(n * n * 5);
    for (let j = 0, q = 0; j < n; j++)
      for (let i = 0; i < n; i++, q += 5) {
        const x = x0 + (i / (n - 1)) * size;
        const y = y0 + (j / (n - 1)) * size;
        out.set(this.at(x, y, height(x, y)), q);
        out[q + 3] = i / (n - 1);
        out[q + 4] = j / (n - 1);
      }
    return out;
  }
  fine(): { readonly corners: Float32Array; readonly order: Uint16Array } {
    return { corners: this.mesh(FINE, FINE_N, (x, y) => this.land(x, y)), order: grid(FINE_N) };
  }
  /** Without the square in the middle, and without land nobody has. */
  wide(): { readonly corners: Float32Array; readonly order: Uint16Array } {
    const [x0, y0] = this.box(WIDE);
    const cell = WIDE / (WIDE_N - 1);
    const [mx, my] = this.middle;
    const known = (i: number, j: number) => this.wideRelief.at(x0 + i * cell, y0 + j * cell) !== null;
    const rim = FINE / 2 - cell * 1.5;
    return {
      corners: this.mesh(WIDE, WIDE_N, (x, y) => this.wideRelief.at(x, y) ?? 500),
      order: grid(WIDE_N, (i, j) => {
        const x = x0 + (i + 0.5) * cell;
        const y = y0 + (j + 0.5) * cell;
        return (
          !(Math.abs(x - mx) < rim && Math.abs(y - my) < rim) &&
          known(i, j) &&
          known(i + 1, j) &&
          known(i, j + 1) &&
          known(i + 1, j + 1)
        );
      })
    };
  }

  private readonly lit = new Map<
    number,
    { readonly n: number; readonly cell: number; readonly z: Float32Array; readonly steady: Uint8Array }
  >();
  private heights(size: number) {
    let own = this.lit.get(size);
    if (!own) {
      const [x0, y0] = this.box(size);
      const z = new Float32Array(LIGHT_N * LIGHT_N);
      const cell = (size / (LIGHT_N - 1)) * this.unit * 1000;
      for (let j = 0, k = 0; j < LIGHT_N; j++)
        for (let i = 0; i < LIGHT_N; i++, k++)
          z[k] = this.land(x0 + (i / (LIGHT_N - 1)) * size, y0 + (j / (LIGHT_N - 1)) * size);
      const ground = { n: LIGHT_N, cell, z };
      this.lit.set(size, (own = { ...ground, steady: sunlight(ground, STEADY).slice() }));
    }
    return own;
  }
  /** Three bytes a cell: the sun of this hour with its shadows, the steady light, nothing. */
  light(size: number, sun: Sun): Uint8Array {
    const own = this.heights(size);
    const now = sunlight(own, sun);
    const out = new Uint8Array(LIGHT_N * LIGHT_N * 3);
    for (let k = 0; k < now.length; k++) {
      out[k * 3] = now[k]!;
      out[k * 3 + 1] = own.steady[k]!;
    }
    return out;
  }
  /** Heights of the fine square as bytes, for sheets of fog. */
  shape(): Uint8Array {
    return Uint8Array.from(this.heights(FINE).z, byte);
  }
  /** Heights of the air that differ from place to place, as bytes. */
  field(read: (x: number, y: number) => readonly [top: number, base: number, freeze: number]): Uint8Array {
    const [x0, y0] = this.box(FINE);
    const out = new Uint8Array(FIELD_N * FIELD_N * 3);
    for (let j = 0, k = 0; j < FIELD_N; j++)
      for (let i = 0; i < FIELD_N; i++, k += 3)
        read(x0 + (i / (FIELD_N - 1)) * FINE, y0 + (j / (FIELD_N - 1)) * FINE).forEach((z, n) => {
          out[k + n] = byte(z);
        });
    return out;
  }
}

/* ---- things made of flat colour: each corner is east, up, south, red, green, blue, opacity ---- */
export type Corners = number[];
export type Color = Vec3;
export const WHITE: Color = [1, 1, 1];
export function quad(out: Corners, a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: Color, alpha: number): void {
  for (const [x, y, z] of [a, b, c, c, b, d]) out.push(x, y, z, color[0], color[1], color[2], alpha);
}
/** A band that always shows its face to the camera; `back` is the camera's axis towards the eye. */
export function band(
  out: Corners,
  a: Vec3,
  b: Vec3,
  wide: number,
  color: Color,
  alpha: number,
  back: Vec3,
  end = wide
): void {
  const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const n: Vec3 = [d[1] * back[2] - d[2] * back[1], d[2] * back[0] - d[0] * back[2], d[0] * back[1] - d[1] * back[0]];
  const l = Math.hypot(...n) || 1;
  const off = (p: Vec3, by: number): Vec3 => [p[0] + (n[0] / l) * by, p[1] + (n[1] / l) * by, p[2] + (n[2] / l) * by];
  quad(out, off(a, -wide), off(a, wide), off(b, -end), off(b, end), color, alpha);
}
/** An arrow lying in the wind (east, north) at one height. */
export function arrow(
  out: Corners,
  from: Vec3,
  [east, north]: readonly [number, number],
  long: number,
  color: Color,
  back: Vec3
): void {
  const n = Math.hypot(east, north) || 1;
  const dx = east / n;
  const dz = -north / n;
  const w = long * 0.055;
  const tip: Vec3 = [from[0] + dx * long, from[1], from[2] + dz * long];
  const neck: Vec3 = [from[0] + dx * long * 0.72, from[1], from[2] + dz * long * 0.72];
  for (const [ink, thick] of [
    [WHITE, 1.9],
    [color, 1]
  ] as const) {
    band(out, from, neck, w * 0.5 * thick, ink, 1, back);
    for (const side of [-1, 1])
      band(
        out,
        [neck[0] - dz * side * w * 2.7 - dx * w, from[1], neck[2] + dx * side * w * 2.7 - dz * w],
        tip,
        w * 0.5 * thick,
        ink,
        1,
        back
      );
  }
}
