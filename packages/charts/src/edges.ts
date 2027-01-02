/** Above and below the weather of a day: the greatest climb rate of each hour in its colour, the cloud cover, and the hours on the ground. */
import type { Format } from '@av/pilot';
import { shapes } from '@av/sky';
import type { Air } from '@av/air';
import { rect, words } from '@av/sky/svg';
import { liftStep } from '@av/tokens';
import { hourNumber } from './sheet.ts';
import { climbText, onClock, ownTexts } from './texts.ts';

/** The rows above the weather, px from the top, and the space beside the text of a chip. */
const COVER = { y: 0, height: 4 };
export const CHIP = { y: 7, height: 15, beside: 3 };
/** The hours of a day, and the position of an hour. */
interface Hours {
  readonly airs: readonly Air[];
  readonly x: (hour: number) => number;
  /** The current hour, whose texts are always shown, if there is one. */
  readonly now?: number;
}
/** The greatest climb rate as a number on the colour of its band. */
export function climbRow(format: Format, { airs, x, now }: Hours): string {
  const { own, apart } = ownTexts(airs);
  const texts = own.map(({ hour, lift }) => (lift ? climbText(format, lift.climb, hour) : null));
  const wide = x(apart) - x(0);
  const shown = onClock(own, texts, x(1) - x(0), now);
  return own
    .map(({ hour, lift }, i) => (lift && shown[i] ? climbChip(x(hour.hour), texts[i]!, lift.climb, wide) : ''))
    .join('');
}
/** `room` is the most that a chip may be wide with the space beside it, px. */
export function climbChip(x: number, text: string, climb: number, room: number): string {
  const own = shapes.widthOf(text, 'xs');
  const wide = Math.min(own + 2 * CHIP.beside, Math.max(room - 1.5, own));
  const is = { lift: liftStep(climb) };
  return (
    rect('climb-chip', { x: x - wide / 2, y: CHIP.y, width: wide, height: CHIP.height, round: 4 }, is) +
    words('climb-number', x, CHIP.y + 11.5, text, { ...is, size: 'xs', anchor: 'middle' })
  );
}
/** Total cloud cover, darker for more. */
export function coverRow({ airs, x }: Pick<Hours, 'airs' | 'x'>): string {
  const half = (x(1) - x(0)) / 2;
  return airs
    .map(({ hour }) => {
      const share = hour.cover.all;
      const box = { x: x(hour.hour) - half, width: 2 * half + 0.4, ...COVER };
      return share === null ? '' : rect('cover', box, { share });
    })
    .join('');
}
/** Height of the numbers on the ground, px. */
export const GROUND_ROW = 15;
/** A number on the ground of a drawing `h` px high. */
export const groundNumber = (x: number, h: number, text: string): string =>
  words('ground-number', x, h - 4, text, { size: 'xs', anchor: 'middle' });
/** The hours of the day, the current one on a chip, in a drawing `h` px high. */
export function clockRow(h: number, { airs, x, now }: Hours): string {
  const { own } = ownTexts(airs);
  const texts = own.map(({ hour }) => String(hour.hour));
  const shown = onClock(own, texts, x(1) - x(0), now);
  const current = now === undefined ? null : Math.round(now);
  return own
    .map(({ hour }, i) => {
      if (!shown[i]) return '';
      const at = x(hour.hour);
      return hour.hour === current
        ? hourNumber(hour.hour, at, { y: h - 4, size: 'xs', isNow: true })
        : groundNumber(at, h, texts[i]!);
    })
    .join('');
}
