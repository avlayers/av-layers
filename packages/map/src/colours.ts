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
/** RGBA pixels, `size` to each side of a sample. The picture starts at the first sample and ends at the last. */
export function paintGrid(
  grid: ValueGrid,
  size: number,
  { scale, below, alpha = 205, next }: Paint
): { readonly w: number; readonly h: number; readonly pixels: Uint8ClampedArray<ArrayBuffer> } {
  const { cols, rows, v } = grid;
  const w = (cols - 1) * size;
  const h = (rows - 1) * size;
  const pixels = new Uint8ClampedArray(w * h * 4);
  const steps = scale.steps;
  const inks = scale.colors.map(rgb);
  const low = steps[0]!;
  const downSteps = below?.steps;
  const downInks = below?.colors.map(rgb);
  const down = downSteps ? -downSteps[0]! : -Infinity;
  const at = next
    ? (n: number) => {
        const a = v[n]!;
        const b = next.v[n]!;
        return a !== a ? b : b !== b ? a : a + (b - a) * next.share;
      }
    : (n: number) => v[n]!;
  for (let j = 0; j < rows - 1; j++)
    for (let i = 0; i < cols - 1; i++) {
      const n = j * cols + i;
      const a = at(n);
      const b = at(n + 1);
      const c = at(n + cols);
      const d = at(n + cols + 1);
      if (a !== a || b !== b || c !== c || d !== d) continue;
      const top = Math.max(a, b, c, d);
      if (top < low && Math.min(a, b, c, d) > down) continue;
      for (let q = 0; q < size; q++) {
        const t = (q + 0.5) / size;
        const left = a + (c - a) * t;
        const right = b + (d - b) * t;
        for (let p = 0, o = ((j * size + q) * w + i * size) * 4; p < size; p++, o += 4) {
          const z = left + ((right - left) * (p + 0.5)) / size;
          let ink: readonly [number, number, number] | undefined;
          if (z >= low) {
            let m = 1;
            while (m < steps.length && z >= steps[m]!) m++;
            ink = inks[m - 1];
          } else if (z <= down) {
            let m = 1;
            while (m < downSteps!.length && -z >= downSteps![m]!) m++;
            ink = downInks![m - 1];
          }
          if (!ink) continue;
          pixels[o] = ink[0];
          pixels[o + 1] = ink[1];
          pixels[o + 2] = ink[2];
          pixels[o + 3] = alpha;
        }
      }
    }
  return { w, h, pixels };
}
