/** The rows of the checks chart. */
import { REASONS, type CheckId, type Reason, type Spot } from '@av/pilot';
import { NO_DATA, UNKNOWN } from '@av/sky';
import { circle, rect, words } from '@av/sky/svg';
import type { IconName } from '@av/tokens/icons';
import { blankAt } from '@av/ui';
import type { Assessment } from '../../core/assessment.ts';
import { failed, type Hours } from '../../paint/chart.ts';
import { dots } from '../../paint/hills.ts';
import { EDGE, GUTTER } from '../../paint/sheet.ts';
import { spread } from '../../paint/texts.ts';

export interface Day {
  readonly spot: Spot;
  /** Midnight in hours of the app's clock. */
  readonly midnight: number;
  readonly assessments: readonly Assessment[];
  /** The current hour. */
  readonly here: Assessment;
  readonly w: number;
  readonly hours: Hours;
}
/** The value of the current hour: an icon, or a number with a smaller one beside it. */
export type Value = ({ readonly text: string; readonly small?: string } | { readonly icon: IconName }) & {
  /** For screen readers, where the signs do not say it. */
  readonly said?: string;
};
export const NOT_KNOWN: Value = { text: UNKNOWN };
export const PASSED: Value = { icon: 'check' };
/** The sign of a check, in place of a number that does not explain it. */
export const signOf = (reason: Reason): Value => {
  const { icon, name } = REASONS[reason];
  return { icon, said: name.toLowerCase() };
};

export interface Row {
  readonly high: number;
  readonly icon: IconName;
  readonly name: string;
  /** What lines and colours mean, for a long press on the icon. */
  readonly legend?: string;
  readonly value: Value | null;
  /** Draws the hours, with the upper edge at `y`. */
  draw(y: number): string;
}
/** Makes the row of some checks, which decide its colour. Null if there is nothing to show at the place. */
export type MakeRow = (day: Day, ids: readonly CheckId[]) => Row | null;
const BLANK_HIGH = 38;
/** A check without data. */
export const blankRow = ({ w }: Day, icon: IconName, name: string): Row => ({
  high: BLANK_HIGH,
  icon,
  name: `${name}, ${NO_DATA.toLowerCase()}`,
  value: null,
  draw: y => blankAt(`${icon}-blank`, { x: GUTTER, y: y + 3, width: w - EDGE - GUTTER, height: BLANK_HIGH - 6 })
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
/** Height of a line of numbers below a row, px. */
export const NUMBERS = 14;
/** A number for every hour that has room, with its baseline at `y`. */
export function hourNumbers({ hours }: Day, y: number, texts: readonly (string | null)[]): string {
  const shown = spread(texts, hours.wide);
  return texts
    .map((text, i) =>
      text && shown[i] ? words('number', hours.nth(i), y, text, { size: 'xs', anchor: 'middle' }) : ''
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
/** Height of a row without a scale, px. */
export const HIGH = 23;
/** The row of a check only for a day on which it fails: a box for every hour that does. */
export function failedRow(day: Day, ids: readonly CheckId[], row: Pick<Row, 'icon' | 'name' | 'value'>): Row | null {
  const { assessments, hours } = day;
  const fails = assessments.map((_, i) => verdictAt(day, i, ids) !== null);
  if (!fails.includes(true)) return null;
  const isKnown = ({ facts }: Assessment): boolean => facts !== null;
  const passed = (y: number): string =>
    assessments.map((one, i) => (fails[i] || !isKnown(one) ? '' : dot(hours.nth(i), y))).join('');
  const draw = (y: number): string => hourBoxes(day, ids, y, HIGH) + passed(y) + unknownHours(day, y + HIGH, isKnown);
  return { ...row, high: HIGH, draw };
}
