/** Hatching where the layer or an overlay on the map has no value, for example outside of the model. */
import { valueOf, type Field, type FieldId } from '@av/feed';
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
import { Cache } from '@av/air/cache';
import { drawn } from '@av/tokens';
import { S, shownLayer } from '../core/state.ts';
import { viewArea, type Area } from '../core/view.ts';
import { drawnColours, type Drawn } from './colours.ts';
import { layerAt, xcHour } from './fields.ts';
import { mapHour } from './tools.ts';

/** Between two samples, and the margin of the grid around the view, px. */
const GAP = 26;
const MARGIN = 110;

/** The layer, unless it is the wind, and the overlays whose signs would also be missing in dry and clear weather. */
function readValues(): readonly ('xc' | FieldId)[] {
  const layer = shownLayer();
  return [
    ...(layer && layer !== 'speed' ? [layer] : []),
    ...(S.map.rain ? ['rain' as const] : []),
    ...(S.map.cloud ? ['cover' as const] : [])
  ];
}
interface Lost {
  /** The fields that are on the map, null while they are loading. The same fields have values at the same places. */
  readonly fields: readonly (Field | null)[];
  /** Whether one of them has no value at a place. Null is one: no lift. */
  at(x: number, y: number): boolean;
}
export function lostIn(area: Area): Lost {
  const fields = readValues().map(id => valueOf(layerAt(id, id === 'xc' ? xcHour() : mapHour(), area)));
  return { fields, at: (x, y) => fields.some(field => field !== null && field.at(x, y) === undefined) };
}
/** Where the ground is higher than the altitude of the wind, which must not look calm. These gaps are small, so they are those of its colours. */
export const summitsIn = (colours: Drawn | null): readonly Rect[] =>
  shownLayer() === 'speed' && colours ? cellsWhere(colours.grid, Number.isNaN) : [];

const grids = new Cache<'last', ValueGrid>(1);
let places: Places | null = null;
function gridOf(stage: Stage): ValueGrid {
  const step = gridStep(stage.view.k, GAP);
  if (places?.step !== step || !isCovering(places, stage.bounds())) places = placesOver(stage.bounds(MARGIN), step);
  const over = places;
  const lost = lostIn(viewArea());
  return grids.of('last', () => sampleGrid((x, y) => (lost.at(x, y) ? 1 : null), over), [over, ...lost.fields]);
}
export function drawNoData(stage: Stage): void {
  const cells = [...cellsWhere(gridOf(stage), value => value === 1), ...summitsIn(drawnColours())];
  const areas = cells.map(([x0, y0, x1, y1]) => [...stage.at(x0, y0), ...stage.at(x1, y1)] as const);
  if (areas.length) hatch(stage.sheet('lines'), areas, drawn.noData);
}
