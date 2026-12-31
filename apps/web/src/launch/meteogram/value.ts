/** The value of the current hour. It stands on the time line, in the line of the numbers of its row. */
import { isWarning, REASONS, type Reason, type Verdict } from '@av/pilot';
import { shapes } from '@av/sky';
import { UNKNOWN } from '@av/air';
import { clamp } from '@av/air/math';
import type { IconRef } from '@av/tokens/icons';
import { iconAt } from '@av/ui';
import { EDGE, GUTTER } from '@av/charts';
import { paneIcons } from '@av/tokens/pane-icons';

interface Words {
  readonly text: string;
  /** Beside it, smaller. */
  readonly small?: string;
  /** In the next line. */
  readonly below?: string;
}
export type Value = (Words | { readonly icon: IconRef }) & {
  /** For screen readers, where the signs do not say it. */
  readonly said?: string;
};
export const NOT_KNOWN: Value = { text: UNKNOWN };
export const PASSED: Value = { icon: paneIcons.check };
/** The sign of a check, in place of a number that does not explain it. */
export const signOf = (reason: Reason): Value => {
  const { icon, name } = REASONS[reason];
  return { icon, said: name.toLowerCase() };
};

/** Height of a line of numbers, px. */
export const LINE = 14;
/** Width of a sign, and how far a value may be over the icons of the rows, px. */
const SIGN = 17;
const OVER = 8;
interface Sheet {
  readonly verdict: Verdict | undefined;
  /** Width of the chart, px. */
  readonly w: number;
}
const lookOf = (value: Value, verdict?: Verdict): shapes.PlateLook => ({
  size: 'sm',
  verdict: isWarning(verdict) ? verdict : null,
  ...('icon' in value ? { lead: SIGN - shapes.ROOM } : { small: value.small })
});
const textOf = (value: Value): string => ('icon' in value ? '' : value.text);
export const valueWidth = (value: Value): number => shapes.plateWidth(textOf(value), lookOf(value));
/** Draws it with its middle at `x`, or as near as the edges of the chart allow, and its baseline at `y`. */
export function valueAt(x: number, y: number, value: Value, { verdict, w }: Sheet): string {
  const look = lookOf(value, verdict);
  const plate = (text: string, base: number, style: shapes.PlateLook): string => {
    const wide = shapes.plateWidth(text, style);
    return shapes.plate(clamp(x - wide / 2, GUTTER - OVER, w - EDGE / 2 - wide), base, text, style);
  };
  const next = 'icon' in value ? undefined : value.below;
  return (
    plate(textOf(value), y, look) +
    ('icon' in value ? iconAt(value.icon, x, y - 5, 'xs', { on: 'plate', verdict }) : '') +
    (next === undefined ? '' : plate(next, y + LINE, { size: 'xs' }))
  );
}
