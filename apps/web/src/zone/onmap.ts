/** The selected zone and the line of the cut on the map. */
import { valueOf } from '@av/feed';
import { strokeOn, type Stage } from '@av/map';
import { step } from '@av/pilot';
import { drawn } from '@av/tokens';
import { closePane } from '../core/navigation.ts';
import { S } from '../core/state.ts';
import { airspaceInks, shapeOf } from '../map/lines.ts';
import { tool } from '../map/tools.ts';
import { cutNow, HALF, zoneIn } from './cut.ts';

type Point = readonly [x: number, y: number];
const { cut: LINE } = drawn;
function drawZone(stage: Stage): void {
  const cut = valueOf(cutNow());
  const open = cut && zoneIn(cut);
  if (!open) return;
  const { area, border } = shapeOf(open.zone);
  const { color } = airspaceInks()[open.zone.kind];
  const { fill, width } = drawn.zone.open;
  stage.world('lines', (pen, k) => {
    pen.fillStyle = color;
    pen.globalAlpha = fill;
    pen.fill(area, 'evenodd');
    pen.strokeStyle = color;
    pen.globalAlpha = 1;
    pen.lineWidth = width / k;
    pen.lineJoin = 'round';
    pen.stroke(border);
  });
}
function drawDot(c: CanvasRenderingContext2D, at: Point, r: number, [fill, rim]: readonly [string, string]): void {
  c.beginPath();
  c.arc(...at, r, 0, 2 * Math.PI);
  c.fillStyle = fill;
  c.fill();
  c.lineWidth = LINE.rim;
  c.strokeStyle = rim;
  c.stroke();
}
tool('zone', {
  tap: closePane,
  under(stage) {
    if (!S.zone) return;
    const { at, azimuth } = S.zone;
    drawZone(stage);
    const c = stage.sheet('lines');
    const from = stage.at(...step(at, azimuth, -HALF));
    const to = stage.at(...step(at, azimuth, HALF));
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(...from);
    c.lineTo(...to);
    strokeOn(c, LINE);
    drawDot(c, to, 6, [LINE.color, LINE.paper]);
    drawDot(c, stage.at(...at), 6.5, [LINE.paper, LINE.color]);
  }
});
