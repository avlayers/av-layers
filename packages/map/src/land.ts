/** The shape of the land as a picture: hill shading with light from the north-west and a little sky from above, times the colour of the height. */
import { rgb } from '@av/tokens';
import type { GroundLook } from './stage.ts';

type Ramp = readonly (readonly [height: number, color: string])[];
/** Land by height. Pale where a colour layer lies on top. */
const LAND: Readonly<Record<'stone' | 'classic' | 'slate', Ramp>> = {
  stone: [
    [500, '#c6daaa'],
    [850, '#c3d6a9'],
    [1300, '#ccd9b4'],
    [1750, '#d8dac0'],
    [2150, '#ddd6c6'],
    [2600, '#e2ddd5'],
    [3000, '#f6f6f6'],
    [3300, '#ffffff']
  ],
  classic: [
    [500, '#cfe3be'],
    [900, '#e9ebc0'],
    [1400, '#f0dda8'],
    [2000, '#e2be8c'],
    [2600, '#d8b49e'],
    [3300, '#f7f4f2']
  ],
  slate: [
    [500, '#26384a'],
    [1300, '#2f4458'],
    [2100, '#3d5469'],
    [2900, '#5a7186'],
    [3300, '#7d93a6']
  ]
};
const LOOKS: Readonly<Record<GroundLook, keyof typeof LAND>> = {
  stone: 'stone',
  chart: 'stone',
  classic: 'classic',
  slate: 'slate',
  sat: 'slate'
};
export const rampOf = (look: GroundLook): Ramp => LAND[LOOKS[look]];
function landColor(ramp: Ramp, height: number, out: [number, number, number] = [0, 0, 0]): [number, number, number] {
  let i = 0;
  while (i < ramp.length - 2 && height > ramp[i + 1]![0]) i++;
  const [a, from] = ramp[i]!;
  const [b, to] = ramp[i + 1]!;
  const u = Math.max(0, Math.min(1, (height - a) / (b - a)));
  const p = rgb(from);
  const q = rgb(to);
  for (let n = 0; n < 3; n++) out[n] = p[n]! + (q[n]! - p[n]!) * u;
  return out;
}

const CONTOUR_M = 200;
/** Heights on a grid whose cells are `metres` wide. */
interface LandGrid {
  readonly cols: number;
  readonly rows: number;
  readonly metres: number;
  at(column: number, row: number): number;
}
export function landPicture({ cols, rows, metres, at }: LandGrid, look: GroundLook): HTMLCanvasElement {
  const canvas = Object.assign(document.createElement('canvas'), { width: cols, height: rows });
  const c = canvas.getContext('2d')!;
  const image = c.createImageData(cols, rows);
  const ink: [number, number, number] = [0, 0, 0];
  const ramp = rampOf(look);
  const step = metres * 2;
  const level = (i: number, j: number) => Math.floor(at(i, j) / CONTOUR_M);
  /* the chart has lines of equal height */
  const isContour = (i: number, j: number) =>
    look === 'chart' && i > 0 && j > 0 && (level(i, j) !== level(i - 1, j) || level(i, j) !== level(i, j - 1));
  for (let j = 0, o = 0; j < rows; j++)
    for (let i = 0; i < cols; i++, o += 4) {
      const z = at(i, j);
      const east = (at(Math.min(cols - 1, i + 1), j) - at(Math.max(0, i - 1), j)) / step;
      const south = (at(i, Math.min(rows - 1, j + 1)) - at(i, Math.max(0, j - 1))) / step;
      const light = (0.62 * east + 0.62 * south + 0.74) / Math.sqrt(1 + (east * east + south * south) * 1.5);
      const shade = 0.42 + 0.72 * Math.max(0, Math.min(1.12, light));
      landColor(ramp, z, ink);
      const line = isContour(i, j) ? 0.78 : 1;
      for (let k = 0; k < 3; k++) image.data[o + k] = Math.min(255, ink[k]! * shade * line);
      image.data[o + 3] = 255;
    }
  c.putImageData(image, 0, 0);
  return canvas;
}
