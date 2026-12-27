/** What the charts share: the scale of hours, the line of the current time, the icon of a row, and values beside the line. */
import { checkOf, isWarning, type Call, type CheckId, type Verdict } from '@av/pilot';
import { shapes } from '@av/sky';
import { f } from '@av/sky/math';
import { drawing, path, rect, words } from '@av/sky/svg';
import type { IconName } from '@av/tokens/icons';
import { iconAt } from '@av/ui';
import { endScrub, scrubTo, startScrub } from '../core/clockwork.ts';
import { S } from '../core/state.ts';
import { barHour, dayHours, dayOf, hourAtOffset, hourIndex, hourOf, offsetOf } from '../core/time.ts';
import { slider, type Slider, type Touch } from '../core/touch.ts';
import { runsOf, type Run } from './runs.ts';
import { EDGE, GUTTER, SCALE_H } from './sheet.ts';

/** Where the hours are on a chart `w` px wide: the width of one, the middle of one, and the middle of the one with an index. */
export interface Hours {
  readonly wide: number;
  at(hour: number): number;
  nth(i: number): number;
}
export function hoursOn(w: number): Hours {
  const wide = (w - GUTTER - EDGE) / dayHours().length;
  return { wide, at: hour => GUTTER + offsetOf(hour) * wide, nth: i => GUTTER + (i + 0.5) * wide };
}
/** Room for the values beside the time line, px. */
const VALUES_W = 96;
/** The hour at the time line: its index, its position, and the side for values. They cover the hours before it, if there is room. */
export function nowOn(w: number): { readonly i: number; readonly x: number; readonly side: 1 | -1 } {
  const i = hourIndex(S.t);
  const x = hoursOn(w).nth(i);
  return { i, x, side: x - GUTTER >= VALUES_W ? -1 : 1 };
}

/** The failed verdict of some checks, for the colour of a row. */
export function failed(call: Call, ids: readonly CheckId[]): 'care' | 'no' | null {
  const verdict = checkOf(call, ids)?.verdict;
  return isWarning(verdict) ? verdict : null;
}

/** The limit of the pilot across a chart. */
export const limitLine = (y: number, w: number): string => path('limit-line', `M${GUTTER} ${f(y)}H${w - EDGE}`);
interface RowName {
  /** Shown by a long press. */
  readonly name: string;
  readonly verdict?: 'care' | 'no' | null;
  /** Short lines below the icon: what is measured, and its unit. */
  readonly under?: readonly string[];
}
const LINE_H = 13;
/** The icon left of a row. */
export function rowIcon(
  icon: IconName,
  y: number,
  height: number,
  { name, verdict = null, under = [] }: RowName
): string {
  const area = rect('touch', { y, width: GUTTER - 5, height }, { hold: name });
  const middle = y + (height - under.length * LINE_H) / 2;
  const lines = under.map((text, i) =>
    words('axis-number', GUTTER / 2, middle + 24 + i * LINE_H, text, { size: 'xs', anchor: 'middle' })
  );
  return iconAt(icon, GUTTER / 2, middle, 'md', { verdict }) + lines.join('') + area;
}

interface ChartStyle {
  readonly label: string;
  /** Drawn above the time line. */
  readonly over?: string;
  /** Has no time line and does not scrub. */
  readonly still?: boolean;
}
/** A drawing over the hours of the day. */
export function chart(w: number, h: number, draw: (hours: Hours) => string, style: ChartStyle): string {
  const { label, over = '', still = false } = style;
  const hours = hoursOn(w);
  const sheet = { width: w, height: h, label };
  if (still) return drawing('chart', sheet, draw(hours) + over);
  const { wide } = hours;
  const x = hours.at(hourOf(S.t));
  const art =
    rect('time-band', { x: x - wide / 2, width: wide, height: h }) +
    draw(hours) +
    path('time-line', `M${f(x)} 0V${h}`) +
    over;
  return drawing('chart', sheet, art, { slide: `chart:${w}`, gutter: String(GUTTER) });
}
/** The hours below a chart, for a wide screen, where the time bar is elsewhere. */
export function hourScale(w: number): string {
  const { at } = hoursOn(w);
  const now = barHour(S.t);
  const number = (hour: number): string => {
    const x = at(hour);
    const isNow = hour === now;
    const chip = isNow ? rect('time-chip', { x: x - 14, y: 4, width: 28, height: 19, round: 6 }) : '';
    return chip + words('hour-number', x, 18.5, String(hour), { size: 'sm', anchor: 'middle', now: isNow });
  };
  const sheet = { width: w, height: SCALE_H, label: 'Hours' };
  return drawing('chart', sheet, dayHours().map(number).join(''), { slide: `chart:${w}` });
}

/* ---- lines ---- */
type Values = readonly (number | null)[];
type KnownHours = Run<number | null>;
/** Neighbouring hours with a value. */
const knownIn = (values: Values): readonly KnownHours[] =>
  runsOf(values, value => value === null).filter(({ first }) => first !== null);
const pointsOf = ({ from, to }: KnownHours, values: Values, { nth }: Hours, y: (value: number) => number) =>
  values.slice(from, to + 1).map((value, i): shapes.Pt => [nth(from + i), y(value!)]);
/** A line through one value per hour. It has gaps where hours are missing. */
export const hourLine = (values: Values, hours: Hours, y: (value: number) => number): string =>
  knownIn(values)
    .map(run => shapes.polyline(pointsOf(run, values, hours, y)))
    .join('');
/** The area between two of these lines, with missing values at the same hours. */
export const hourBand = (low: Values, high: Values, hours: Hours, y: (value: number) => number): string =>
  knownIn(low)
    .map(run => [...pointsOf(run, high, hours, y), ...pointsOf(run, low, hours, y).reverse()])
    .map(edge => `${shapes.polyline(edge)}Z`)
    .join('');

/** The scale of a chart of wind reaches at least this speed, m/s. */
const LEAST_WIND = 8;
/** The top of a scale of wind, m/s: with room above the limit and above the strongest wind. */
export const windScale = (limit: number, speeds: readonly (number | null)[]): number =>
  Math.max(LEAST_WIND, limit * 1.35, ...speeds.map(speed => speed ?? 0)) * 1.06;

/* ---- values beside the time line ---- */
interface PillStyle {
  readonly verdict: Verdict | undefined;
  /** Before the value: the name of a model. */
  readonly tag: string;
}
const plateOf = ({ verdict, tag }: PillStyle): shapes.PlateLook => ({
  verdict: isWarning(verdict) ? verdict : null,
  lead: 5 + shapes.widthOf(tag, 'xs')
});
export const pillWidth = (text: string, style: PillStyle): number => shapes.plateWidth(text, plateOf(style));
/** A value on a plate, right (1) or left (-1) of `x`. */
export function pill(x: number, y: number, side: 1 | -1, text: string, style: PillStyle): string {
  const look = plateOf(style);
  const left = side > 0 ? x + 6 : x - 6 - shapes.plateWidth(text, look);
  return (
    shapes.plate(left, y + 5, text, look) +
    words('on-plate label', left + shapes.ROOM, y + 4.5, style.tag, { size: 'xs', verdict: look.verdict })
  );
}

/* ---- scrubbing on a chart ---- */
/** The day and hour at a position on a chart, 0 to 1. */
const hourUnder = (x: number, w: number): number => hourAtOffset((x * w - GUTTER) / hoursOn(w).wide);
const pick = ({ x, arg }: Touch): void => scrubTo(dayOf(S.t), hourUnder(x, Number(arg)));
const scrub: Slider = {
  sideways: true,
  start(touch) {
    startScrub();
    pick(touch);
  },
  move: pick,
  end: endScrub
};
slider('chart', scrub);
/** Rows that are buttons. */
slider('chart-buttons', { ...scrub, pullOnly: true });
