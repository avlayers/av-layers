/**
 * The reach as a picture: blue, darker for more height above the ground, or clear over a coloured layer. Its shadow falls on the land around
 * it, so farther out the colours of a layer are as on its scale. Lines join places of the same height.
 */
import type { GlideMap, Units } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { clamp, FOOT } from '@av/sky/math';
import { drawn, rgb, scales, stepOf, type Scale } from '@av/tokens';
import { S } from '../../core/state.ts';
import { lineAt, longLines, shapeOf, valueAt, type Piece, type Shape } from './shape.ts';

type HeightUnit = Units['height'];
/** Round numbers in the unit of the pilot, and metres in one unit. */
const SCALES: Readonly<Record<HeightUnit, Scale>> = { m: scales.reachMetres, ft: scales.reachFeet };
const METRES: Readonly<Record<HeightUnit, number>> = { m: 1, ft: FOOT };

/** Pixels for a cell. */
const FINE = 3;
const { opacity, shadow } = drawn.reach;
type Ink = readonly [red: number, green: number, blue: number, opacity: number];
const SHADOW = rgb(shadow.color);
/** The colour at a place, in cells. `wide`: how far the shadow falls, in cells. */
function inkAt({ n, inside, heights, away }: Shape, unit: HeightUnit, isClear: boolean, wide: number) {
  const inks = SCALES[unit].colors.map((color): Ink => [...rgb(color), isClear ? 0 : opacity]);
  return (x: number, y: number): Ink => {
    if (valueAt(inside, n, x, y) >= 0.5)
      return inks[Math.max(0, stepOf(SCALES[unit], valueAt(heights, n, x, y) / METRES[unit]) - 1)]!;
    const share = clamp(1 - valueAt(away, n, x, y) / wide);
    return [...SHADOW, shadow.opacity * share ** 2];
  };
}
function paint(shape: Shape, unit: HeightUnit, isClear: boolean, wide: number): HTMLCanvasElement {
  const { n, away } = shape;
  const size = n * FINE;
  const ink = inkAt(shape, unit, isClear, wide);
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
  const pen = canvas.getContext('2d')!;
  const image = pen.createImageData(size, size);
  for (let cell = 0; cell < n * n; cell++) {
    /* beyond its shadow the picture is clear */
    if (away[cell]! > wide + 1) continue;
    const [left, top] = [(cell % n) * FINE, Math.floor(cell / n) * FINE];
    for (let i = 0; i < FINE * FINE; i++) {
      const [x, y] = [left + (i % FINE), top + Math.floor(i / FINE)];
      const [red, green, blue, share] = ink((x + 0.5) / FINE, (y + 0.5) / FINE);
      image.data.set([red, green, blue, 255 * share], (y * size + x) * 4);
    }
  }
  pen.putImageData(image, 0, 0);
  return canvas;
}
const shapes = new Cache<'', Shape>(1);
const shapeNow = (map: GlideMap): Shape => shapes.of('', () => shapeOf(map), [map]);
const pictures = new Cache<string, HTMLCanvasElement>(4);
export function pictureOf(map: GlideMap, isClear: boolean): HTMLCanvasElement {
  const unit = S.units.height;
  const make = (): HTMLCanvasElement => paint(shapeNow(map), unit, isClear, shadow.metres / map.reach.ground.cell);
  return pictures.of(`${unit} ${isClear}`, make, [map]);
}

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
