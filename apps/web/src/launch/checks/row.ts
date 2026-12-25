/** The rows of the checks chart. */
import { REASONS, type CheckId, type Reason, type Spot } from '@av/pilot';
import { circle, rect } from '@av/sky/svg';
import type { IconName } from '@av/tokens/icons';
import { blankAt } from '@av/ui';
import type { Assessment } from '../../core/assessment.ts';
import { HOURS } from '../../core/time.ts';
import { failed, type Hours } from '../../paint/chart.ts';
import { dots } from '../../paint/hills.ts';
import { EDGE, GUTTER } from '../../paint/sheet.ts';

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
/** The value of the current hour: a number, with gusts if there are any, or an icon with its name. */
export type Value =
  { readonly text: string; readonly small?: string } | { readonly icon: IconName; readonly said?: string };
export const UNKNOWN: Value = { text: '?' };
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
  /** The checks that decide the colour. */
  readonly ids: readonly CheckId[];
  readonly value: Value | null;
  /** Draws the hours, with the upper edge at `y`. */
  draw(y: number): string;
}
const BLANK_HIGH = 38;
/** A check without data. */
export const blankRow = ({ w }: Day, icon: IconName, name: string): Row => ({
  high: BLANK_HIGH,
  icon,
  name,
  ids: [],
  value: null,
  draw: y => blankAt(`${icon}-blank`, { x: GUTTER, y: y + 3, width: w - EDGE - GUTTER, height: BLANK_HIGH - 6 }, icon)
});
/** The hours that failed as boxes, with their upper edge at `y`. */
export function hourBoxes(day: Day, ids: readonly CheckId[], y: number, high: number): string {
  const { assessments, hours } = day;
  const boxes = assessments.map((_, i) => {
    const verdict = verdictAt(day, i, ids);
    const left = hours.at(HOURS[i]!) - hours.wide / 2 + 1;
    const box = { x: left, y: y + 1, width: hours.wide - 2, height: high - 2, round: 4 };
    return verdict ? rect('hour-box', box, { verdict }) : '';
  });
  return boxes.join('');
}
/** An hour with nothing to show. */
export const dot = (x: number, y: number): string => circle('no-value', x, y + 19, 1.6);
/** Dots below the hours without data. */
export const unknownHours = (
  { assessments, hours }: Day,
  foot: number,
  isKnown: (assessment: Assessment, i: number) => boolean
): string =>
  assessments
    .map((assessment, i) => {
      const left = hours.at(HOURS[i]!) - hours.wide / 2;
      return assessment.call.waiting || isKnown(assessment, i) ? '' : dots(left, left + hours.wide, foot - 3);
    })
    .join('');
export const verdictAt = (day: Day, i: number, ids: readonly CheckId[]) => failed(day.assessments[i]!.call, ids);
