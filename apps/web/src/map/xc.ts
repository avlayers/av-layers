/** Lazy XC map overlays: haloed red double-diagonal hazard cross-hatching and open-distance optimal course arrows. */
import type { Field } from '@av/feed';
import {
  cellsWhere,
  hatch,
  isCovering,
  placesOver,
  sampleGrid,
  spread,
  type Places,
  type Stage,
  type ValueGrid
} from '@av/map';
import { drawn, type MapStyle } from '@av/tokens';
import { S } from '../core/state.ts';
import { sampleStep } from './fields.ts';

const RAD = Math.PI / 180;
const grids = new WeakMap<Field, readonly [Places, ValueGrid]>();
let places: Places | null = null;

function hazardGrid(stage: Stage, field: Field): ValueGrid {
  const step = sampleStep(stage);
  if (places?.step !== step || !isCovering(places, stage.bounds())) places = placesOver(stage.bounds(110), step);
  const over = places;
  const cached = grids.get(field);
  if (cached?.[0] === over) return cached[1];
  const check = field.hazardAt!;
  const grid = sampleGrid((x, y) => (check(x, y) ? 1 : null), over);
  grids.set(field, [over, grid]);
  return grid;
}

function drawXcArrows(stage: Stage, field: Field | null): void {
  const bearingAt = field?.bearingAt;
  if (S.xc.shape !== 'open' || !bearingAt) return;
  const path = new Path2D();
  let any = false;
  spread(stage.bounds(18), 1 / stage.view.k, 74, (x, y) => {
    const deg = (field!.at(x, y) ?? 0) >= 25_000 ? bearingAt(x, y) : null;
    if (deg == null) return;
    const [px, py] = stage.at(x, y);
    const r = deg * RAD;
    const dx = Math.sin(r);
    const dy = -Math.cos(r);
    const tx = px + dx * 8;
    const ty = py + dy * 8;
    const wx = px + dx * 2.8;
    const wy = py + dy * 2.8;
    path.moveTo(px - dx * 6, py - dy * 6);
    path.lineTo(tx, ty);
    path.moveTo(wx - dy * 4.2, wy + dx * 4.2);
    path.lineTo(tx, ty);
    path.lineTo(wx + dy * 4.2, wy - dx * 4.2);
    any = true;
  });
  if (!any) return;
  const { color, width, halo, haloWidth } = drawn.xcCourse;
  const c = stage.sheet('lines');
  c.save();
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.strokeStyle = halo;
  c.lineWidth = haloWidth;
  c.stroke(path);
  c.strokeStyle = color;
  c.lineWidth = width;
  c.stroke(path);
  c.restore();
}

function drawXcHazard(stage: Stage, field: Field | null, style: MapStyle): void {
  if (!S.xc.hatches || !field?.hazardAt) return;
  const areas = cellsWhere(hazardGrid(stage, field), Boolean).map(
    ([x0, y0, x1, y1]) => [...stage.at(x0, y0), ...stage.at(x1, y1)] as const
  );
  if (areas.length) hatch(stage.sheet('lines'), areas, style.xcHazard);
}

export const XC_OVERLAYS = { drawXcHazard, drawXcArrows };
