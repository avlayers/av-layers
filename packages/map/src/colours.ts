/** Turns values into a coloured picture. Values are sampled on a grid tied to the ground and coloured in between, so edges stay crisp and nothing swims. */
import { rgb, type Scale } from '@av/tokens';

export interface ValueGrid {
  /** World position of the first sample and the units between samples. */
  readonly x0: number;
  readonly y0: number;
  readonly step: number;
  readonly cols: number;
  readonly rows: number;
  /** NaN where nothing is known. */
  readonly v: Float32Array;
}
/** Samples `at` over a box: about `gap` pixels apart, on a grid that doubles or halves with the zoom. */
export function sampleGrid(
  at: (x: number, y: number) => number | null,
  [x0, y0, x1, y1]: readonly [number, number, number, number],
  k: number,
  gap: number
): ValueGrid {
  const step = 2 ** Math.round(Math.log2(gap / k));
  const i0 = Math.floor(x0 / step);
  const j0 = Math.floor(y0 / step);
  const cols = Math.ceil(x1 / step) - i0 + 1;
  const rows = Math.ceil(y1 / step) - j0 + 1;
  const v = new Float32Array(cols * rows);
  for (let j = 0, n = 0; j < rows; j++)
    for (let i = 0; i < cols; i++, n++) v[n] = at((i0 + i) * step, (j0 + j) * step) ?? NaN;
  return { x0: i0 * step, y0: j0 * step, step, cols, rows, v };
}

interface Paint {
  readonly scale: Scale;
  /** A second scale for values below zero: air that sinks. */
  readonly below?: Scale;
  /** 0 to 255. */
  readonly alpha?: number;
  /** Blends a second grid of the same shape in: the next hour while time moves. */
  readonly next?: { readonly v: Float32Array; readonly share: number };
}
type Ink = readonly [red: number, green: number, blue: number];
/** Which step of a scale a value has reached, from its first one on. */
function stepOf(steps: readonly number[], value: number): number {
  let step = 0;
  while (step < steps.length - 1 && value >= steps[step + 1]!) step++;
  return step;
}
/** The colour of a value, or null where the ground shows through. */
function inkFor(scale: Scale, below: Scale | undefined): { readonly of: (value: number) => Ink | null; clear: Range } {
  const [inks, downInks] = [scale.colors.map(rgb), below?.colors.map(rgb)];
  const low = scale.steps[0]!;
  const down = below ? -below.steps[0]! : -Infinity;
  return {
    clear: { from: down, to: low },
    of: value => {
      if (value >= low) return inks[stepOf(scale.steps, value)]!;
      return below && value <= down ? downInks![stepOf(below.steps, -value)]! : null;
    }
  };
}
/** Values between these two have no colour. */
interface Range {
  readonly from: number;
  readonly to: number;
}
/** The value of a sample, on its way to the next hour while time moves. Where one of the two is not known the other speaks alone. */
function valuesOf(v: Float32Array, next: Paint['next']): (n: number) => number {
  if (!next) return n => v[n]!;
  return n => {
    const [now, then] = [v[n]!, next.v[n]!];
    if (Number.isNaN(now)) return then;
    return Number.isNaN(then) ? now : now + (then - now) * next.share;
  };
}
/** RGBA pixels, `size` to each side of a sample. The picture starts at the first sample and ends at the last. */
export function paintGrid(
  { cols, rows, v }: ValueGrid,
  size: number,
  { scale, below, alpha = 205, next }: Paint
): { readonly w: number; readonly h: number; readonly pixels: Uint8ClampedArray<ArrayBuffer> } {
  const w = (cols - 1) * size;
  const h = (rows - 1) * size;
  const pixels = new Uint8ClampedArray(w * h * 4);
  const { of: ink, clear } = inkFor(scale, below);
  const at = valuesOf(v, next);
  /** One cell between four samples, `first` its first pixel. */
  const cell = (first: number, a: number, b: number, c: number, d: number): void => {
    for (let row = 0; row < size; row++) {
      const down = (row + 0.5) / size;
      const left = a + (c - a) * down;
      const right = b + (d - b) * down;
      for (let column = 0; column < size; column++) {
        const color = ink(left + ((right - left) * (column + 0.5)) / size);
        if (!color) continue;
        const o = (first + row * w + column) * 4;
        pixels[o] = color[0];
        pixels[o + 1] = color[1];
        pixels[o + 2] = color[2];
        pixels[o + 3] = alpha;
      }
    }
  };
  for (let j = 0; j < rows - 1; j++)
    for (let i = 0; i < cols - 1; i++) {
      const n = j * cols + i;
      const [a, b, c, d] = [at(n), at(n + 1), at(n + cols), at(n + cols + 1)];
      const highest = Math.max(a, b, c, d);
      const isClear = highest < clear.to && Math.min(a, b, c, d) > clear.from;
      if (!isClear && !Number.isNaN(highest)) cell((j * w + i) * size, a, b, c, d);
    }
  return { w, h, pixels };
}
