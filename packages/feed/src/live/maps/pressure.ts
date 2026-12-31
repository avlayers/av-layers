/** Isobars: sea-level pressure over the view and the lines through it. Loaded with the isobar layer, not the first forecast. */
import { clamp } from '@av/air/math';
import { distanceM } from '@av/contracts/geometry';
import type { LayerId } from '@av/contracts/layers';
import { contourLines, isobarLattice } from '@av/client/contours';
import { latLon, metresPerUnit, xy, type Box, type Pos } from '@av/pilot';
import type { Lines } from '../../feed.ts';
import { valueIn } from '../air.ts';
import type { Dot, Lattice } from '../trace.ts';
import type { MapSource, MapView } from './source.ts';
import { numbers, type LayerTiles } from './tiles.ts';

/** Number of points in each direction for the pressure from `/samples`; the field gives wide views more (`pressureLattice`). */
const POINTS = 8;
/** Resolution of the lines relative to the points. One line for every second hPa. */
const REFINEMENT = 4;
/** Least resolution of the lines on denser points: two cells each, so a trace costs about what the 8 x 8 points do. */
const DENSE_REFINEMENT = 2;
/** Cells across the trace of the 8 x 8 points: denser points never trace coarser than that. */
const TRACE_CELLS = (POINTS - 1) * REFINEMENT;
const STEP_HPA = 2;
const round4 = (v: number): number => Math.round(v * 1e4) / 1e4;

/** Columns and rows of pressure points over `box`: its width along the row nearest the equator, its height in latitude. */
export function pressureLattice([x0, y0, x1, y1]: Box): { cols: number; rows: number } {
  const equator = xy(0, 0)[1];
  const perUnit = metresPerUnit(Math.min(Math.max(equator, Math.min(y0, y1)), Math.max(y0, y1)));
  const heightM = distanceM(latLon([x0, y0]), latLon([x0, y1]));
  return isobarLattice(Math.abs(x1 - x0) * perUnit, heightM, { cols: POINTS, rows: POINTS });
}

/** A regular grid of points over `box`, `cols` by `rows`. */
const placesIn =
  ([x0, y0, x1, y1]: Box, cols: number, rows: number) =>
  ([i, j]: Dot): Pos => [x0 + ((x1 - x0) * i) / (cols - 1), y0 + ((y1 - y0) * j) / (rows - 1)];

/**
 * Pressure at the points of a regular grid and where they are; NaN if it is not known. From the map-data field (`tiles`) at
 * most `ISOBAR_SPACING_M` apart, or `/samples` on the least grid for a run without it.
 */
async function pressures(
  maps: MapSource,
  mapView: MapView,
  pressure: LayerId,
  tiles: LayerTiles | null,
  signal: AbortSignal
): Promise<{ lattice: Lattice; at: (dot: Dot) => Pos }> {
  const { box } = mapView.view;
  const pointsOf = (cols: number, rows: number) => {
    const at = placesIn(box, cols, rows);
    const points = Array.from({ length: cols * rows }, (_, n) => {
      const { lat, lon } = latLon(at([n % cols, Math.floor(n / cols)]));
      return { lat: round4(lat), lon: round4(((lon + 540) % 360) - 180) };
    });
    return { at, points };
  };
  if (tiles) {
    const { cols, rows } = pressureLattice(box);
    const { at, points } = pointsOf(cols, rows);
    const read = numbers(tiles);
    return { lattice: { cols, rows, v: points.map(({ lat, lon }) => read(lat, lon) ?? NaN) }, at };
  }
  const { at, points } = pointsOf(POINTS, POINTS);
  const { frame } = mapView;
  const answer = await maps.api.samples(frame.run.build, {
    points,
    frames: [frame.moment.now.id],
    layers: [pressure],
    signal
  });
  const v = answer.points.map(({ sample: { frames } }) => (frames[0] ? valueIn(frames[0], pressure) : null) ?? NaN);
  return { lattice: { cols: POINTS, rows: POINTS, v }, at };
}
/** A curve from `b` to `c` with the slopes of its neighbours, limited to the range between the two. At the edge of the values it ends level. */
function rounded(before: number, b: number, c: number, after: number, share: number): number {
  if (!share) return b;
  const a = Number.isNaN(before) ? b : before;
  const d = Number.isNaN(after) ? c : after;
  const curve =
    0.5 *
    (2 * b + (c - a) * share + (2 * a - 5 * b + 4 * c - d) * share * share + (3 * b - a - 3 * c + d) * share ** 3);
  return Math.min(Math.max(b, c), Math.max(Math.min(b, c), curve));
}
/** The surface with a resolution `finer` times higher. All original values are kept. */
function smoothed({ cols, rows, v }: Lattice, finer: number): Lattice {
  const wide = (cols - 1) * finer + 1;
  const high = (rows - 1) * finer + 1;
  const read = (i: number, j: number) => v[clamp(j, 0, rows - 1) * cols + clamp(i, 0, cols - 1)]!;
  const out = new Float64Array(wide * high);
  for (let y = 0; y < high; y++)
    for (let x = 0; x < wide; x++) {
      const i = Math.min(cols - 2, Math.floor(x / finer));
      const j = Math.min(rows - 2, Math.floor(y / finer));
      const across = (row: number) =>
        rounded(read(i - 1, row), read(i, row), read(i + 1, row), read(i + 2, row), x / finer - i);
      out[y * wide + x] = rounded(across(j - 1), across(j), across(j + 1), across(j + 2), y / finer - j);
    }
  return { cols: wide, rows: high, v: out };
}

function isobars(lattice: Lattice, at: (dot: Dot) => Pos): Lines['lines'] {
  const known = Array.from(lattice.v).filter(Number.isFinite);
  const finer = Math.max(DENSE_REFINEMENT, Math.ceil(TRACE_CELLS / (Math.max(lattice.cols, lattice.rows) - 1)));
  const fine = smoothed(lattice, finer);
  const valid = Uint8Array.from(fine.v, v => Number(Number.isFinite(v)));
  const place = (i: number, j: number) => at([i / finer, j / finer]) as [number, number];
  const lines: Lines['lines'][number][] = [];
  const highest = Math.max(...known);
  for (let value = Math.ceil(Math.min(...known) / STEP_HPA) * STEP_HPA; value <= highest; value += STEP_HPA)
    for (const points of contourLines(fine.v, fine.cols, fine.rows, value, place, { valid, minVertices: 4 }))
      lines.push({ value, points });
  return lines;
}

/** Isobars over the view, from the layer `pressure`: its field `tiles`, or `/samples` without them. */
export async function isobarLines(
  maps: MapSource,
  mapView: MapView,
  pressure: LayerId,
  tiles: LayerTiles | null,
  signal: AbortSignal
): Promise<Lines> {
  const { lattice, at } = await pressures(maps, mapView, pressure, tiles, signal);
  return { lines: isobars(lattice, at) };
}
