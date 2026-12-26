/** Hatching where the layer or an overlay on the map has no data, for example outside of the model. */
import { valueOf } from '@av/feed';
import { cellsWith, hatch, isCovering, sampleGrid, type Stage, type ValueGrid } from '@av/map';
import { drawn } from '@av/tokens';
import { S } from '../core/state.ts';
import { dataKey, heightKey, layerAt } from './fields.ts';
import { shownLayer, type Colour } from './layers.ts';

/** Between two samples, and the margin of the grid around the view, px. */
const GAP = 26;
const MARGIN = 110;

/** The layer, and the overlays whose signs would also be missing in dry and clear weather. */
function shown(): readonly Colour[] {
  const layer = shownLayer();
  return [
    ...(layer ? [layer] : []),
    ...(S.map.rain ? (['rain'] as const) : []),
    ...(S.map.cloud ? (['cover'] as const) : [])
  ];
}
let last: { readonly key: string; readonly grid: ValueGrid } | null = null;
/** Has a value where one of the fields has none. */
function gridOf(stage: Stage): ValueGrid {
  const { k } = stage.view;
  const ids = shown();
  const key = [ids, S.t, heightKey(), dataKey(), Math.round(Math.log2(GAP / k))].join('|');
  if (last?.key === key && isCovering(last.grid, stage.bounds())) return last.grid;
  const fields = ids.map(id => valueOf(layerAt(id, S.t))).filter(field => field !== null);
  const isLost = (x: number, y: number): boolean => fields.some(field => field.at(x, y) === undefined);
  const grid = sampleGrid((x, y) => (isLost(x, y) ? 1 : null), stage.bounds(MARGIN), k, GAP);
  last = { key, grid };
  return grid;
}
export function drawNoData(stage: Stage, c: CanvasRenderingContext2D): void {
  const areas = cellsWith(gridOf(stage)).map(([x0, y0, x1, y1]) => [...stage.at(x0, y0), ...stage.at(x1, y1)] as const);
  hatch(c, areas, drawn.noData);
}
