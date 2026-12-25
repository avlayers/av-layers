/** The reach as a picture: deeper blue is more height in hand. */
import type { GlideMap, Units } from '@av/pilot';
import { S } from '../../core/state.ts';
import { edgeOf, shapeOf, valueAt, type Shape } from './shape.ts';

type Rgb = readonly [red: number, green: number, blue: number];
const BLUES: readonly Rgb[] = [
  [173, 200, 246],
  [123, 164, 238],
  [72, 126, 224],
  [34, 88, 196],
  [18, 58, 140]
];
type HeightUnit = Units['height'];
const METRES: Readonly<Record<HeightUnit, number>> = { m: 1, ft: 0.3048 };
/** The height in hand from which on each blue stands: round numbers in the pilot's own unit. */
const STEPS: Readonly<Record<HeightUnit, readonly number[]>> = {
  m: [0, 100, 300, 600, 1000],
  ft: [0, 300, 1000, 2000, 3000]
};
/** The same steps for the key beside the map. */
export const reachKey = (): readonly { readonly color: string; readonly from: number }[] =>
  STEPS[S.units.height].map((from, i) => ({ color: `rgb(${BLUES[i]!.join(' ')})`, from }));

/** How strongly the map is covered, 0 to 255: inside, outside, and inside on the ground in 3D. */
const INSIDE = 132;
const INSIDE_3D = 175;
const VEIL: Rgb = [21, 48, 79];
const VEILED = 84;
/** Everything around the picture goes as quiet as what lies outside of the reach in it. */
export const VEIL_STYLE = `rgba(${VEIL.join()},${(VEILED / 255).toFixed(2)})`;

/** Pixels for a cell. */
const FINE = 3;
const NOT_REACHED = -1;
/** For every pixel the number of its blue. */
function bluesIn({ n, inside, inHand }: Shape, unit: HeightUnit): Int8Array {
  const size = n * FINE;
  const steps = STEPS[unit];
  return new Int8Array(size * size).map((_, i) => {
    const x = ((i % size) + 0.5) / FINE;
    const y = (Math.floor(i / size) + 0.5) / FINE;
    if (valueAt(inside, n, x, y) < 0.5) return NOT_REACHED;
    const high = valueAt(inHand, n, x, y) / METRES[unit];
    return Math.max(
      0,
      steps.findLastIndex(from => high >= from)
    );
  });
}
interface Look {
  readonly inside: number;
  readonly outside: number;
}
function paint(blues: Int8Array, look: Look): HTMLCanvasElement {
  const size = Math.sqrt(blues.length);
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
  const pen = canvas.getContext('2d')!;
  const image = pen.createImageData(size, size);
  blues.forEach((blue, i) => {
    const [red, green, dark] = BLUES[blue] ?? VEIL;
    const at = i * 4;
    image.data[at] = red;
    image.data[at + 1] = green;
    image.data[at + 2] = dark;
    image.data[at + 3] = blue === NOT_REACHED ? look.outside : look.inside;
  });
  pen.putImageData(image, 0, 0);
  return canvas;
}
interface ReachPicture {
  readonly unit: HeightUnit;
  readonly picture: HTMLCanvasElement;
  /** Without the veil around it, for the ground in 3D. */
  readonly bare: HTMLCanvasElement;
  /** The edge, in cells. */
  readonly edge: Path2D;
}
const pictures = new WeakMap<GlideMap, ReachPicture>();
export function pictureOf(map: GlideMap): ReachPicture {
  const unit = S.units.height;
  const held = pictures.get(map);
  if (held?.unit === unit) return held;
  const shape = shapeOf(map);
  const edge = new Path2D();
  for (const [from, to] of edgeOf(shape)) {
    edge.moveTo(...from);
    edge.lineTo(...to);
  }
  const blues = bluesIn(shape, unit);
  const made = {
    unit,
    picture: paint(blues, { inside: INSIDE, outside: VEILED }),
    bare: paint(blues, { inside: INSIDE_3D, outside: 0 }),
    edge
  };
  pictures.set(map, made);
  return made;
}
