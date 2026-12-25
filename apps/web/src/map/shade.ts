/** With no signal the map outside of what the phone holds lies in the shade. */
import { BESIDE, reaches, valueOf, type Extent } from '@av/feed';
import type { Stage } from '@av/map';
import { S } from '../core/state.ts';
import { clockNow, feed } from '../core/world.ts';

/** Drawn at half size: its edges are soft anyway. */
const SCALE = 0.5;
const STRENGTH = 0.62;
const CORNER = 10;
let sheet: HTMLCanvasElement | null = null;

/** Takes the shade away over an area. */
function cutOut(shade: CanvasRenderingContext2D, stage: Stage, extent: Extent): void {
  shade.beginPath();
  if ('line' in extent) {
    for (const at of extent.line) shade.lineTo(...stage.at(...at));
    shade.lineWidth = BESIDE * 2 * stage.view.k;
    shade.stroke();
    return;
  }
  const [x0, y0, x1, y1] = extent.box;
  const [left, top] = stage.at(x0, y0);
  const [right, bottom] = stage.at(x1, y1);
  shade.roundRect(left, top, right - left, bottom - top, CORNER);
  shade.fill();
}
export function drawShade(stage: Stage, c: CanvasRenderingContext2D, isDark: boolean): void {
  const areas = feed().online ? null : valueOf(feed().areas());
  if (!areas) return;
  sheet ??= document.createElement('canvas');
  const { w, h } = stage.size;
  const ms = clockNow().ms(S.t);
  const shade = sheet.getContext('2d')!;
  /* a new size also clears the sheet */
  sheet.width = Math.ceil(w * SCALE);
  sheet.height = Math.ceil(h * SCALE);
  shade.setTransform(SCALE, 0, 0, SCALE, 0, 0);
  shade.fillStyle = isDark ? '#0b1826' : '#41536a';
  shade.fillRect(0, 0, w, h);
  shade.globalCompositeOperation = 'destination-out';
  shade.lineCap = 'round';
  shade.lineJoin = 'round';
  for (const area of areas.list) if (reaches(area, ms)) cutOut(shade, stage, area.extent);
  c.save();
  c.globalAlpha = STRENGTH;
  c.drawImage(sheet, 0, 0, w, h);
  c.restore();
}
