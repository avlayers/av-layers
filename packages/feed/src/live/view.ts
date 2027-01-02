/** Rounds views to steps, so a small movement of the map needs no request and every answer is larger than the screen. */
import type { GeographicBounds, Grid } from '@av/contracts/geometry';
import { UNITS_PER_DEGREE, latLon, metresPerUnit, WORLD, type Box, type LatLon } from '@av/pilot';

export interface View {
  readonly key: string;
  readonly box: Box;
  /** West, south, east, north. West is greater than east if the view crosses the date line. */
  readonly bounds: GeographicBounds;
  /** Smaller pan margin for the large native wind columns, after choosing the ordinary resolution. */
  readonly windBounds?: GeographicBounds;
  readonly middle: LatLon;
  /** Resolution of the data on a grid, for the tiles of the client. */
  readonly metresPerPixel: (grid: Grid) => number;
}
/** Assumed width of the screen, px. */
const SCREEN = 900;
const STEPS = 4;
const round = (v: number): number => Math.round(v * 1e6) / 1e6;
const turn = (lon: number): number => {
  const v = ((((lon + 180) % 360) + 360) % 360) - 180;
  return round(v);
};

/** Metres per pixel when the longer side of `box` spans `pixels`. */
export const metresAcross = ([x0, y0, x1, y1]: Box, pixels: number): number =>
  (Math.max(x1 - x0, y1 - y0) * metresPerUnit((y0 + y1) / 2)) / pixels;

export function viewOf([x0, y0, x1, y1]: Box, steps = STEPS): View {
  const size = 2 ** Math.ceil(Math.log2(Math.max(x1 - x0, y1 - y0, 1)));
  const step = size / steps;
  const down = (v: number) => Math.floor(v / step) * step;
  const up = (v: number) => Math.ceil(v / step) * step;
  const box: Box = [down(x0), Math.max(0, down(y0)), up(x1), Math.min(WORLD, up(y1))];
  const north = latLon([0, box[1]]).lat;
  const south = latLon([0, box[3]]).lat;
  const all = box[2] - box[0] >= WORLD;
  const middle: readonly [number, number] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  const metresPerPixel = metresAcross(box, SCREEN);
  return {
    key: box.join(),
    box,
    middle: { lat: round(latLon(middle).lat), lon: turn(middle[0] / UNITS_PER_DEGREE - 180) },
    bounds: [
      all ? -180 : turn(box[0] / UNITS_PER_DEGREE - 180),
      round(south),
      all ? 180 : turn(box[2] / UNITS_PER_DEGREE - 180),
      round(north)
    ],
    metresPerPixel: () => metresPerPixel
  };
}
