/** The real ground of the sample region, 47–48° north and 11–12° east: heights every 146 m (AW3D30, © JAXA), lakes, roads and names (© OpenStreetMap). */
import { gridRelief, xy, type Pos, type Relief } from '@av/pilot';

const COLS = 512;
const ROWS = 758;
/** North-west corner in world units; one cell of the height grid is two units. */
export const ORIGIN = xy(48, 11);
const CELL = 2;
export const REGION = { south: 47, north: 48, west: 11, east: 12 } as const;

/** Heights from the grey picture `ground.png`: high bytes in its upper half, low bytes in its lower half, in steps of 4 m. */
export function heightsFrom(grey: ArrayLike<number>): Float32Array {
  const size = COLS * ROWS;
  const z = new Float32Array(size);
  if (grey.length < size * 2) throw new RangeError('Ground picture is too small');
  for (let i = 0; i < size; i++) z[i] = (grey[i]! * 256 + grey[size + i]!) * 4;
  return z;
}
export const reliefFrom = (z: Float32Array): Relief =>
  gridRelief({ x0: ORIGIN[0], y0: ORIGIN[1], size: CELL, cols: COLS, rows: ROWS, z });

export interface SampleMap {
  /** Closed or open lines as deltas in tenths of a unit from the corner. */
  readonly lakes: readonly (readonly number[])[];
  readonly rivers: readonly (readonly number[])[];
  readonly lifts: readonly (readonly number[])[];
  readonly border: readonly (readonly number[])[];
  readonly roads: Readonly<Record<string, readonly (readonly number[])[]>>;
  readonly places: readonly (readonly [x: number, y: number, name: string, rank: number])[];
  readonly peaks: readonly (readonly [x: number, y: number, name: string, height: number, rank: number])[];
}
/** The points of one of those lines, units from the corner. */
export function pointsOf(line: readonly number[]): readonly Pos[] {
  const points: Pos[] = [];
  let [x, y] = [0, 0];
  for (let i = 0; i < line.length; i += 2) {
    x += line[i]! / 10;
    y += line[i + 1]! / 10;
    points.push([x, y]);
  }
  return points;
}
/** Which way each valley runs (half degrees) and how strongly it breathes (0–9), on a coarse grid. */
export interface SampleValleys {
  readonly w: number;
  readonly h: number;
  readonly a: readonly number[];
  readonly s: string;
}
export interface SampleAssets {
  readonly heights: Float32Array;
  readonly map: SampleMap;
  readonly valleys: SampleValleys;
}

/** The land of the sample as a map draws it (`SheetData` in @av/map). */
export function sampleLand({ heights, map }: SampleAssets) {
  const at = (x: number, y: number) => [ORIGIN[0] + x, ORIGIN[1] + y] as const;
  return {
    corner: ORIGIN,
    cell: CELL,
    cols: COLS,
    rows: ROWS,
    heights,
    lakes: map.lakes,
    rivers: map.rivers,
    border: map.border,
    lifts: map.lifts,
    roads: {
      main: map.roads['m'] ?? [],
      middle: [...(map.roads['t'] ?? []), ...(map.roads['p'] ?? [])],
      small: map.roads['s'] ?? []
    },
    names: [
      ...map.places.map(([x, y, text, rank]) => ({ text, at: at(x, y), rank: Math.min(3, rank) as 0 | 1 | 2 | 3 })),
      ...map.peaks.map(([x, y, text, height, small]) => ({
        text,
        at: at(x, y),
        rank: small ? (5 as const) : (4 as const),
        height
      }))
    ],
    credits: [
      { name: 'OpenStreetMap', url: 'https://www.openstreetmap.org/copyright' },
      { name: 'JAXA AW3D30', url: 'https://www.eorc.jaxa.jp/ALOS/en/dataset/aw3d30/aw3d30_e.htm' }
    ]
  };
}
