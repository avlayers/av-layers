/** Hatching where the layer or an overlay on the map has no value, for example outside of the model. */
import { valueOf, type Field } from '@av/feed';
import {
  cellsWhere,
  gridStep,
  hatch,
  isCovering,
  placesOver,
  sampleGrid,
  type Places,
  type Rect,
  type Stage,
  type ValueGrid
} from '@av/map';
import { Cache } from '@av/sky/cache';
import { drawn } from '@av/tokens';
import { S, shownLayer } from '../core/state.ts';
import { viewArea, type Area } from '../core/view.ts';
import { drawnColours } from './colours.ts';
import { layerAt, type Values } from './fields.ts';
import { mapHour } from './tools.ts';

/** Between two samples, and the margin of the grid around the view, px. */
const GAP = 26;
const MARGIN = 110;

/** The layer, and the overlays whose signs would also be missing in dry and clear weather. */
function readValues(): readonly Values[] {
  const layer = shownLayer();
  return [
    ...(layer ? [layer] : []),
    ...(S.map.rain ? ['rain' as const] : []),
    ...(S.map.cloud ? ['cover' as const] : [])
  ];
}
/** Null is the answer of most fields without lift. Without a wind speed the altitude is below the ground, which must not look calm. */
const isLost = (id: Values, value: number | null | undefined): boolean =>
  id === 'speed' ? value == null : value === undefined;
interface Lost {
  /** The fields that are on the map, null while they are loading. The same fields have values at the same places. */
  readonly fields: readonly (Field | null)[];
  /** Whether one of them has no value at a place. */
  at(x: number, y: number): boolean;
}
export function lostIn(area: Area, read = readValues()): Lost {
  const shown = read.map(id => ({ id, field: valueOf(layerAt(id, mapHour(), area)) }));
  return {
    fields: shown.map(({ field }) => field),
    at: (x, y) => shown.some(({ id, field }) => field !== null && isLost(id, field.at(x, y)))
  };
}
const grids = new Cache<'last', ValueGrid>(1);
let places: Places | null = null;
function gridOf(stage: Stage): ValueGrid {
  const step = gridStep(stage.view.k, GAP);
  if (places?.step !== step || !isCovering(places, stage.bounds())) places = placesOver(stage.bounds(MARGIN), step);
  const over = places;
  const lost = lostIn(
    viewArea(),
    readValues().filter(id => id !== 'speed')
  );
  return grids.of('last', () => sampleGrid((x, y) => (lost.at(x, y) ? 1 : null), over), [over, ...lost.fields]);
}
/** Mountains above the altitude of the wind are small gaps: exactly the places without its colour. */
function summits(): readonly Rect[] {
  const wind = shownLayer() === 'speed' ? drawnColours() : null;
  return wind ? cellsWhere(wind.grid, Number.isNaN) : [];
}
export function drawNoData(stage: Stage): void {
  const cells = [...cellsWhere(gridOf(stage), value => value === 1), ...summits()];
  const areas = cells.map(([x0, y0, x1, y1]) => [...stage.at(x0, y0), ...stage.at(x1, y1)] as const);
  if (areas.length) hatch(stage.sheet('lines'), areas, drawn.noData);
}
