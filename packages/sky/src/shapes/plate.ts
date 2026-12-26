/** Numbers on a plate in the colour of a verdict. */
import { drawnScale, type DrawnSize } from '@av/tokens';
import { rect, widthOf, words } from '../svg.ts';

export interface PlateLook {
  readonly verdict?: 'ok' | 'care' | 'no' | null | undefined;
  readonly size?: DrawnSize;
  /** After the number, in a smaller size: gusts. */
  readonly small?: string | undefined;
  /** Free space before the number, px, for a sign. */
  readonly lead?: number;
}
/** Around the text, left and right, px. */
export const ROOM = 7;
const SMALL: DrawnSize = 'xs';
export const plateWidth = (text: string, { size = 'md', small = '', lead = 0 }: PlateLook = {}): number =>
  2 * ROOM + lead + widthOf(text, size) + (small ? 3 + widthOf(small, SMALL) : 0);
/** A plate with its left edge at `x`, around text on the baseline `y`. */
export function plate(x: number, y: number, text: string, look: PlateLook = {}): string {
  const { verdict, size = 'md', small, lead = 0 } = look;
  const high = drawnScale[size] * 1.45;
  const box = {
    x,
    y: y - high * 0.74,
    width: plateWidth(text, look),
    height: high,
    round: verdict === 'no' ? 4 : high / 2
  };
  return rect('plate', box, { verdict }) + words('on-plate', x + ROOM + lead, y, text, { size, verdict }, small);
}
