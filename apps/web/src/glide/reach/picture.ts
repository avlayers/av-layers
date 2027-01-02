/**
 * The reach as a picture: red where a glide arrives low, through orange, yellow and green to blue high above the ground, as in v1. Its
 * shadow falls on the land around it. Lines join places of the same height.
 */
import type { GlideMap, Units } from '@av/pilot';
import { Cache } from '@av/air/cache';
import { clamp, FOOT } from '@av/air/math';
import { S } from '@av/state';
import { drawn, rgb, scales, type Scale } from '@av/tokens';
import { ARRIVAL_TOP_M, arrivalRamp } from '@av/tokens/arrival';
import { lineAt, longLines, shapeOf, valueAt, type Piece, type Shape } from './shape.ts';

type HeightUnit = Units['height'];
/** Round numbers in the unit of the pilot, and metres in one unit. */
const SCALES: Readonly<Record<HeightUnit, Scale>> = { m: scales.reachMetres, ft: scales.reachFeet };
const METRES: Readonly<Record<HeightUnit, number>> = { m: 1, ft: FOOT };

/** Pixels for a cell. */
const FINE = 3;
const { shadow } = drawn.reach;
const SHADOW = rgb(shadow.color);
const RAMP = arrivalRamp();
/** Writes the colour at a place, in cells, to `data` at `to`, without a list for each of its million pixels. `wide`: how far the shadow falls, in cells. */
function inkAt({ n, inside, heights, away }: Shape, wide: number) {
  return (data: Uint8ClampedArray, to: number, x: number, y: number): void => {
    if (valueAt(inside, n, x, y) >= 0.5) {
      const at = Math.round(clamp(valueAt(heights, n, x, y), 0, ARRIVAL_TOP_M)) * 4;
      data[to] = RAMP[at]!;
      data[to + 1] = RAMP[at + 1]!;
      data[to + 2] = RAMP[at + 2]!;
      data[to + 3] = RAMP[at + 3]!;
      return;
    }
    const share = clamp(1 - valueAt(away, n, x, y) / wide);
    data[to] = SHADOW[0];
    data[to + 1] = SHADOW[1];
    data[to + 2] = SHADOW[2];
    data[to + 3] = 255 * (shadow.opacity * share ** 2);
  };
}
function paint(shape: Shape, wide: number): HTMLCanvasElement {
  const { n, away } = shape;
  const size = n * FINE;
  const ink = inkAt(shape, wide);
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
  const pen = canvas.getContext('2d')!;
  const image = pen.createImageData(size, size);
  for (let cell = 0; cell < n * n; cell++) {
    /* beyond its shadow the picture is clear */
    if (away[cell]! > wide + 1) continue;
    const [left, top] = [(cell % n) * FINE, Math.floor(cell / n) * FINE];
    for (let y = top; y < top + FINE; y++)
      for (let x = left; x < left + FINE; x++) ink(image.data, (y * size + x) * 4, (x + 0.5) / FINE, (y + 0.5) / FINE);
  }
  pen.putImageData(image, 0, 0);
  return canvas;
}
const shapes = new Cache<'', Shape>(1);
const shapeNow = (map: GlideMap): Shape => shapes.of('', () => shapeOf(map), [map]);
const pictures = new Cache<'', HTMLCanvasElement>(1);
export const pictureOf = (map: GlideMap): HTMLCanvasElement =>
  pictures.of('', () => paint(shapeNow(map), shadow.metres / map.reach.ground.cell), [map]);

function pathOf(pieces: readonly Piece[]): Path2D {
  const path = new Path2D();
  for (const [from, to] of pieces) {
    path.moveTo(...from);
    path.lineTo(...to);
  }
  return path;
}
/** The line of a height above the ground, in the unit of the pilot. */
interface HeightLine {
  readonly height: number;
  readonly path: Path2D;
  readonly pieces: readonly Piece[];
}
interface ReachLines {
  readonly edge: Path2D;
  readonly heights: readonly HeightLine[];
}
/** Nearer to the edge the heights fall so fast that their lines would only double it, in pieces. */
const WELL_INSIDE = 0.75;
/** Shorter lines are left out, in pieces. */
const LEAST = 12;
const lines = new Cache<HeightUnit, ReachLines>(2);
/** The edge of the reach, and the lines of the heights at which the colours of the scale change. In units of cells. */
export function linesOf(map: GlideMap): ReachLines {
  const unit = S.units.height;
  return lines.of(unit, () => {
    const { n, inside, heights } = shapeNow(map);
    const isIn = (cell: number): boolean => inside[cell]! > WELL_INSIDE;
    const over = SCALES[unit].steps.filter(height => height > 0);
    return {
      edge: pathOf(lineAt(inside, n, 0.5)),
      heights: over.map(height => {
        const pieces = longLines(lineAt(heights, n, height * METRES[unit], isIn), LEAST);
        return { height, pieces, path: pathOf(pieces) };
      })
    };
  }, [map]);
}
