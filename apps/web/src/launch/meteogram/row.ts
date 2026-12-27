/** The rows of the meteogram. */
import type { CheckId, Spot, Verdict } from '@av/pilot';
import { shapes } from '@av/sky';
import { circle, rect, words } from '@av/sky/svg';
import type { IconName } from '@av/tokens/icons';
import { blankAt } from '@av/ui';
import type { Assessment } from '../../core/assessment.ts';
import { NOTHING_THERE } from '../../core/lack.ts';
import { failed, type Hours } from '../../paint/chart.ts';
import { dots } from '../../paint/hills.ts';
import { EDGE, GUTTER } from '../../paint/sheet.ts';
import { spread } from '../../paint/texts.ts';
import { valueWidth, type Value } from './value.ts';

export interface Day {
  readonly spot: Spot;
  /** Midnight in hours of the app's clock. */
  readonly midnight: number;
  readonly assessments: readonly Assessment[];
  /** The current hour, and its index in the day. */
  readonly here: Assessment;
  readonly now: number;
  readonly w: number;
  readonly hours: Hours;
}
export interface Row {
  readonly high: number;
  readonly icon: IconName;
  readonly name: string;
  /** What lines and colours mean, for a long press on the icon. */
  readonly legend?: string;
  /** Below the icon. */
  readonly unit?: string;
  readonly value: Value | null;
  /** The verdict of the value, if it is not that of all checks of the row. */
  readonly verdict?: Verdict | undefined;
  /** The baseline of the value, px from the upper edge. */
  readonly base: number;
  /** Draws the hours, with the upper edge at `y`. */
  draw(y: number): string;
}
/** Makes the row of some checks, which decide its colour. Null if there is nothing to show at the place. */
export type MakeRow = (day: Day, ids: readonly CheckId[]) => Row | null;
const BLANK_HIGH = 38;
/** A check without data. */
export const blankRow = ({ w }: Day, icon: IconName, name: string, why = NOTHING_THERE): Row => ({
  high: BLANK_HIGH,
  icon,
  name: `${name}, ${why.name.toLowerCase()}`,
  value: null,
  base: 0,
  draw(y) {
    const box = { x: GUTTER, y: y + 3, width: w - EDGE - GUTTER, height: BLANK_HIGH - 6 };
    return blankAt(`${icon}-blank`, box, why.icon);
  }
});
/** The hours that failed as boxes, with their upper edge at `y`. */
export function hourBoxes(day: Day, ids: readonly CheckId[], y: number, high: number): string {
  const { assessments, hours } = day;
  const boxes = assessments.map((_, i) => {
    const verdict = verdictAt(day, i, ids);
    const left = hours.nth(i) - hours.wide / 2 + 1;
    const box = { x: left, y: y + 1, width: hours.wide - 2, height: high - 2, round: 4 };
    return verdict ? rect('hour-box', box, { verdict }) : '';
  });
  return boxes.join('');
}
/** The baseline of a value in a row without numbers. */
export const middleOf = (high: number): number => high / 2 + 5;
/** Between a value and the next number, px. */
const BESIDE = 2;
interface NumbersStyle {
  /** The value of the current hour in this line. */
  readonly value: Value | null;
  /** The checks of the row. Their worst hour is among those with a number. */
  readonly ids?: readonly CheckId[];
  /** The numbers are less important than those of the line above. */
  readonly isSecond?: boolean;
}
/** A number for every hour that has room beside the others and beside the value, with its baseline at `y`. */
export function hourNumbers(
  day: Day,
  y: number,
  texts: readonly (string | null)[],
  { value, ids = [], isSecond = false }: NumbersStyle
): string {
  const { hours, now, w } = day;
  const shown = spread(texts, hours.wide, worstHour(day, ids));
  /* the last one stays in the picture */
  const at = (text: string, i: number): number => Math.min(hours.nth(i), w - shapes.widthOf(text, 'xs') / 2 - 2);
  const half = value ? valueWidth(value) / 2 + BESIDE : 0;
  const isBeside = (text: string, i: number): boolean =>
    Math.abs(i - now) * hours.wide >= half + shapes.widthOf(text, 'xs') / 2;
  return texts
    .map((text, i) =>
      text && shown[i] && isBeside(text, i)
        ? words('number', at(text, i), y, text, { size: 'xs', anchor: 'middle', second: isSecond })
        : ''
    )
    .join('');
}
/** An hour that passed the check. */
export const dot = (x: number, y: number): string => circle('no-value', x, y + 19, 1.6);
/** Dots below the hours without data. */
export const unknownHours = (
  { assessments, hours }: Day,
  foot: number,
  isKnown: (assessment: Assessment, i: number) => boolean
): string =>
  assessments
    .map((assessment, i) => {
      const left = hours.nth(i) - hours.wide / 2;
      return assessment.call.waiting || isKnown(assessment, i) ? '' : dots(left, left + hours.wide, foot - 3);
    })
    .join('');
export const verdictAt = (day: Day, i: number, ids: readonly CheckId[]) => failed(day.assessments[i]!.call, ids);
/** The first hour with the worst verdict of some checks, -1 if they passed all day. */
function worstHour(day: Day, ids: readonly CheckId[]): number {
  const verdicts = day.assessments.map((_, i) => verdictAt(day, i, ids));
  const no = verdicts.indexOf('no');
  return no < 0 ? verdicts.indexOf('care') : no;
}
/** Height of a row without a scale, px. */
export const HIGH = 23;
/** The row of a check only for a day on which it fails: a box for every hour that does. */
export function failedRow(
  day: Day,
  ids: readonly CheckId[],
  row: Pick<Row, 'icon' | 'name' | 'unit' | 'value'>
): Row | null {
  const { assessments, hours } = day;
  const fails = assessments.map((_, i) => verdictAt(day, i, ids) !== null);
  if (!fails.includes(true)) return null;
  const isKnown = ({ facts }: Assessment): boolean => facts !== null;
  const passed = (y: number): string =>
    assessments.map((one, i) => (fails[i] || !isKnown(one) ? '' : dot(hours.nth(i), y))).join('');
  const draw = (y: number): string => hourBoxes(day, ids, y, HIGH) + passed(y) + unknownHours(day, y + HIGH, isKnown);
  return { ...row, high: HIGH, base: middleOf(HIGH), draw };
}
