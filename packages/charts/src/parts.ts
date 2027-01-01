/** Parts that drawings share: the sky behind them, the ring and the line of the time. */
import { f } from '@av/air/math';
import { circle, gradient, path, rect, type Hits } from '@av/sky/svg';

/** The sky behind a drawing. */
export const skySheet = (id: string, width: number, height: number): string =>
  gradient(id, [
    ['sky-top', 0],
    ['sky-low', 1]
  ]) + rect('', { width, height }, { fill: id });
/** Around the ring, for a finger, px. */
const GRIP = 20;
/** The ring at the values above a chart. It can be pulled in every direction. */
export function ring(cx: number, cy: number, hits?: Hits): string {
  hits?.push({ ring: { cx, cy, r: GRIP } });
  return circle('cursor', cx, cy, 5);
}
/** The line of the current time, down to `y`. */
export function timeLine(x: number, y: number, from = 0): string {
  const d = `M${f(x)} ${f(from)}V${f(y)}`;
  return path('time-line halo', d) + path('time-line', d);
}
