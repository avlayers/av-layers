/** With no signal the map outside of what the phone holds lies in the shade. */
import { reaches, valueOf, BESIDE } from '@av/feed';
import type { Stage } from '@av/map';
import { S } from '../core/state.ts';
import { clockNow, feed } from '../core/world.ts';

/** Drawn at half size: its edges are soft anyway. */
const SCALE = 0.5;
let sheet: HTMLCanvasElement | null = null;
export function drawShade(stage: Stage, c: CanvasRenderingContext2D, dark: boolean): void {
  const areas = feed().online ? null : valueOf(feed().areas());
  if (!areas) return;
  sheet ??= document.createElement('canvas');
  const { w, h } = stage.size;
  const own = sheet.getContext('2d')!;
  const ms = clockNow().ms(S.t);
  sheet.width = Math.ceil(w * SCALE);
  sheet.height = Math.ceil(h * SCALE);
  own.setTransform(SCALE, 0, 0, SCALE, 0, 0);
  own.fillStyle = dark ? '#0b1826' : '#41536a';
  own.fillRect(0, 0, w, h);
  own.globalCompositeOperation = 'destination-out';
  own.lineCap = own.lineJoin = 'round';
  for (const { extent } of areas.list.filter(area => reaches(area, ms))) {
    own.beginPath();
    if ('line' in extent) {
      extent.line.forEach((at, i) => {
        const [x, y] = stage.at(...at);
        if (i) own.lineTo(x, y);
        else own.moveTo(x, y);
      });
      own.lineWidth = BESIDE * 2 * S.map.k;
      own.stroke();
    } else {
      const [x0, y0] = stage.at(extent.box[0], extent.box[1]);
      const [x1, y1] = stage.at(extent.box[2], extent.box[3]);
      own.roundRect(x0, y0, x1 - x0, y1 - y0, 10);
      own.fill();
    }
  }
  c.save();
  c.globalAlpha = 0.62;
  c.drawImage(sheet, 0, 0, w, h);
  c.restore();
}
