/** Airspace, isobars and lines where winds meet, on the sheet under the wind. */
import { bordersOf, valueOf } from '@av/feed';
import { edges, type Room, type Stage } from '@av/map';
import { type Pos } from '@av/pilot';
import { shapes } from '@av/sky';
import type { Airspace } from '@av/feed';
import { feed, chosen, viewBox } from '../core/world.ts';
import { S } from '../core/state.ts';

const LOW = 1000;
const MEETING = '#b5397f';
interface Shape {
  readonly area: Path2D;
  readonly border: Path2D;
}
const shapesOf = new WeakMap<Airspace, Shape>();
const trail = (lines: readonly (readonly Pos[])[]): Path2D => {
  const path = new Path2D();
  for (const line of lines)
    line.forEach(([x, y], i) => {
      if (i) path.lineTo(x, y);
      else path.moveTo(x, y);
    });
  return path;
};
/** An airspace as something to fill and something to trace, in world units. */
export const shapeOf = (zone: Airspace): Shape => {
  let shape = shapesOf.get(zone);
  if (!shape) shapesOf.set(zone, (shape = { area: trail(zone.rings), border: trail(bordersOf(zone)) }));
  return shape;
};
const zonesInView = (): readonly Airspace[] =>
  S.map.airspace || S.pane === 'zone' || S.pane === 'route' ? (valueOf(feed().airspace(viewBox())) ?? []) : [];
export function drawAirspace(stage: Stage): void {
  if (!S.map.airspace) return;
  const zones = zonesInView();
  stage.world('lines', (c, k) => {
    for (const zone of zones) {
      const { ink, dash } = shapes.ZONES[zone.kind];
      const low = zone.low < LOW;
      const { area, border } = shapeOf(zone);
      c.fillStyle = c.strokeStyle = ink;
      c.globalAlpha = low ? 0.15 : 0.05;
      c.fill(area, 'evenodd');
      /* what starts near the ground stands out, a high floor stays in the background */
      c.globalAlpha = low ? 1 : 0.55;
      c.setLineDash(dash ? dash.split(' ').map(v => Number(v) / k) : []);
      c.lineWidth = (low ? 2.2 : 1.6) / k;
      c.stroke(border);
    }
    c.setLineDash([]);
    c.globalAlpha = 1;
  });
}

const trace = (c: CanvasRenderingContext2D, points: readonly (readonly [number, number])[]): void => {
  c.beginPath();
  points.forEach(([x, y], i) => {
    if (i) c.lineTo(x, y);
    else c.moveTo(x, y);
  });
};
export function drawPressure(stage: Stage, c: CanvasRenderingContext2D, dark: boolean, room: Room): void {
  const lines = S.map.pressure ? valueOf(feed().lines('pressure', S.t, viewBox(), chosen())) : null;
  if (!lines) return;
  const [w, floor] = edges(stage.size);
  const ink = dark ? '#dce6f0' : '#33475c';
  c.font = '700 12.5px Inter, system-ui, sans-serif';
  c.textAlign = 'center';
  c.lineJoin = 'round';
  for (const { value, points } of lines.lines) {
    const on = points.map(([x, y]) => stage.at(x, y));
    c.strokeStyle = ink;
    c.lineWidth = 1.6;
    trace(c, on);
    c.stroke();
    const spot = on
      .filter(([x, y]) => x > 34 && x < w - 60 && y > 70 && y < floor - 60)
      .sort((a, b) => Math.abs(a[0] - w * 0.62) - Math.abs(b[0] - w * 0.62))
      .find(([x, y]) => room.free([x - 18, y - 9, x + 18, y + 9]));
    if (!spot || value === null) continue;
    room.take([spot[0] - 18, spot[1] - 9, spot[0] + 18, spot[1] + 9]);
    c.lineWidth = 5;
    c.strokeStyle = dark ? '#1b2b3c' : '#eff1ea';
    c.strokeText(String(value), spot[0], spot[1] + 4);
    c.fillStyle = ink;
    c.fillText(String(value), spot[0], spot[1] + 4);
  }
  c.textAlign = 'left';
}
export function drawMeeting(stage: Stage, c: CanvasRenderingContext2D): void {
  const lines = S.map.meeting ? valueOf(feed().lines('meeting', S.t, viewBox(), chosen())) : null;
  if (!lines) return;
  c.lineCap = 'round';
  for (const { points } of lines.lines) {
    const on = points.map(([x, y]) => stage.at(x, y));
    const last = on.at(-1);
    if (!last) continue;
    for (const [width, color] of [
      [12, 'rgba(255,255,255,.75)'],
      [7.4, MEETING]
    ] as const) {
      c.lineWidth = width;
      c.strokeStyle = color;
      c.globalAlpha = 0.85;
      c.beginPath();
      on.forEach(([x, y], i) => {
        const before = on[i - 1];
        if (before) c.quadraticCurveTo(before[0], before[1], (before[0] + x) / 2, (before[1] + y) / 2);
        else c.moveTo(x, y);
      });
      c.lineTo(...last);
      c.stroke();
    }
    c.globalAlpha = 1;
  }
}
