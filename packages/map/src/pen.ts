/** Lines and text on a canvas, each on a wider halo. */
import { Cache } from '@av/air/cache';
import type { Lettering, Stroke } from '@av/tokens';

type Pen = CanvasRenderingContext2D;
/** Adds a line through points to a path. */
export function trace(path: CanvasPath, points: readonly (readonly [x: number, y: number])[]): void {
  points.forEach(([x, y], i) => {
    if (i) path.lineTo(x, y);
    else path.moveTo(x, y);
  });
}
/** Without a line it strokes the current path. */
export function strokeOn(c: Pen, { color, width, halo, haloWidth }: Stroke, line?: Path2D): void {
  for (const [ink, wide] of [
    [halo, haloWidth],
    [color, width]
  ] as const) {
    /* a line width of 0 is ignored, and would keep the last one */
    if (!wide) continue;
    c.strokeStyle = ink;
    c.lineWidth = wide;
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

const widths = new Cache<string, number>(2000);
export const textWidth = (c: Pen, text: string, font: string): number =>
  widths.of(font + text, () => {
    c.font = font;
    return c.measureText(text).width;
  });
