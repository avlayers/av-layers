/** Views in steps, so a map that is dragged a little asks nothing new, and every answer covers more than the screen that asked for it. */
import type { GeographicBounds } from '@av/contracts/geometry';
import { latLon, metresPerUnit, WORLD, type LatLon } from '@av/pilot';
import type { Box } from '../feed.ts';

export interface View {
  readonly key: string;
  readonly box: Box;
  /** West, south, east, north; west is the greater one where a view crosses the date line. */
  readonly bounds: GeographicBounds;
  readonly middle: LatLon;
  /** How fine the data has to be, for a screen this view fills. */
  readonly metresPerPixel: number;
}
/** Pixels a view is taken to fill. */
const SCREEN = 900;
const STEPS = 4;
const round = (v: number): number => Math.round(v * 1e6) / 1e6;
const turn = (lon: number): number => {
  const v = ((((lon + 180) % 360) + 360) % 360) - 180;
  return round(v);
};

export function viewOf([x0, y0, x1, y1]: Box): View {
  const size = 2 ** Math.ceil(Math.log2(Math.max(x1 - x0, y1 - y0, 1)));
  const step = size / STEPS;
  const down = (v: number) => Math.floor(v / step) * step;
  const up = (v: number) => Math.ceil(v / step) * step;
  const box: Box = [down(x0), Math.max(0, down(y0)), up(x1), Math.min(WORLD, up(y1))];
  const north = latLon([0, box[1]]).lat;
  const south = latLon([0, box[3]]).lat;
  const all = box[2] - box[0] >= WORLD;
  const middle: readonly [number, number] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  return {
    key: box.join(),
    box,
    middle: { lat: round(latLon(middle).lat), lon: turn(middle[0] / 1024 - 180) },
    bounds: [all ? -180 : turn(box[0] / 1024 - 180), round(south), all ? 180 : turn(box[2] / 1024 - 180), round(north)],
    metresPerPixel: (Math.max(box[2] - box[0], box[3] - box[1]) * metresPerUnit(middle[1])) / SCREEN
  };
}
