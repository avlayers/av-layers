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
