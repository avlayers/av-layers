/** The reach as a picture: deeper blue is more height in hand. */
import type { GlideMap } from '@av/pilot';
import { edgeOf, shapeOf, valueAt, type Shape } from './shape.ts';

type Rgb = readonly [red: number, green: number, blue: number];
/** Colours by height in hand, from this many metres on. */
const BLUES: readonly { readonly from: number; readonly rgb: Rgb }[] = [
  { from: 0, rgb: [173, 200, 246] },
  { from: 100, rgb: [123, 164, 238] },
  { from: 300, rgb: [72, 126, 224] },
  { from: 600, rgb: [34, 88, 196] },
  { from: 1000, rgb: [18, 58, 140] }
];
/** The same steps for the key beside the map. */
export const REACH_KEY = BLUES.map(({ from, rgb }) => ({ color: `rgb(${rgb.join(' ')})`, metres: from }));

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
function bluesIn({ n, inside, inHand }: Shape): Int8Array {
  const size = n * FINE;
  return new Int8Array(size * size).map((_, i) => {
    const x = ((i % size) + 0.5) / FINE;
    const y = (Math.floor(i / size) + 0.5) / FINE;
    if (valueAt(inside, n, x, y) < 0.5) return NOT_REACHED;
    const metres = valueAt(inHand, n, x, y);
    return Math.max(
      0,
      BLUES.findLastIndex(({ from }) => metres >= from)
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
    const [red, green, dark] = BLUES[blue]?.rgb ?? VEIL;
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
  readonly picture: HTMLCanvasElement;
  /** Without the veil around it, for the ground in 3D. */
  readonly bare: HTMLCanvasElement;
  /** The edge, in cells. */
  readonly edge: Path2D;
}
const pictures = new WeakMap<GlideMap, ReachPicture>();
export function pictureOf(map: GlideMap): ReachPicture {
  const held = pictures.get(map);
  if (held) return held;
  const shape = shapeOf(map);
  const edge = new Path2D();
  for (const [from, to] of edgeOf(shape)) {
    edge.moveTo(...from);
    edge.lineTo(...to);
  }
  const blues = bluesIn(shape);
  const made = {
    picture: paint(blues, { inside: INSIDE, outside: VEILED }),
    bare: paint(blues, { inside: INSIDE_3D, outside: 0 }),
    edge
  };
  pictures.set(map, made);
  return made;
}
