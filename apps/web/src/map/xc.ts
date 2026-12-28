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
import { Cache } from '@av/sky/cache';
import { drawn } from '@av/tokens';
import { S } from '../core/state.ts';
import { sampleStep } from './fields.ts';

/** Margin around the view for hazard sampling, px. */
const MARGIN = 110;
/** Grid spacing for open-distance course arrows, px. */
const ARROW_GAP = 74;
/** Minimum reachable open distance (m) before showing an optimal course arrow. */
const ARROW_MIN_M = 25_000;

const grids = new Cache<'hazard', ValueGrid>(1);
let places: Places | null = null;

function hazardGrid(stage: Stage, field: Field): ValueGrid {
  const step = sampleStep(stage);
  if (places?.step !== step || !isCovering(places, stage.bounds())) places = placesOver(stage.bounds(MARGIN), step);
  const over = places;
  const check = field.hazardAt!;
  return grids.of('hazard', () => sampleGrid((x, y) => (check(x, y) ? 1 : null), over), [over, field]);
}

function drawArrows(stage: Stage, c: CanvasRenderingContext2D, field: Field): void {
  const bearingAt = field.bearingAt;
  if (S.xc.shape !== 'open' || !bearingAt) return;
  const { color, width, halo, haloWidth } = drawn.xcCourse;
  const path = new Path2D();
  let count = 0;
  spread(stage.bounds(18), 1 / stage.view.k, ARROW_GAP, (x, y) => {
    const dist = field.at(x, y);
    if (dist == null || dist < ARROW_MIN_M) return;
    const deg = bearingAt(x, y);
    if (deg == null || !Number.isFinite(deg)) return;
    const [px, py] = stage.at(x, y);
    const rad = (deg * Math.PI) / 180;
    const dx = Math.sin(rad);
    const dy = -Math.cos(rad);
    /* Tail to tip shaft (14 px) + chevron wings (6 px) */
    const tailX = px - dx * 6;
    const tailY = py - dy * 6;
    const tipX = px + dx * 8;
    const tipY = py + dy * 8;
    const perpX = -dy;
    const perpY = dx;
    const wingBackX = tipX - dx * 5.2;
    const wingBackY = tipY - dy * 5.2;
    path.moveTo(tailX, tailY);
    path.lineTo(tipX, tipY);
    path.moveTo(wingBackX + perpX * 4.2, wingBackY + perpY * 4.2);
    path.lineTo(tipX, tipY);
    path.lineTo(wingBackX - perpX * 4.2, wingBackY - perpY * 4.2);
    count++;
  });
  if (!count) return;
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

function drawXcHazard(stage: Stage, field: Field | null): void {
  if (!field?.hazardAt) return;
  const cells = cellsWhere(hazardGrid(stage, field), v => v === 1);
  const areas = cells.map(([x0, y0, x1, y1]) => [...stage.at(x0, y0), ...stage.at(x1, y1)] as const);
  if (areas.length) hatch(stage.sheet('lines'), areas, drawn.xcHazard);
}

function drawXcArrows(stage: Stage, field: Field | null): void {
  if (!field) return;
  drawArrows(stage, stage.sheet('lines'), field);
}

export const XC_OVERLAYS = { drawXcHazard, drawXcArrows };
