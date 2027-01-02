/** Cut the usable areas for this hour out of the offline shade. */
import { BESIDE, heldAt, type Areas, type Extent } from '@av/feed';
import { trace, type Stage } from '@av/map';
import type { Box } from '@av/pilot';
import { msOf, S } from '@av/state';
import type { MapStyle } from '@av/tokens';
import { mapHour } from './tools.ts';

/** Drawn at half the resolution. */
const SCALE = 0.5;
const CORNER = 10;
let sheet: HTMLCanvasElement | null = null;

function cutOut(shade: CanvasRenderingContext2D, stage: Stage, extent: Extent, box: Box): void {
  const [x0, y0, x1, y1] = box;
  const [left, top] = stage.at(x0, y0);
  const [right, bottom] = stage.at(x1, y1);
  shade.beginPath();
  if ('line' in extent) {
    shade.save();
    shade.rect(left, top, right - left, bottom - top);
    shade.clip();
    shade.beginPath();
    trace(
      shade,
      extent.line.map(at => stage.at(...at))
    );
    shade.lineWidth = BESIDE * 2 * stage.view.k;
    shade.stroke();
    shade.restore();
    return;
  }
  shade.roundRect(left, top, right - left, bottom - top, CORNER);
  shade.fill();
}
export function coverage(stage: Stage, style: MapStyle, list: Areas['list']): HTMLCanvasElement {
  sheet ??= document.createElement('canvas');
  const { w, h } = stage.size;
  const ms = msOf(mapHour());
  const shade = sheet.getContext('2d')!;
  /* setting the size also clears the canvas */
  sheet.width = Math.ceil(w * SCALE);
  sheet.height = Math.ceil(h * SCALE);
  shade.setTransform(SCALE, 0, 0, SCALE, 0, 0);
  shade.fillStyle = style.shade;
  shade.fillRect(0, 0, w, h);
  shade.globalCompositeOperation = 'destination-out';
  shade.lineCap = 'round';
  shade.lineJoin = 'round';
  for (const area of list) {
    const held = heldAt(area, S.model, ms);
    if (held) cutOut(shade, stage, held.extent, held.box);
  }
  return sheet;
}
