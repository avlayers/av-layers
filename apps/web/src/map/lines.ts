/** Airspace fills and borders. */
import { bordersOf, valueOf, type Airspace } from '@av/feed';
import { trace, type Stage } from '@av/map';
import type { Pos } from '@av/pilot';
import { perObject } from '@av/air/cache';
import { shownLayer, viewBox, viewFeed } from '@av/state';
import { drawn, mapStyle, type MapStyle } from '@av/tokens';
import { isDarkMap } from '../paint/look.ts';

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
  const zones = valueOf(viewFeed().airspace(viewBox())) ?? [];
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
