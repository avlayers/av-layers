/** A coloured layer as a picture. Values are sampled on a grid that is fixed to the map and interpolated per pixel. */
import { drawn, rgb, type Scale } from '@av/tokens';

/** The places of samples. */
export interface Places {
  /** World position of the first one, and the distance between two. */
  readonly x0: number;
  readonly y0: number;
  readonly step: number;
  readonly cols: number;
  readonly rows: number;
}
export interface ValueGrid extends Places {
  /** NaN where there is no value. */
  readonly v: Float32Array;
  /** 1 where the field had no answer (undefined), so a later grid reads the place again. */
  readonly unread?: Uint8Array;
}
type Box = readonly [x0: number, y0: number, x1: number, y1: number];
export const isCovering = ({ x0, y0, step, cols, rows }: Places, [left, top, right, bottom]: Box): boolean =>
  x0 <= left && y0 <= top && x0 + (cols - 1) * step >= right && y0 + (rows - 1) * step >= bottom;
/** Between two places about `gap` px apart, world units. It doubles or halves with the zoom, so the places are fixed to the map. */
export const gridStep = (k: number, gap: number): number => 2 ** Math.round(Math.log2(gap / k));
/** The places that cover a box. */
export function placesOver([x0, y0, x1, y1]: Box, step: number): Places {
  const i0 = Math.floor(x0 / step);
  const j0 = Math.floor(y0 / step);
  return {
    ...{ x0: i0 * step, y0: j0 * step, step },
    cols: Math.ceil(x1 / step) - i0 + 1,
    rows: Math.ceil(y1 / step) - j0 + 1
  };
}
/** The values at the places. The answers that `before` has at the same step are copied, so only new and unanswered places are read. */
export function sampleGrid(
  at: (x: number, y: number) => number | null | undefined,
  places: Places,
  before?: ValueGrid
): ValueGrid {
  const { x0, y0, step, cols, rows } = places;
  const v = new Float32Array(cols * rows);
  const unread = new Uint8Array(cols * rows);
  const old = before?.step === step ? before : null;
  /* both grids are on multiples of the step; without an old one every column is before its first */
  const di = old ? Math.round((x0 - old.x0) / step) : -cols;
  const dj = old ? Math.round((y0 - old.y0) / step) : 0;
  for (let j = 0, n = 0; j < rows; j++)
    for (let i = 0; i < cols; i++, n++) {
      const bi = i + di;
      const bj = j + dj;
      const k = bi >= 0 && bj >= 0 && bi < old!.cols && bj < old!.rows ? bj * old!.cols + bi : -1;
      if (k >= 0 && !old!.unread?.[k]) v[n] = old!.v[k]!;
      else {
        const value = at(x0 + i * step, y0 + j * step);
        unread[n] = +(value === undefined);
        v[n] = value ?? NaN;
      }
    }
  return { ...places, v, unread };
}

interface Paint {
  readonly scale: Scale;
  /** A second scale for values below zero: sinking air. */
  readonly below?: Scale;
  /** A second grid of the same shape to blend in: the next hour. */
  readonly next?: { readonly v: Float32Array; readonly share: number };
}
/** The colours of a layer from its lowest value to its highest. Between two limits is one colour, and 0 is transparent. */
interface Bands {
  readonly limits: readonly number[];
  readonly inks: readonly number[];
}
/** The colours of a scale as RGBA pixels. Each is one number, whose lowest byte is the first one in memory. */
const inksOf = ({ colors, opacities }: Scale): readonly number[] =>
  colors.map((color, i) => {
    const bytes = [...rgb(color), Math.round(255 * drawn.layer.opacity * (opacities?.[i] ?? 1))];
    return bytes.reduceRight((all, byte) => all * 256 + byte, 0);
  });
const bandsOf = ({ scale, below }: Paint): Bands => ({
  limits: [...(below?.steps.map(step => -step).toReversed() ?? []), ...scale.steps],
  inks: [...(below ? inksOf(below).toReversed() : []), 0, ...inksOf(scale)]
});
/** The samples, blended with the next hour. If one of the two is missing, the nearest hour counts. */
function valuesOf(v: Float32Array, next: Paint['next']): Float32Array {
  if (!next) return v;
  return v.map((now, n) => {
    const then = next.v[n]!;
    if (Number.isNaN(now) || Number.isNaN(then)) return next.share < 0.5 ? now : then;
    return now + (then - now) * next.share;
  });
}
/** RGBA pixels, `size` for each cell of the grid, an even number. */
export function paintGrid(
  { cols, rows, v }: ValueGrid,
  size: number,
  paint: Paint
): { readonly w: number; readonly h: number; readonly pixels: Uint8ClampedArray<ArrayBuffer> } {
  const w = (cols - 1) * size;
  const h = (rows - 1) * size;
  const pixels = new Uint32Array(w * h);
  const { limits, inks } = bandsOf(paint);
  const values = valuesOf(v, paint.next);
  /** The band of a value. The search begins at the last one, because neighbours have similar values. */
  let last = 0;
  const bandOf = (value: number): number => {
    while (value >= limits[last]!) last++;
    while (value < limits[last - 1]!) last--;
    return last;
  };
  /** A square with one colour; `first` is its first pixel. */
  const fill = (first: number, ink: number, side = size): void => {
    if (!ink) return;
    for (let row = 0; row < side; row++)
      for (let column = 0; column < side; column++) pixels[first + row * w + column] = ink;
  };
  /** A cell with a missing sample. Each of the others has the quarter around it, so the colour ends in the middle between the two. */
  const fillQuarters = (first: number, corners: readonly number[]): void => {
    const half = size / 2;
    corners.forEach((value, n) => {
      if (!Number.isNaN(value)) fill(first + (n % 2) * half + Math.floor(n / 2) * half * w, inks[bandOf(value)]!, half);
    });
  };
  /** A cell with several, between its four samples. */
  const blendCell = (first: number, a: number, b: number, c: number, d: number): void => {
    for (let row = 0; row < size; row++) {
      const down = (row + 0.5) / size;
      const left = a + (c - a) * down;
      const right = b + (d - b) * down;
      for (let column = 0; column < size; column++)
        pixels[first + row * w + column] = inks[bandOf(left + ((right - left) * (column + 0.5)) / size)]!;
    }
  };
  for (let j = 0; j < rows - 1; j++)
    for (let i = 0; i < cols - 1; i++) {
      const n = j * cols + i;
      const [a, b, c, d] = [values[n]!, values[n + 1]!, values[n + cols]!, values[n + cols + 1]!];
      const first = (j * w + i) * size;
      const lowest = Math.min(a, b, c, d);
      if (Number.isNaN(lowest)) {
        fillQuarters(first, [a, b, c, d]);
        continue;
      }
      const band = bandOf(lowest);
      if (bandOf(Math.max(a, b, c, d)) === band) fill(first, inks[band]!);
      else blendCell(first, a, b, c, d);
    }
  return { w, h, pixels: new Uint8ClampedArray(pixels.buffer) };
}
