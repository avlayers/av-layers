/** Hill shading as a picture: light from the north-west and from the sky, on the colour of the height. */
import { rgb, type LandTheme } from '@av/tokens';

type Ink = ReturnType<typeof rgb>;
type Inks = readonly (readonly [height: number, ink: Ink])[];
/** The colour of a height, into `out`. */
function mixInk(inks: Inks, height: number, out: [number, number, number]): void {
  let i = 0;
  while (i < inks.length - 2 && height > inks[i + 1]![0]) i++;
  const [a, from] = inks[i]!;
  const [b, to] = inks[i + 1]!;
  const u = Math.max(0, Math.min(1, (height - a) / (b - a)));
  for (let n = 0; n < 3; n++) out[n] = from[n]! + (to[n]! - from[n]!) * u;
}

/** Heights on a grid whose cells are `metres` wide, row by row from the north. */
interface LandGrid {
  readonly cols: number;
  readonly rows: number;
  readonly metres: number;
  readonly heights: ArrayLike<number>;
}
export function landPicture({ cols, rows, metres, heights }: LandGrid, look: LandTheme): HTMLCanvasElement {
  const at = (column: number, row: number): number => heights[row * cols + column]!;
  const canvas = Object.assign(document.createElement('canvas'), { width: cols, height: rows });
  const c = canvas.getContext('2d')!;
  const image = c.createImageData(cols, rows);
  const ink: [number, number, number] = [0, 0, 0];
  const inks = look.heights.map(([height, color]) => [height, rgb(color)] as const);
  const step = metres * 2;
  for (let j = 0, o = 0; j < rows; j++)
    for (let i = 0; i < cols; i++, o += 4) {
      const z = at(i, j);
      const east = (at(Math.min(cols - 1, i + 1), j) - at(Math.max(0, i - 1), j)) / step;
      const south = (at(i, Math.min(rows - 1, j + 1)) - at(i, Math.max(0, j - 1))) / step;
      const light = (0.62 * east + 0.62 * south + 0.74) / Math.sqrt(1 + (east * east + south * south) * 1.5);
      const shade = 0.42 + 0.72 * Math.max(0, Math.min(1.12, light));
      mixInk(inks, z, ink);
      for (let k = 0; k < 3; k++) image.data[o + k] = Math.min(255, ink[k]! * shade);
      image.data[o + 3] = 255;
    }
  c.putImageData(image, 0, 0);
  return canvas;
}
