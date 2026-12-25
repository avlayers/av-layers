/** Sizes of the time bar, px. */
import { GLIDE_DOWN, liftIn } from '../core/bar.ts';
import type { Tall } from '../paint/hills.ts';

/** Height of the hours, their ground line, the gap between two days, and the height of a tab. */
export const HIGH = 44;
export const FLOOR = HIGH - 2;
export const NIGHT = 26;
export const TAB_H = 37;
/** From the height of a bar to px, in the open day and in a tab. A growing hill also has heights below that of a glide down. */
export const tall: Tall = height => (height < GLIDE_DOWN ? 12 + height * 16 : 17 + liftIn(height) * 21);
export const small: Tall = height => 3 + height * 19;
