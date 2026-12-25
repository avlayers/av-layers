/** What every row of the checks is drawn from. */
import type { CheckId, Spot, Verdict } from '@av/pilot';
import { f } from '@av/sky/math';
import type { IconName } from '@av/tokens/icons';
import { blankAt } from '@av/ui';
import { HOURS } from '../../core/time.ts';
import type { Look } from '../../core/world.ts';
import { BAR, checkOf, EDGE, GUTTER, pill, sign, type Hours } from '../../paint/chart.ts';
import { dots } from '../../paint/hills.ts';

export interface Day {
  readonly spot: Spot;
  /** Midnight, as the app counts hours. */
  readonly midnight: number;
  readonly looks: readonly Look[];
  /** The hour under the orange line, and where numbers beside it stand. */
  readonly here: Look;
  readonly now: { readonly i: number; readonly x: number; readonly side: 1 | -1 };
  readonly w: number;
  readonly hours: Hours;
}
export interface Row {
  readonly high: number;
  /** The row with its top at `y`, and the number that lies over the orange line. */
  draw(y: number): { readonly art: string; readonly number: string };
}
interface NumberStyle {
  readonly small?: string;
  readonly icon?: IconName;
}
/** The number of a row at the orange line, in the colour of its check. */
export const numberOf = (
  { now, here }: Day,
  y: number,
  ids: readonly CheckId[],
  words: string,
  style: NumberStyle = {}
): string => pill(now.x, y, now.side, words, { verdict: checkOf(here.call, ids), ...style });
export const verdictOf = ({ here }: Day, ids: readonly CheckId[]): Verdict | undefined => checkOf(here.call, ids);
const BLANK_HIGH = 38;
/** A check nobody can answer here: an empty box in its place. */
export const blankRow = ({ w }: Day, icon: IconName, name: string): Row => ({
  high: BLANK_HIGH,
  draw: y => ({
    art: sign(icon, y, BLANK_HIGH, name) + blankAt(`${icon}-blank`, GUTTER, y + 3, w - EDGE - GUTTER, BLANK_HIGH - 6),
    number: ''
  })
});
/** An hour with nothing to say. */
export const dot = (x: number, y: number): string => `<circle cx="${f(x)}" cy="${f(y + 19)}" r="1.600" fill="${BAR}"/>`;
/** Dots along the foot of a row, under every hour nobody knows. */
export const blindHours = ({ looks, hours }: Day, foot: number, isKnown: (look: Look, i: number) => boolean): string =>
  looks
    .map((look, i) => {
      const left = hours.at(HOURS[i]!) - hours.wide / 2;
      return look.call.waiting || isKnown(look, i) ? '' : dots(left, left + hours.wide, foot - 3, 3);
    })
    .join('');
/** Whether somebody could make a check. */
export const isChecked = ({ call }: Look, ids: readonly CheckId[]): boolean =>
  (checkOf(call, ids) ?? 'unknown') !== 'unknown';
