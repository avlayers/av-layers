/** Isobars and convergence lines. */
import { gridSpacingM } from '@av/contracts/geometry';
import { CONVERGENCE_LINE_MAX_SPACING_M, CONVERGENCE_SWATCH_TOP, convergenceTopMps } from '@av/contracts/layers';
import { samplesInPages } from '@av/client';
import { isobarLattice } from '@av/client/contours';
import { distance, latLon, metresPerUnit, xy, type Box, type Pos } from '@av/pilot';
import type { Choice, LineId, Lines } from '../../feed.ts';
import { blank, unserved, type Reading } from '../../reading.ts';
import { valueIn } from '../air.ts';
import { geometryOf, nativeGrid } from '../cells.ts';
import { crests, isolines, smoothed, type Dot, type Lattice } from '../trace.ts';
import type { MapSource, MapView } from './source.ts';
import { fieldValue, type LayerTiles } from './tiles.ts';

/** Least number of points in each direction for the pressure; wide views take more, at most `ISOBAR_SPACING_M` apart. */
const POINTS = 8;
/** Resolution of the lines relative to the points. One line for every second hPa. */
const REFINEMENT = 4;
const STEP_HPA = 2;
const PRESSURE = 'mslp-hpa';
const round4 = (v: number): number => Math.round(v * 1e4) / 1e4;

/** Columns and rows of pressure points over `box`, measured where the map scale is largest: the row nearest the equator. */
export function pressureLattice([x0, y0, x1, y1]: Box): { cols: number; rows: number } {
  const equator = xy(0, 0)[1];
  const widest = Math.min(Math.max(equator, Math.min(y0, y1)), Math.max(y0, y1));
  const perUnit = metresPerUnit(widest);
  return isobarLattice(Math.abs(x1 - x0) * perUnit, Math.abs(y1 - y0) * perUnit, { cols: POINTS, rows: POINTS });
}

/** Pressure at the points of a regular `cols` x `rows` grid; NaN if it is not known. */
async function pressures(
  maps: MapSource,
  { frame }: MapView,
  { cols, rows }: { cols: number; rows: number },
  at: (dot: Dot) => Pos,
  signal: AbortSignal
): Promise<Lattice> {
  const points = Array.from({ length: cols * rows }, (_, n) => {
    const { lat, lon } = latLon(at([n % cols, Math.floor(n / cols)]));
    return { lat: round4(lat), lon: round4(((lon + 540) % 360) - 180) };
  });
  const answer = await samplesInPages(maps.api, frame.run.build, {
    points,
    frames: [frame.moment.now.id],
    layers: [PRESSURE],
    signal
  });
  const v = new Float64Array(points.length).fill(NaN);
  for (const {
    index,
    sample: { frames }
  } of answer)
    v[index] = (frames[0] ? valueIn(frames[0], PRESSURE) : null) ?? NaN;
  return { cols, rows, v };
}
function isobars(lattice: Lattice, at: (dot: Dot) => Pos): Lines['lines'] {
  const known = Array.from(lattice.v).filter(Number.isFinite);
  const fine = smoothed(lattice, REFINEMENT);
  const lines: Lines['lines'][number][] = [];
  const highest = Math.max(...known);
  for (let value = Math.ceil(Math.min(...known) / STEP_HPA) * STEP_HPA; value <= highest; value += STEP_HPA)
    for (const line of isolines(fine, value))
      if (line.length > 3) lines.push({ value, points: line.map(([i, j]) => at([i / REFINEMENT, j / REFINEMENT])) });
  return lines;
}

const MEETING = 'bl-convergence';
/** Least distance between the first point of a line and the farthest one, m. */
const SHORTEST_M = 6000;
/** Lines of the strongest updraft in convergences, as world positions. */
function meetings({ mosaic, grid }: LayerTiles): Lines['lines'] {
  const { stride, originX, originY, width: cols, height: rows } = mosaic;
  const geometry = geometryOf(grid);
  /* a third of the greatest value on the scale of this layer */
  const min = (0.49 * convergenceTopMps(gridSpacingM(grid))) / CONVERGENCE_SWATCH_TOP;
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
  const [x0, y0, x1, y1] = mapView.view.box;
  const lattice = pressureLattice(mapView.view.box);
  const at = ([i, j]: Dot): Pos => [
    x0 + ((x1 - x0) * i) / (lattice.cols - 1),
    y0 + ((y1 - y0) * j) / (lattice.rows - 1)
  ];
  return maps.read<Lines>({
    ...REQUEST,
    ...mapView,
    what: 'pressure',
    load: async signal => ({ lines: isobars(await pressures(maps, mapView, lattice, at, signal), at) }),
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
