/** Above and below the weather of a day: the greatest climb rate of each hour in its colour, the cloud cover, and the temperature on the ground. */
import { shapes, type Air } from '@av/sky';
import { rect, words } from '@av/sky/svg';
import { liftStep } from '@av/tokens';
import { format } from '../../core/format.ts';

/** The rows above the weather, px from the top. */
const CHIP = { y: 3, height: 15 };
const COVER = { y: 21, height: 4 };
/** Least free space between two texts, px. */
const GAP = 3;
/** Texts below or above their hours. If there is no room for all of them, for every second or third hour. */
function spread(texts: readonly (string | null)[], hourWide: number): readonly boolean[] {
  const widest = Math.max(0, ...texts.map(text => (text ? shapes.widthOf(text, 'xs') : 0)));
  const every = Math.max(1, Math.ceil((widest + GAP) / hourWide));
  const first = texts.findIndex(text => text !== null) % every;
  return texts.map((text, i) => text !== null && i % every === first);
}
/** The hours of a day, and the position of an hour. */
interface Hours {
  readonly airs: readonly Air[];
  readonly x: (hour: number) => number;
}
/** The greatest climb rate as a number on the colour of its band. */
export function climbRow({ airs, x }: Hours): string {
  const texts = airs.map(({ lift }) => (lift ? format().climb(lift.climb) : null));
  const hourWide = x(1) - x(0);
  const shown = spread(texts, hourWide);
  return airs
    .map(({ hour, lift }, i) => (lift && shown[i] ? climbChip(x(hour.hour), texts[i]!, lift.climb, hourWide) : ''))
    .join('');
}
/** `room` is the most that a chip may be wide with the space beside it, px. */
export function climbChip(x: number, text: string, climb: number, room: number): string {
  const wide = Math.min(shapes.widthOf(text, 'xs') + 2 * GAP, Math.max(room - 1.5, shapes.widthOf(text, 'xs')));
  const is = { lift: liftStep(climb) };
  return (
    rect('climb-chip', { x: x - wide / 2, y: CHIP.y, width: wide, height: CHIP.height, round: 4 }, is) +
    words('climb-number', x, CHIP.y + 11.5, text, { ...is, size: 'xs', anchor: 'middle' })
  );
}
/** Total cloud cover, darker for more. */
export function coverRow({ airs, x }: Hours): string {
  const half = (x(1) - x(0)) / 2;
  return airs
    .map(({ hour }) => {
      const share = hour.cover.all;
      const box = { x: x(hour.hour) - half, width: 2 * half + 0.4, ...COVER };
      return share === null ? '' : rect('cover', box, { share });
    })
    .join('');
}
/** `h` is the height of the drawing, px. */
export function warmthRow(h: number, { airs, x }: Hours): string {
  const texts = airs.map(({ hour: { temp } }) => (temp === null ? null : format().degrees(temp)));
  const shown = spread(texts, x(1) - x(0));
  return airs
    .map(({ hour }, i) =>
      shown[i] ? words('ground-number', x(hour.hour), h - 4, texts[i]!, { size: 'xs', anchor: 'middle' }) : ''
    )
    .join('');
}
