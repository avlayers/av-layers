/** Hatching where the layer or an overlay on the map has no value, for example outside of the model. */
import { valueOf, whole, type FieldId } from '@av/feed';
import { cellsWhere, gridStep, hatch, isCovering, placesOver, sampleGrid, type Places, type Stage } from '@av/map';
import { Cache, perObject } from '@av/air/cache';
import { isWindShown, S, shownLayer, viewArea } from '@av/state';
import { drawn } from '@av/tokens';
import { layerAt, windReading, xcHour } from './fields.ts';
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
/** A null value is valid (no lift, or ground above the wind). Only undefined is missing. */
const masksAt = perObject((places: Places) =>
  perObject(
    (field: { at(x: number, y: number): unknown }) =>
      sampleGrid((x, y) => Number(field.at(x, y) === undefined), places).v
  )
);
const missing = new Cache<'last', ReturnType<typeof cellsWhere>>(1);
let places: Places | null = null;
export function drawNoData(stage: Stage): void {
  const step = gridStep(stage.view.k, GAP);
  if (places?.step !== step || !isCovering(places, stage.bounds())) places = placesOver(stage.bounds(MARGIN), step);
  const over = places;
  const area = viewArea();
  const fields = [
    ...readValues().map(id => valueOf(layerAt(id, id === 'xc' ? xcHour() : mapHour(), area))),
    /* A neighbouring view's wind has no value beyond its own bounds. */
    ...(isWindShown() ? [valueOf(whole(windReading()))] : [])
  ];
  const masks = fields.flatMap(field => (field ? [masksAt(over)(field)] : []));
  const cells = missing.of(
    'last',
    () => {
      const v = new Float32Array(over.cols * over.rows);
      for (const mask of masks) for (let n = 0; n < v.length; n++) v[n]! += mask[n]!;
      return cellsWhere({ ...over, v }, value => value > 0);
    },
    [over, ...masks]
  );
  const areas = cells.map(([x0, y0, x1, y1]) => [...stage.at(x0, y0), ...stage.at(x1, y1)] as const);
  if (areas.length) hatch(stage.sheet('lines'), areas, drawn.noData);
}
