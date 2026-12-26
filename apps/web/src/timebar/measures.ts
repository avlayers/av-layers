/** Sizes of the time bar, px. */
import { GLIDE_DOWN, liftIn } from '../core/bar.ts';
import type { Tall } from '../paint/hills.ts';

/** Height of the hours, the ground of their hills, the middle of the verdict line below it, and the gap between two days. */
export const HIGH = 44;
export const FLOOR = HIGH - 4;
export const LINE = 2;
export const NIGHT = 26;
/** Height of a tab, and the ground of its hills. */
export const TAB_H = 37;
export const TAB_FLOOR = TAB_H - 2.5;
/** From the height of a bar to px, in the open day and in a tab. A growing hill also has heights below that of an hour without lift. */
export const tall: Tall = height => (height < GLIDE_DOWN ? 12 + height * 13 : 16 + liftIn(height) * 20);
export const small: Tall = height => (height < GLIDE_DOWN ? height * 10 : 3 + liftIn(height) * 16);
