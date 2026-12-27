/** Measures and parts that all drawings share. */
import { f } from '@av/sky/math';
import { circle, gradient, group, path, rect } from '@av/sky/svg';
import { chart, heights } from '@av/tokens';

/** Free space left and right of the hours, px. */
export const { gutter: GUTTER, edge: EDGE } = chart;
/** Height of the picture of an hour, and of a row with the hours, px. */
export const { picture: PICTURE_H } = heights;
export const SCALE_H = 27;

/** The sky behind a drawing. */
export const skySheet = (id: string, width: number, height: number): string =>
  gradient(id, [
    ['sky-top', 0],
    ['sky-low', 1]
  ]) + rect('', { width, height }, { fill: id });
/** Around the ring, for a finger, px. */
const GRIP = 20;
/** The ring at the values above a chart. It can be pulled in every direction. */
export const ring = (x: number, y: number): string =>
  group('', circle('touch', x, y, GRIP) + circle('cursor', x, y, 5), { grip: true });
/** The line of the current time, from the top of a drawing to `y`. */
export function timeLine(x: number, y: number): string {
  const d = `M${f(x)} 0V${f(y)}`;
  return path('time-line halo', d) + path('time-line', d);
}
