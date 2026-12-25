/** The terrain for the weather: heights, valley floors, and the edge of the Alps. Positions are in units from the north-west corner of the region. */
import { latLon, type Relief } from '@av/pilot';
import { clamp, mix, smoothstep } from '@av/sky/math';
import { ORIGIN } from '../ground.ts';

export const WIDTH = 1024;
export const HEIGHT = 1516;
/** Grid of the valley floors: size of a cell, samples per side of a cell, and number of neighbouring cells. */
const COLS = 64;
const ROWS = 95;
const SAMPLES = 6;
const AROUND = 2;
const CELL_X = WIDTH / COLS;
const CELL_Y = HEIGHT / ROWS;

export const latitude = (y: number): number => latLon([ORIGIN[0], ORIGIN[1] + y]).lat;
/** 0 over the plain, 1 in the Alps. */
export const alpine = (y: number): number => smoothstep(47.8, 47.38, latitude(y));

export interface Terrain {
  ground(x: number, y: number): number;
  /** Height of the floor of the valley at a place. */
  floor(x: number, y: number): number;
}
export function terrainOf(relief: Relief): Terrain {
  const ground = (x: number, y: number): number =>
    relief.at(ORIGIN[0] + clamp(x, 0, WIDTH - 1), ORIGIN[1] + clamp(y, 0, HEIGHT - 1)) ?? 600;
  const lowest = gridOf((i, j) => {
    let low = Infinity;
    for (let v = 0; v < SAMPLES; v++)
      for (let u = 0; u < SAMPLES; u++)
        low = Math.min(low, ground((i + (u + 0.5) / SAMPLES) * CELL_X, (j + (v + 0.5) / SAMPLES) * CELL_Y));
    return low;
  });
  const floors = gridOf((i, j) => {
    let low = Infinity;
    for (let v = -AROUND; v <= AROUND; v++)
      for (let u = -AROUND; u <= AROUND; u++)
        low = Math.min(low, lowest[clamp(j + v, 0, ROWS - 1) * COLS + clamp(i + u, 0, COLS - 1)]!);
    return low;
  });
  return {
    ground,
    floor(x, y) {
      const a = clamp(x / CELL_X - 0.5, 0, COLS - 1.001);
      const b = clamp(y / CELL_Y - 0.5, 0, ROWS - 1.001);
      const i = Math.floor(a);
      const j = Math.floor(b);
      const k = j * COLS + i;
      const north = mix(floors[k]!, floors[k + 1]!, a - i);
      const south = mix(floors[k + COLS]!, floors[k + COLS + 1]!, a - i);
      return mix(north, south, b - j);
    }
  };
}
const gridOf = (value: (column: number, row: number) => number): Float32Array =>
  Float32Array.from({ length: COLS * ROWS }, (_, k) => value(k % COLS, Math.floor(k / COLS)));
