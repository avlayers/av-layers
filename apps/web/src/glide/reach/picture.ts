/** The reach as a picture: a darker blue is more height above the ground. */
import type { GlideMap, Units } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { FOOT } from '@av/sky/math';
import { drawn, rgb, scales, stepOf, type Scale } from '@av/tokens';
import { S } from '../../core/state.ts';
import { edgeOf, shapeOf, valueAt, type Shape } from './shape.ts';

type HeightUnit = Units['height'];
/** Round numbers in the unit of the pilot, and metres in one unit. */
const SCALES: Readonly<Record<HeightUnit, Scale>> = { m: scales.reachMetres, ft: scales.reachFeet };
const METRES: Readonly<Record<HeightUnit, number>> = { m: 1, ft: FOOT };
export const reachKey = (): readonly { readonly color: string; readonly from: number }[] => {
  const { steps, colors } = SCALES[S.units.height];
  return steps.map((from, i) => ({ color: colors[i]!, from }));
};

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
/** Opacities, 0 to 1. */
interface Look {
  readonly inside: number;
  readonly outside: number;
}
function paint(blues: Int8Array, { colors }: Scale, { inside, outside }: Look): HTMLCanvasElement {
  const size = Math.sqrt(blues.length);
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
  const pen = canvas.getContext('2d')!;
  const image = pen.createImageData(size, size);
  const inks = colors.map(rgb);
  const veil = rgb(drawn.reach.veil.color);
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
interface ReachPicture {
  readonly picture: HTMLCanvasElement;
  /** Without the veil, for the 3D view. */
  readonly bare: HTMLCanvasElement;
  /** In units of cells. */
  readonly edge: Path2D;
}
const pictures = new Cache<HeightUnit, ReachPicture>(2);
export function pictureOf(map: GlideMap): ReachPicture {
  const unit = S.units.height;
  return pictures.of(unit, () => paintReach(map, unit), [map]);
}
function paintReach(map: GlideMap, unit: HeightUnit): ReachPicture {
  const shape = shapeOf(map);
  const edge = new Path2D();
  for (const [from, to] of edgeOf(shape)) {
    edge.moveTo(...from);
    edge.lineTo(...to);
  }
  const blues = stepsIn(shape, unit);
  const { opacity, opacity3d, veil } = drawn.reach;
  return {
    picture: paint(blues, SCALES[unit], { inside: opacity, outside: veil.opacity }),
    bare: paint(blues, SCALES[unit], { inside: opacity3d, outside: 0 }),
    edge
  };
}
