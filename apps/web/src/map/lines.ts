/** Airspace and convergence lines. */
import { bordersOf, valueOf, type Airspace } from '@av/feed';
import { strokeOn, trace, type Stage } from '@av/map';
import type { Pos } from '@av/pilot';
import { perObject } from '@av/sky/cache';
import { drawn, mapStyle, type MapStyle } from '@av/tokens';
import { viewFeed } from '../core/feed.ts';
import { isDarkMap, S, shownLayer } from '../core/state.ts';
import { viewBox } from '../core/view.ts';
import { linesReading } from './fields.ts';

type Screen = readonly [x: number, y: number];
interface Shape {
  readonly area: Path2D;
  readonly border: Path2D;
}
function pathOf(lines: readonly (readonly Pos[])[]): Path2D {
  const path = new Path2D();
  for (const line of lines) trace(path, line);
  return path;
}
/** The area and the border of an airspace in world units. */
export const shapeOf = perObject((zone: Airspace): Shape => ({
  area: pathOf(zone.rings),
  border: pathOf(bordersOf(zone))
}));
/** The colours of airspace on the land, or on the coloured layer over it. */
export const airspaceInks = (): MapStyle['airspace'] =>
  (isDarkMap() && !shownLayer() ? mapStyle.dark : mapStyle.light).airspace;
/** An airspace with a lower floor stands out, m. */
const LOW_M = 1000;
const lookOf = ({ floor }: Airspace) => (floor.metres < LOW_M ? drawn.zone.low : drawn.zone.high);
export function drawAirspace(stage: Stage): void {
  const zones = S.map.airspace ? (valueOf(viewFeed().airspace(viewBox())) ?? []) : [];
  if (!zones.length) return;
  const inks = airspaceInks();
  const { edge } = drawn.zone;
  stage.world('lines', (c, k) => {
    const stroke = (zone: Airspace, color: string, width: number): void => {
      c.strokeStyle = color;
      c.lineWidth = width / k;
      c.stroke(shapeOf(zone).border);
    };
    for (const zone of zones) {
      const { fill, width } = lookOf(zone);
      c.fillStyle = inks[zone.kind].color;
      c.globalAlpha = fill;
      c.fill(shapeOf(zone).area, 'evenodd');
      if (!shownLayer()) continue;
      c.globalAlpha = 1;
      stroke(zone, edge.color, width + 2 * edge.width);
    }
    for (const zone of zones) {
      const { color, dash } = inks[zone.kind];
      const { line, width } = lookOf(zone);
      c.globalAlpha = line;
      c.setLineDash(dash.map(length => length / k));
      stroke(zone, color, width);
    }
  });
}

/** A smooth line with the points as its control points. */
function traceSmooth(c: CanvasRenderingContext2D, line: readonly Screen[]): void {
  c.beginPath();
  line.forEach(([x, y], i) => {
    const before = line[i - 1];
    if (before) c.quadraticCurveTo(...before, (before[0] + x) / 2, (before[1] + y) / 2);
    else c.moveTo(x, y);
  });
  c.lineTo(...line.at(-1)!);
}
export function drawConvergence(stage: Stage): void {
  const lines = (S.map.meeting && valueOf(linesReading('meeting'))?.lines) || [];
  if (!lines.length) return;
  const c = stage.sheet('lines');
  c.save();
  c.lineCap = 'round';
  c.globalAlpha = drawn.convergence.opacity;
  for (const { points } of lines) {
    if (!points.length) continue;
    traceSmooth(
      c,
      points.map(at => stage.at(...at))
    );
    strokeOn(c, drawn.convergence);
  }
  c.restore();
}
