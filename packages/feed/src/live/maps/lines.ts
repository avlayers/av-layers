/** Isobars and convergence lines. */
import { gridSpacingM } from '@av/contracts/geometry';
import { CONVERGENCE_LINE_LEVELS, CONVERGENCE_LINE_MAX_SPACING_M, convergenceScale } from '@av/contracts/layers';
import { distance, xy, type Box, type Pos } from '@av/pilot';
import type { Choice, LineId, Lines } from '../../feed.ts';
import { blank, unserved, type Reading } from '../../reading.ts';
import { geometryOf, nativeGrid } from '../cells.ts';
import { crests, type Dot } from '../trace.ts';
import { metresAcross } from '../view.ts';
import type { MapSource, MapView } from './source.ts';
import { fieldValue, type LayerTiles } from './tiles.ts';

const MEETING = 'bl-convergence';
/** Least distance between the first point of a line and the farthest one, m. */
const SHORTEST_M = 6000;
/** The levels of the thin and the bold Convergence line, in shares of the top of the scale of the grid. */
const [THIN, BOLD] = CONVERGENCE_LINE_LEVELS;
/** Least length of a line over the bold level for the whole line to be strong: a lone strong cell does not make a line bold, m. */
const STRONG_M = 5000;
/**
 * Lines of the strongest updraft in convergences, as world positions, each 1 if it is strong, else 0. A line is strong as a whole, not in
 * pieces, which made it look beaded where the updraft hovers about the bold level, so a long line with one strong stretch is bold end to end. Strong is read at the four cells around each crest, so a
 * line can be bold where the contour of the bold level (v1, MCP) is short. @internal
 */
export function meetings({ mosaic, grid }: LayerTiles): Lines['lines'] {
  const { stride, originX, originY, width: cols, height: rows } = mosaic;
  const geometry = geometryOf(grid);
  const scale = convergenceScale(gridSpacingM(grid));
  const v = Float64Array.from({ length: cols * rows }, (_, i) => fieldValue(mosaic, i) ?? 0);
  const place = ([i, j]: Dot): Pos[] => {
    const centre = (stride - 1) / 2;
    const point = geometry.gridToGeographic((originX + i) * stride + centre, (originY + j) * stride + centre);
    return point ? [xy(point.lat, point.lon)] : [];
  };
  /* a crest lies between cells: the strongest of the four around it */
  const strong = ([i, j]: Dot) =>
    [Math.floor(i), Math.ceil(i)].some(x =>
      [Math.floor(j), Math.ceil(j)].some(y => (v[y * cols + x] ?? 0) >= BOLD * scale)
    );
  /** The longest stretch of `line` with every dot strong, m. */
  const strongest = (line: readonly { dot: Dot; point: Pos }[]) => {
    let run = 0;
    let most = 0;
    line.forEach(({ dot, point }, i) => {
      const before = line[i - 1];
      run = before && strong(dot) && strong(before.dot) ? run + distance(before.point, point) : 0;
      most = Math.max(most, run);
    });
    return most;
  };
  return crests({ cols, rows, v }, THIN * scale)
    .map(line => line.flatMap(dot => place(dot).map(point => ({ dot, point }))))
    .filter(line => line.some(({ point }) => distance(line[0]!.point, point) >= SHORTEST_M))
    .map(line => ({ value: strongest(line) >= STRONG_M ? 1 : 0, points: line.map(({ point }) => point) }));
}

const PRESSURE = 'mslp-hpa';
/** Field cells across the view that the pressure is read at: a few for each point, as in v1, not the finest level that the map draws. */
const PRESSURE_TEXELS = 64;
const REQUEST = { kind: 'lines', max: 12 } as const;
function pressureLines(maps: MapSource, mapView: MapView, repeat: () => unknown): Reading<Lines> {
  return maps.read<Lines>({
    ...REQUEST,
    ...mapView,
    what: 'pressure',
    /* the isobar code loads with the layer, not the first forecast; the field read starts alongside it, so it does not wait for the chunk */
    load: async (signal, hold) => {
      const metresPerPixel = metresAcross(mapView.view.box, PRESSURE_TEXELS);
      const coarse = { ...mapView, view: { ...mapView.view, metresPerPixel: () => metresPerPixel } };
      const [{ isobarLines }, tiles] = await Promise.all([
        import('./pressure.ts'),
        maps.layer(PRESSURE, coarse, signal, hold)
      ]);
      return isobarLines(maps, mapView, PRESSURE, tiles, signal);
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
