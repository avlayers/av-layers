/** Measures and parts that all drawings share. */
import { f } from '@av/sky/math';
import { gradient, path, rect } from '@av/sky/svg';
import { chart } from '@av/tokens';

/** Free space left and right of the hours, px. */
export const { gutter: GUTTER, edge: EDGE } = chart;
/** Height of the picture of an hour, and of a row with the hours, px. */
export const PICTURE_H = 132;
export const SCALE_H = 27;

/** The sky behind a drawing. */
export const skySheet = (id: string, width: number, height: number): string =>
  gradient(id, [
    ['sky-top', 0],
    ['sky-low', 1]
  ]) + rect('', { width, height }, { fill: id });
/** The line of the current time, from the top of a drawing to `y`. */
export function timeLine(x: number, y: number): string {
  const d = `M${f(x)} 0V${f(y)}`;
  return path('time-line halo', d) + path('time-line', d);
}
