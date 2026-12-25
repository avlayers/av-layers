/** The open zone and the line of its cut on the map. */
import { valueOf } from '@av/feed';
import type { Stage } from '@av/map';
import { step } from '@av/pilot';
import { light } from '@av/tokens';
import { S } from '../core/state.ts';
import { shapeOf } from '../map/lines.ts';
import { tool } from '../map/tools.ts';
import { zoneInk } from '../paint/zones.ts';
import { cutNow, HALF, zoneIn } from './cut.ts';

type Point = readonly [x: number, y: number];
function drawZone(stage: Stage): void {
  const cut = valueOf(cutNow());
  const open = cut && zoneIn(cut);
  if (!open) return;
  const { area, border } = shapeOf(open.zone);
  const ink = zoneInk(open.zone);
  stage.world('lines', (pen, k) => {
    pen.fillStyle = ink;
    pen.globalAlpha = 0.16;
    pen.fill(area, 'evenodd');
    pen.strokeStyle = ink;
    pen.globalAlpha = 1;
    pen.lineWidth = 4 / k;
    pen.lineJoin = 'round';
    pen.stroke(border);
  });
}
function drawLine(c: CanvasRenderingContext2D, from: Point, to: Point, color: string, width: number): void {
  c.lineCap = 'round';
  c.lineWidth = width;
  c.strokeStyle = color;
  c.beginPath();
  c.moveTo(...from);
  c.lineTo(...to);
  c.stroke();
}
interface Dot {
  readonly r: number;
  readonly fill: string;
  readonly rim: string;
  readonly width: number;
}
function drawDot(c: CanvasRenderingContext2D, at: Point, { r, fill, rim, width }: Dot): void {
  c.beginPath();
  c.arc(...at, r, 0, 2 * Math.PI);
  c.fillStyle = fill;
  c.fill();
  c.lineWidth = width;
  c.strokeStyle = rim;
  c.stroke();
}
tool('zone', {
  tap() {
    S.pane = null;
    S.zone = null;
  },
  under(stage, c) {
    if (!S.zone) return;
    const { at, azimuth } = S.zone;
    drawZone(stage);
    const from = stage.at(...step(at, azimuth, -HALF));
    const to = stage.at(...step(at, azimuth, HALF));
    drawLine(c, from, to, 'rgba(255,255,255,.9)', 7);
    drawLine(c, from, to, light.ink, 3);
    drawDot(c, to, { r: 6, fill: light.ink, rim: '#fff', width: 2 });
    drawDot(c, stage.at(...at), { r: 6.5, fill: '#fff', rim: light.ink, width: 3 });
  }
});
