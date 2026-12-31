/** Measures that all drawings share, and the number of an hour. */
import { rect, words } from '@av/sky/svg';
import { chart, drawnScale, heights, type DrawnSize } from '@av/tokens';

/** Free space left and right of the hours, px. */
export const { gutter: GUTTER, edge: EDGE } = chart;
/** Height of the picture of an hour, and of a row with the hours, px. */
export const { picture: PICTURE_H } = heights;
export const SCALE_H = 27;

interface NumberStyle {
  /** Its baseline, px. */
  readonly y: number;
  readonly size: DrawnSize;
  readonly isNow?: boolean;
  /** What it is on. Without a value it is on paper. */
  readonly look?: Readonly<Record<string, string | undefined>> | undefined;
}
/** The number of an hour, the current one on a chip. */
export function hourNumber(hour: number, x: number, { y, size, isNow = false, look = {} }: NumberStyle): string {
  const high = drawnScale[size];
  const chip = { x: x - high, y: y - high - 1, width: high * 2, height: high + 5, round: 5 };
  const style = { size, anchor: 'middle', ...(isNow ? { now: true } : look) } as const;
  return (isNow ? rect('time-chip', chip) : '') + words('hour-number', x, y, String(hour), style);
}
