/** The reach as a picture: blue, darker for more height above the ground, or clear over a coloured layer. Lines join places of the same height. */
import type { GlideMap, Units } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { FOOT } from '@av/sky/math';
import { drawn, rgb, scales, stepOf, type Scale } from '@av/tokens';
import { S } from '../../core/state.ts';
import { lineAt, NEAR_EDGE, shapeOf, valueAt, type Piece, type Shape } from './shape.ts';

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
/** On the map without a coloured layer and over one, and in the 3D view: opacities inside and outside of the reach, 0 to 1. */
const { opacity, opacity3d, veil: VEIL } = drawn.reach;
const LOOKS = {
  map: { inside: opacity, outside: VEIL.opacity },
  over: { inside: 0, outside: VEIL.opacity },
  relief: { inside: opacity3d, outside: 0 }
} as const;
type Look = keyof typeof LOOKS;
function paint(blues: Int8Array, { colors }: Scale, look: Look): HTMLCanvasElement {
  const { inside, outside } = LOOKS[look];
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
    image.data[at + 3] = 255 * (blue === NOT_REACHED ? outside : inside);
  });
  pen.putImageData(image, 0, 0);
  return canvas;
}
const shapes = new Cache<'', Shape>(1);
const shapeNow = (map: GlideMap): Shape => shapes.of('', () => shapeOf(map), [map]);
const steps = new Cache<HeightUnit, Int8Array>(2);
const pictures = new Cache<string, HTMLCanvasElement>(4);
export function pictureOf(map: GlideMap, look: Look): HTMLCanvasElement {
  const unit = S.units.height;
  const own = () => steps.of(unit, () => stepsIn(shapeNow(map), unit), [map]);
  return pictures.of(`${unit} ${look}`, () => paint(own(), SCALES[unit], look), [map]);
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
const lines = new Cache<HeightUnit, ReachLines>(2);
/** The edge of the reach, and the lines of the heights at which the colours of the scale change. In units of cells. */
export function linesOf(map: GlideMap): ReachLines {
  const unit = S.units.height;
  return lines.of(unit, () => {
    const { n, inside, heights } = shapeNow(map);
    const isIn = (cell: number): boolean => inside[cell]! > NEAR_EDGE;
    const over = SCALES[unit].steps.filter(height => height > 0);
    return {
      edge: pathOf(lineAt(inside, n, 0.5)),
      heights: over.map(height => {
        const pieces = lineAt(heights, n, height * METRES[unit], isIn);
        return { height, pieces, path: pathOf(pieces) };
      })
    };
  }, [map]);
}
