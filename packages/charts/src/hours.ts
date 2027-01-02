/** The hours of a day as a row. */
import { drawingParts, type Data, type DrawingParts } from '@av/sky/svg';
import { EDGE, GUTTER, hourNumber, SCALE_H } from './sheet.ts';
import { offsetOf } from '@av/feed';

/** Room for two digits, px. A phone 360 px wide has it for every hour of a day. */
const NUMBER_PX = 19;

/** The hours of a day below its chart, `w` px wide: every second or third where they are close. `data` are attributes of the drawing. */
export function hourRow(hours: readonly number[], now: number | null, w: number, data: Data = {}): DrawingParts {
  const wide = (w - GUTTER - EDGE) / hours.length;
  const step = Math.ceil(NUMBER_PX / wide);
  const isNumbered = (hour: number): boolean =>
    hour === now || (hour % step === 0 && (now === null || Math.abs(hour - now) >= step));
  const numbers = hours
    .filter(isNumbered)
    .map(hour => hourNumber(hour, GUTTER + offsetOf(hours, hour) * wide, { y: 18.5, size: 'sm', isNow: hour === now }));
  return drawingParts('chart', { width: w, height: SCALE_H, label: 'Hours' }, numbers.join(''), data);
}
