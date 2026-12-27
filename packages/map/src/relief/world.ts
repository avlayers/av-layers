/** The ground: a fine square around the subject, a wide one to the horizon, and sunlight on both. Kilometres east, up and south of the subject. */
import { metresPerUnit, squareAround, sunlight, type Box, type Pos, type Relief } from '@av/pilot';
import type { Vec3 } from './gl.ts';
import type { Conditions } from './scene.ts';

/** Exaggeration of heights. */
export const TALL = 1.15;
/** Width of the fine and of the wide square, units, and samples a side of both, of the light and of the fields of the air. */
export const FINE = 360;
export const WIDE = 1016;
export const LIGHT_N = 181;
export const FIELD_N = 25;
const FINE_N = 241;
const WIDE_N = 128;
/** Metres between two heights of both, as they are loaded. */
const FINE_CELL = 110;
const WIDE_CELL = 600;
/** Height of a full byte in a texture, m: above all land but the highest summits, and so without a line on the slopes. */
export const HIGHEST_M = 8500;
const byte = (metres: number): number => Math.max(0, Math.min(255, (metres / HIGHEST_M) * 255));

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
/** Constant light from the north-west, so the shape is visible at noon. */
const CONSTANT_SUN: Sun = { height: 48, from: 315 };

interface Lit {
  readonly n: number;
  readonly cell: number;
  readonly z: Float32Array;
  readonly steady: Uint8Array;
}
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

  isMadeOf(fine: Relief, wide: Relief): boolean {
    return fine === this.fineRelief && wide === this.wideRelief;
  }

  /** World position and metres above the sea to a point. */
  toPoint(x: number, y: number, z: number): Vec3 {
    return [(x - this.middle[0]) * this.unit, (z / 1000) * TALL, (y - this.middle[1]) * this.unit];
  }
  fromPoint([x, y, z]: Vec3): Vec3 {
    return [x / this.unit + this.middle[0], z / this.unit + this.middle[1], (y * 1000) / TALL];
  }
  /** Half the width of the fine square, km. */
  get half(): number {
    return (FINE / 2) * this.unit;
  }
  /** Units per km. */
  get units(): number {
    return 1 / this.unit;
  }
  box(size: number): Box {
    return squareAround(this.middle, size / 2);
  }
  /** Ground, m; null where it is not known. */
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
        out.set(this.toPoint(x, y, height(x, y)), q);
        out[q + 3] = i / (n - 1);
        out[q + 4] = j / (n - 1);
      }
    return out;
  }
  fine(): { readonly corners: Float32Array; readonly order: Uint16Array } {
    return { corners: this.mesh(FINE, FINE_N, (x, y) => this.land(x, y)), order: grid(FINE_N) };
  }
  /** Without the fine square, and without squares that have no heights. */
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

  private readonly squares = new Map<number, Lit>();
  /** Heights of a square, and the constant light on it. */
  private lit(size: number): Lit {
    const cached = this.squares.get(size);
    if (cached) return cached;
    const [x0, y0] = this.box(size);
    const step = size / (LIGHT_N - 1);
    const z = Float32Array.from({ length: LIGHT_N * LIGHT_N }, (_, k) =>
      this.land(x0 + (k % LIGHT_N) * step, y0 + Math.floor(k / LIGHT_N) * step)
    );
    const ground = { n: LIGHT_N, cell: step * this.unit * 1000, z };
    const square = { ...ground, steady: sunlight(ground, CONSTANT_SUN) };
    this.squares.set(size, square);
    return square;
  }
  /** Three bytes per cell: sunlight with shadows, the constant light, unused. */
  light(size: number, sun: Sun): Uint8Array {
    const own = this.lit(size);
    const now = sunlight(own, sun);
    const out = new Uint8Array(LIGHT_N * LIGHT_N * 3);
    for (let k = 0; k < now.length; k++) {
      out[k * 3] = now[k]!;
      out[k * 3 + 1] = own.steady[k]!;
    }
    return out;
  }
  /** Heights of the fine square as bytes, for layers of fog. */
  shape(): Uint8Array {
    return Uint8Array.from(this.lit(FINE).z, byte);
  }
  /** Heights in the air that vary by place, as bytes. Where there is none it is the highest one. */
  field(read: Conditions['heights']): Uint8Array {
    const [x0, y0] = this.box(FINE);
    const out = new Uint8Array(FIELD_N * FIELD_N * 3);
    for (let j = 0, k = 0; j < FIELD_N; j++)
      for (let i = 0; i < FIELD_N; i++, k += 3)
        read(x0 + (i / (FIELD_N - 1)) * FINE, y0 + (j / (FIELD_N - 1)) * FINE).forEach((z, n) => {
          out[k + n] = byte(z ?? HIGHEST_M);
        });
    return out;
  }
}

/** Heights of a box, about `cell` metres apart, or the state of a request for them. */
export type ReadHeights = (box: Box, cell: number) => Relief | 'coming' | 'lost';
/** The wide ground loads first and stands in for the fine one, so there is a picture after half of the tiles. */
export function groundAround(at: Pos, read: ReadHeights): readonly [fine: Relief, wide: Relief] | 'coming' | 'lost' {
  const wide = read(squareAround(at, WIDE / 2), WIDE_CELL);
  if (typeof wide === 'string') return wide;
  const fine = read(squareAround(at, FINE / 2), FINE_CELL);
  return [typeof fine === 'string' ? wide : fine, wide];
}
