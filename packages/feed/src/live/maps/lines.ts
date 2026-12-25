/** Isobars and convergence lines. */
import type { FieldMosaic } from '@av/client';
import { gridSpacingM, type Grid } from '@av/contracts/geometry';
import { CONVERGENCE_LINE_MAX_SPACING_M, CONVERGENCE_SWATCH_TOP, convergenceTopMps } from '@av/contracts/layers';
import { distance, latLon, xy, type Box, type Pos } from '@av/pilot';
import type { Choice, LineId, Lines } from '../../feed.ts';
import { blank, unserved, type Reading } from '../../reading.ts';
import { geometryOf, nativeGrid } from '../cells.ts';
import { crests, isolines, smoothed, type Dot, type Lattice } from '../trace.ts';
import type { MapSource, MapView } from './source.ts';
import { fieldValue } from './tiles.ts';

/** Number of points in each direction for the pressure. The field is smooth, so more are not needed. */
const POINTS = 8;
/** Resolution of the lines relative to the points. One line for every second hPa. */
const REFINEMENT = 4;
const STEP_HPA = 2;
const PRESSURE = 'mslp-hpa';
const round4 = (v: number): number => Math.round(v * 1e4) / 1e4;

/** Pressure at the points of a regular grid; NaN if it is not known. */
async function pressures(
  maps: MapSource,
  { frame }: MapView,
  at: (dot: Dot) => Pos,
  signal: AbortSignal
): Promise<Lattice> {
  const points = Array.from({ length: POINTS * POINTS }, (_, n) => {
    const { lat, lon } = latLon(at([n % POINTS, Math.floor(n / POINTS)]));
    return { lat: round4(lat), lon: round4(((lon + 540) % 360) - 180) };
  });
  const answer = await maps.api.samples(frame.run.build, {
    points,
    frames: [frame.moment.now.id],
    layers: [PRESSURE],
    signal
  });
  const v = answer.points.map(({ sample }) => {
    const cell = sample.frames[0]?.layers[PRESSURE];
    return cell?.status === 'valid' ? (cell.value ?? NaN) : NaN;
  });
  return { cols: POINTS, rows: POINTS, v };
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
/** Shortest line, from end to end, m. */
const SHORTEST_M = 6000;
/** Lines of the strongest updraft in convergences, as world positions. */
function meetings(mosaic: FieldMosaic, grid: Grid): Lines['lines'] {
  const { stride, originX, originY, width: cols, height: rows } = mosaic;
  const geometry = geometryOf(grid);
  /* half of the greatest value on the scale of this layer */
  const min = (0.49 * convergenceTopMps(gridSpacingM(grid))) / CONVERGENCE_SWATCH_TOP;
  const v = Float64Array.from({ length: cols * rows }, (_, i) => fieldValue(mosaic, i) ?? 0);
  const place = ([i, j]: Dot): Pos[] => {
    const centre = (stride - 1) / 2;
    const point = geometry.gridToGeographic((originX + i) * stride + centre, (originY + j) * stride + centre);
    return point ? [xy(point.lat, point.lon)] : [];
  };
  return crests({ cols, rows, v }, min)
    .map(line => ({ value: null, points: line.flatMap(place) }))
    .filter(({ points }) => points.length > 1 && distance(points[0]!, points.at(-1)!) >= SHORTEST_M);
}

const REQUEST = { kind: 'lines', max: 12 } as const;
function pressureLines(maps: MapSource, mapView: MapView, repeat: () => unknown): Reading<Lines> {
  const { frame, view } = mapView;
  if (!frame.run.build.manifest.layers.includes(PRESSURE)) return unserved('layer');
  const [x0, y0, x1, y1] = view.box;
  const at = ([i, j]: Dot): Pos => [x0 + ((x1 - x0) * i) / (POINTS - 1), y0 + ((y1 - y0) * j) / (POINTS - 1)];
  return maps.read<Lines>({
    ...REQUEST,
    key: `${frame.name}|pressure`,
    view,
    load: async signal => ({ lines: isobars(await pressures(maps, mapView, at, signal), at) }),
    repeat
  });
}
function meetingLines(maps: MapSource, mapView: MapView, repeat: () => unknown): Reading<Lines> {
  const { frame, view } = mapView;
  const { build } = frame.run;
  const grid = nativeGrid(build);
  /* a coarse model does not resolve them */
  const isFine = grid !== undefined && gridSpacingM(grid) <= CONVERGENCE_LINE_MAX_SPACING_M;
  if (!isFine || !build.manifest.layers.includes(MEETING)) return unserved('meeting');
  return maps.read<Lines>({
    ...REQUEST,
    key: `${frame.name}|meeting`,
    view,
    load: async (signal, hold) => {
      const mosaic = await maps.layer(MEETING, mapView, signal, hold);
      return mosaic ? { lines: meetings(mosaic, grid) } : blank('failed');
    },
    repeat
  });
}
const LINES: Readonly<Record<LineId, typeof pressureLines>> = { pressure: pressureLines, meeting: meetingLines };
export function linesAt(maps: MapSource, id: LineId, ms: number, box: Box, choice: Choice): Reading<Lines> {
  const seen = maps.viewAt(box, ms, choice);
  if (seen.state !== 'ready') return seen;
  return LINES[id](maps, seen.value, () => linesAt(maps, id, ms, box, choice));
}
