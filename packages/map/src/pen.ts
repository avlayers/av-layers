/** Lines and text on a canvas, each on a wider halo. */
import type { Lettering, Stroke } from '@av/tokens';

type Pen = CanvasRenderingContext2D;
/** Without a line it strokes the current path. `k` is the scale of the canvas, px for each of its units. */
export function strokeOn(c: Pen, { color, width, halo, haloWidth }: Stroke, line?: Path2D, k = 1): void {
  for (const [ink, wide] of [
    [halo, haloWidth],
    [color, width]
  ] as const) {
    c.strokeStyle = ink;
    c.lineWidth = wide / k;
    if (line) c.stroke(line);
    else c.stroke();
  }
}
export function writeOn(c: Pen, { font, color, halo, haloWidth }: Lettering, text: string, x: number, y: number): void {
  c.font = font;
  c.lineJoin = 'round';
  c.lineWidth = haloWidth;
  c.strokeStyle = halo;
  c.strokeText(text, x, y);
  c.fillStyle = color;
  c.fillText(text, x, y);
}

const MOST_WIDTHS = 4000;
const widths = new Map<string, number>();
export function textWidth(c: Pen, text: string, font: string): number {
  const key = font + text;
  const cached = widths.get(key);
  if (cached !== undefined) return cached;
  c.font = font;
  const { width } = c.measureText(text);
  if (widths.size > MOST_WIDTHS) widths.clear();
  widths.set(key, width);
  return width;
}
