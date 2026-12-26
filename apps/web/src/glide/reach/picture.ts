/** The reach as a picture: blue, darker for more height above the ground, or clear over a coloured layer. Lines join places of the same height. */
import type { GlideMap, Units } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { FOOT } from '@av/sky/math';
import { drawn, rgb, scales, stepOf, type Scale } from '@av/tokens';
import { S } from '../../core/state.ts';
import { lineAt, longLines, shapeOf, valueAt, type Piece, type Shape } from './shape.ts';

type HeightUnit = Units['height'];
/** Round numbers in the unit of the pilot, and metres in one unit. */
const SCALES: Readonly<Record<HeightUnit, Scale>> = { m: scales.reachMetres, ft: scales.reachFeet };
const METRES: Readonly<Record<HeightUnit, number>> = { m: 1, ft: FOOT };

/** Pixels for a cell. */
const FINE = 3;
const NOT_REACHED = -1;
/** For every pixel the step of the scale, from 0. */
function stepsIn({ n, inside, heights }: Shape, unit: HeightUnit): Int8Array {
  const size = n * FINE;
  const scale = SCALES[unit];
  return new Int8Array(size * size).map((_, i) => {
    const x = ((i % size) + 0.5) / FINE;
    const y = (Math.floor(i / size) + 0.5) / FINE;
    if (valueAt(inside, n, x, y) < 0.5) return NOT_REACHED;
    return Math.max(0, stepOf(scale, valueAt(heights, n, x, y) / METRES[unit]) - 1);
  });
}
const { opacity, veil: VEIL } = drawn.reach;
/** `inside`: opacity inside of the reach, 0 over a coloured layer. */
function paint(blues: Int8Array, { colors }: Scale, inside: number): HTMLCanvasElement {
  const size = Math.sqrt(blues.length);
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
  const pen = canvas.getContext('2d')!;
  const image = pen.createImageData(size, size);
  const inks = colors.map(rgb);
  const veil = rgb(VEIL.color);
  blues.forEach((blue, i) => {
    const [red, green, dark] = inks[blue] ?? veil;
    const at = i * 4;
    image.data[at] = red;
    image.data[at + 1] = green;
    image.data[at + 2] = dark;
    image.data[at + 3] = 255 * (blue === NOT_REACHED ? VEIL.opacity : inside);
  });
  pen.putImageData(image, 0, 0);
  return canvas;
}
const shapes = new Cache<'', Shape>(1);
const shapeNow = (map: GlideMap): Shape => shapes.of('', () => shapeOf(map), [map]);
const steps = new Cache<HeightUnit, Int8Array>(2);
const pictures = new Cache<string, HTMLCanvasElement>(4);
export function pictureOf(map: GlideMap, isClear: boolean): HTMLCanvasElement {
  const unit = S.units.height;
  const own = () => steps.of(unit, () => stepsIn(shapeNow(map), unit), [map]);
  return pictures.of(`${unit} ${isClear}`, () => paint(own(), SCALES[unit], isClear ? 0 : opacity), [map]);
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
