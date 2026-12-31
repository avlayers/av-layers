/** Isobars and convergence lines. */
import { distanceM, gridSpacingM } from '@av/contracts/geometry';
import { CONVERGENCE_LINE_LEVELS, CONVERGENCE_LINE_MAX_SPACING_M, convergenceScale } from '@av/contracts/layers';
import { contourLines, isobarLattice } from '@av/client/contours';
import { distance, latLon, metresPerUnit, xy, type Box, type Pos } from '@av/pilot';
import type { Choice, LineId, Lines } from '../../feed.ts';
import { blank, unserved, type Reading } from '../../reading.ts';
import { valueIn } from '../air.ts';
import { geometryOf, nativeGrid } from '../cells.ts';
import { metresAcross } from '../view.ts';
import { crests, smoothed, type Dot, type Lattice } from '../trace.ts';
import type { Hold } from './retained.ts';
import type { MapSource, MapView } from './source.ts';
import { fieldValue, numbers, type LayerTiles } from './tiles.ts';

/** Number of points in each direction for the pressure from `/samples`; the field gives wide views more (`pressureLattice`). */
const POINTS = 8;
/** Resolution of the lines relative to the points. One line for every second hPa. */
const REFINEMENT = 4;
/** Least resolution of the lines on denser points: two cells each, so a trace costs about what the 8 x 8 points do. */
const DENSE_REFINEMENT = 2;
/** Cells across the trace of the 8 x 8 points: denser points never trace coarser than that. */
const TRACE_CELLS = (POINTS - 1) * REFINEMENT;
const STEP_HPA = 2;
const PRESSURE = 'mslp-hpa';
/** Field cells across the view that the pressure is read at: a few for each point, as in v1, not the finest level that the map draws. */
const PRESSURE_TEXELS = 64;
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
 * Pressure at the points of a regular grid and where they are; NaN if it is not known. From the map-data field at most
 * `ISOBAR_SPACING_M` apart, or `/samples` on the least grid for a run without it.
 */
async function pressures(
  maps: MapSource,
  mapView: MapView,
  signal: AbortSignal,
  hold: Hold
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
  const metresPerPixel = metresAcross(box, PRESSURE_TEXELS);
  const coarse = { ...mapView, view: { ...mapView.view, metresPerPixel: () => metresPerPixel } };
  const tiles = await maps.layer(PRESSURE, coarse, signal, hold);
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
    layers: [PRESSURE],
    signal
  });
  const v = answer.points.map(({ sample: { frames } }) => (frames[0] ? valueIn(frames[0], PRESSURE) : null) ?? NaN);
  return { lattice: { cols: POINTS, rows: POINTS, v }, at };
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

const MEETING = 'bl-convergence';
/** Least distance between the first point of a line and the farthest one, m. */
const SHORTEST_M = 6000;
/** Lines of the strongest updraft in convergences, as world positions. */
function meetings({ mosaic, grid }: LayerTiles): Lines['lines'] {
  const { stride, originX, originY, width: cols, height: rows } = mosaic;
  const geometry = geometryOf(grid);
  /* the thin Convergence line: about a third of the top of the scale of this grid */
  const min = CONVERGENCE_LINE_LEVELS[0] * convergenceScale(gridSpacingM(grid));
  const v = Float64Array.from({ length: cols * rows }, (_, i) => fieldValue(mosaic, i) ?? 0);
  const place = ([i, j]: Dot): Pos[] => {
    const centre = (stride - 1) / 2;
    const point = geometry.gridToGeographic((originX + i) * stride + centre, (originY + j) * stride + centre);
    return point ? [xy(point.lat, point.lon)] : [];
  };
  return crests({ cols, rows, v }, min)
    .map(line => ({ value: null, points: line.flatMap(place) }))
    .filter(({ points }) => points.some(point => distance(points[0]!, point) >= SHORTEST_M));
}

const REQUEST = { kind: 'lines', max: 12 } as const;
function pressureLines(maps: MapSource, mapView: MapView, repeat: () => unknown): Reading<Lines> {
  return maps.read<Lines>({
    ...REQUEST,
    ...mapView,
    what: 'pressure',
    load: async (signal, hold) => {
      const { lattice, at } = await pressures(maps, mapView, signal, hold);
      return { lines: isobars(lattice, at) };
    },
    repeat
  });
}
function meetingLines(maps: MapSource, mapView: MapView, repeat: () => unknown): Reading<Lines> {
  const grid = nativeGrid(mapView.frame.run.build);
  /* a coarse model does not resolve them */
  if (!grid || gridSpacingM(grid) > CONVERGENCE_LINE_MAX_SPACING_M) return unserved('meeting');
  return maps.read<Lines>({
    ...REQUEST,
    ...mapView,
    what: 'meeting',
    load: async (signal, hold) => {
      const tiles = await maps.layer(MEETING, mapView, signal, hold);
      return tiles ? { lines: meetings(tiles) } : blank('failed');
    },
    repeat
  });
}
const LINES = {
  pressure: { layer: PRESSURE, read: pressureLines },
  meeting: { layer: MEETING, read: meetingLines }
} as const;
export function linesAt(maps: MapSource, id: LineId, ms: number, box: Box, choice: Choice): Reading<Lines> {
  const { layer, read } = LINES[id];
  const seen = maps.viewAt(box, ms, choice, layer);
  if (seen.state !== 'ready') return seen;
  return read(maps, seen.value, () => linesAt(maps, id, ms, box, choice));
}
