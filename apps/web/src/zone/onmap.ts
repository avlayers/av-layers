/** The selected zone and the line of the cut on the map. */
import { valueOf } from '@av/feed';
import { strokeOn, type MapDrag, type Stage } from '@av/map';
import { bearing, step, type Pos } from '@av/pilot';
import { drawn } from '@av/tokens';
import { render } from '../core/frames.ts';
import { S } from '../core/state.ts';
import { airspaceInks, shapeOf } from '../map/lines.ts';
import { tool } from '../map/tools.ts';
import { turnTo } from './commands.ts';
import { cutNow, HALF, zoneIn } from './cut.ts';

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
/** Turns the cut around its middle. */
const dragEnd = (middle: Pos): MapDrag => ({
  move(to) {
    turnTo(bearing(middle, to));
    render();
  }
});
tool('zone', {
  keeps: () => (S.zone ? [S.zone.at] : []),
  take: mark => (mark === 'cut-end' && S.zone ? dragEnd(S.zone.at) : null),
  under(stage) {
    if (!S.zone) return;
    const { at, azimuth } = S.zone;
    drawZone(stage);
    const c = stage.sheet('lines');
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(...stage.at(...step(at, azimuth, -HALF)));
    c.lineTo(...stage.at(...step(at, azimuth, HALF)));
    strokeOn(c, LINE);
    c.beginPath();
    c.arc(...stage.at(...at), LINE.dot, 0, 2 * Math.PI);
    c.fillStyle = LINE.paper;
    c.fill();
    c.lineWidth = LINE.rim;
    c.strokeStyle = LINE.color;
    c.stroke();
  },
  marks() {
    if (!S.zone) return [];
    const end = step(S.zone.at, S.zone.azimuth, HALF);
    return [{ id: 'cut-end', at: end, kind: 'middle', act: null, name: 'Direction of the side view' }];
  }
});
