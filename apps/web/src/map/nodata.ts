/** Hatching where the layer or an overlay on the map has no data, for example outside of the model. */
import { valueOf } from '@av/feed';
import { cellsWith, gridStep, hatch, isCovering, sampleGrid, type Stage, type ValueGrid } from '@av/map';
import { drawn } from '@av/tokens';
import { S } from '../core/state.ts';
import { viewArea, type Area } from '../core/view.ts';
import { dataKey, heightKey, layerAt, type Values } from './fields.ts';
import { shownLayer } from './layers.ts';
import { mapHour } from './tools.ts';

/** Between two samples, and the margin of the grid around the view, px. */
const GAP = 26;
const MARGIN = 110;

/** The layer, and the overlays whose signs would also be missing in dry and clear weather. */
export function readValues(): readonly Values[] {
  const layer = shownLayer();
  return [
    ...(layer ? [layer] : []),
    ...(S.map.rain ? ['rain' as const] : []),
    ...(S.map.cloud ? ['cover' as const] : [])
  ];
}
/** Changes with the places without a value. */
export const lostKey = (ids: readonly Values[]): string => [ids, mapHour(), heightKey(), dataKey()].join('|');
/** Whether one of the fields has no value at a place. */
export function lostIn(ids: readonly Values[], area: Area): (x: number, y: number) => boolean {
  const fields = ids.map(id => valueOf(layerAt(id, mapHour(), area))).filter(field => field !== null);
  return (x, y) => fields.some(field => field.at(x, y) === undefined);
}
let last: { readonly key: string; readonly grid: ValueGrid } | null = null;
function gridOf(stage: Stage): ValueGrid {
  const step = gridStep(stage.view.k, GAP);
  const ids = readValues();
  const key = [lostKey(ids), step].join('|');
  if (last?.key === key && isCovering(last.grid, stage.bounds())) return last.grid;
  const isLost = lostIn(ids, viewArea());
  const grid = sampleGrid((x, y) => (isLost(x, y) ? 1 : null), stage.bounds(MARGIN), step);
  last = { key, grid };
  return grid;
}
export function drawNoData(stage: Stage): void {
  const areas = cellsWith(gridOf(stage)).map(([x0, y0, x1, y1]) => [...stage.at(x0, y0), ...stage.at(x1, y1)] as const);
  if (areas.length) hatch(stage.sheet('lines'), areas, drawn.noData);
}
