/** The numbers of the hours, the current one on a chip. */
import { drawing, rect, words } from '@av/sky/svg';
import { drawnScale, type DrawnSize } from '@av/tokens';
import { EDGE, GUTTER, SCALE_H } from './sheet.ts';
import { offsetOf } from '@av/feed';

/** Room for two digits, px. A phone 360 px wide has it for every hour of a day. */
const NUMBER_PX = 19;

interface NumberStyle {
  /** Its baseline, px. */
  readonly y: number;
  readonly size: DrawnSize;
  readonly isNow?: boolean;
  /** What it is on. Without a value it is on paper. */
  readonly look?: Readonly<Record<string, string | undefined>> | undefined;
}
export function hourNumber(hour: number, x: number, { y, size, isNow = false, look = {} }: NumberStyle): string {
  const high = drawnScale[size];
  const chip = { x: x - high, y: y - high - 1, width: high * 2, height: high + 5, round: 5 };
  const style = { size, anchor: 'middle', ...(isNow ? { now: true } : look) } as const;
  return (isNow ? rect('time-chip', chip) : '') + words('hour-number', x, y, String(hour), style);
}
/** The hours of a day below its chart, `w` px wide: every second or third where they are close. `data` are attributes of the drawing. */
export function hourRow(
  hours: readonly number[],
  now: number | null,
  w: number,
  data: Readonly<Record<string, string>> = {}
): string {
  const wide = (w - GUTTER - EDGE) / hours.length;
  const step = Math.ceil(NUMBER_PX / wide);
  const isNumbered = (hour: number): boolean =>
    hour === now || (hour % step === 0 && (now === null || Math.abs(hour - now) >= step));
  const numbers = hours
    .filter(isNumbered)
    .map(hour => hourNumber(hour, GUTTER + offsetOf(hours, hour) * wide, { y: 18.5, size: 'sm', isNow: hour === now }));
  return drawing('chart', { width: w, height: SCALE_H, label: 'Hours' }, numbers.join(''), data);
}
