/** Offline, the map outside of the saved areas is shaded. */
import { BESIDE, reaches, valueOf, type Extent } from '@av/feed';
import { trace, type Stage } from '@av/map';
import type { MapStyle } from '@av/tokens';
import { msOf } from '../core/clock.ts';
import { feed } from '../core/feed.ts';
import { mapHour } from './tools.ts';

/** Drawn at half the resolution. */
const SCALE = 0.5;
const STRENGTH = 0.62;
const CORNER = 10;
let sheet: HTMLCanvasElement | null = null;

function cutOut(shade: CanvasRenderingContext2D, stage: Stage, extent: Extent): void {
  shade.beginPath();
  if ('line' in extent) {
    trace(
      shade,
      extent.line.map(at => stage.at(...at))
    );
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
export function drawShade(stage: Stage, style: MapStyle): void {
  const areas = feed().online ? null : valueOf(feed().areas());
  if (!areas) return;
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
  for (const area of areas.list) if (reaches(area, ms)) cutOut(shade, stage, area.extent);
  const c = stage.sheet('lines');
  c.save();
  c.globalAlpha = STRENGTH;
  c.drawImage(sheet, 0, 0, w, h);
  c.restore();
}
