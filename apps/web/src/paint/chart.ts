/**
 * What the charts of a launch, a route and the live page share. They all lie on the same scale of hours as the bar of time, so none needs an
 * axis and the orange line runs through every one. Numbers stand beside that line and only turn amber or red over a limit.
 */
import { warns, type Call, type CheckId, type Verdict } from '@av/pilot';
import { clamp, f } from '@av/sky/math';
import { light } from '@av/tokens';
import type { IconName } from '@av/tokens/icons';
import { iconAt } from '@av/ui';
import { shownHour, stopPlay, toward } from '../core/clockwork.ts';
import { render } from '../core/frames.ts';
import { S } from '../core/state.ts';
import { dayOf, FIRST_HOUR, heldToDay, hourOf, HOURS } from '../core/time.ts';
import { slider, type Touch } from '../core/touch.ts';
import { EDGE, GUTTER, INK, PAPER, SOFT, text, TIME } from './text.ts';

export { EDGE, GUTTER };
export const LINE = 'fill="none" stroke-linecap="round" stroke-linejoin="round"';
export const BAR = 'var(--wm-bar)';
export const BAR_STRONG = 'var(--wm-bar-strong)';

/** Where the hours lie on a chart `w` wide: the width of one, and the middle of one. */
export interface Hours {
  readonly wide: number;
  at(hour: number): number;
}
export function hoursOn(w: number): Hours {
  const wide = (w - GUTTER - EDGE) / HOURS.length;
  return { wide, at: hour => GUTTER + (hour - FIRST_HOUR + 0.5) * wide };
}
/** The hour under the orange line: its index, where it is, and on which side numbers fit. */
export function nowOn(w: number): { readonly i: number; readonly x: number; readonly side: 1 | -1 } {
  const i = clamp(Math.round(hourOf(S.t)) - FIRST_HOUR, 0, HOURS.length - 1);
  return { i, x: hoursOn(w).at(HOURS[i]!), side: i > 7 ? -1 : 1 };
}

/* ---- verdicts ---- */
/** When several checks share a row the worst speaks for them, and one that nobody could make before one that is fine. */
const WORST: readonly Verdict[] = ['no', 'care', 'unknown', 'ok'];
export function checkOf({ checks }: Call, ids: readonly CheckId[]): Verdict | undefined {
  const own = checks.filter(({ id }) => ids.includes(id));
  return WORST.find(verdict => own.some(check => check.verdict === verdict));
}
const FILLS: Readonly<Partial<Record<Verdict, string>>> = { no: light.no, care: light.care };
export const verdictFill = (verdict: Verdict | undefined): string => (verdict && FILLS[verdict]) ?? BAR;
const SIGNS: Readonly<Partial<Record<Verdict, string>>> = { no: 'var(--wm-no-text)', care: 'var(--wm-care-text)' };
/** Letters on a pill of each colour. */
const LETTERS: Readonly<Partial<Record<Verdict, string>>> = { no: '#fff', care: light.ink };

/* ---- lines and signs ---- */
/** The pilot's own limit, dotted across a chart. */
export const limitLine = (y: number, w: number): string =>
  `<path d="M${GUTTER} ${f(y)}H${w - EDGE}" stroke="${INK}" stroke-width="1.600" stroke-dasharray="2 4" stroke-linecap="round"/>`;
export const rule = (y: number, w: number): string =>
  `<path d="M${GUTTER} ${f(y)}H${w - EDGE}" stroke="var(--wm-line)"/>`;
/** The name of a row, for a finger that waits on its sign. */
export const named = (y: number, h: number, name: string, act = ''): string =>
  `<rect x="0" y="${f(y)}" width="${GUTTER - 5}" height="${f(h)}" fill="#fff" fill-opacity="0" data-hold="${name}"${act ? ` data-act="${act}" class="tap"` : ''}/>`;
/** The sign left of a row. Hold it to read what the row is. */
export const sign = (icon: IconName, y: number, h: number, name: string, verdict?: Verdict, act = ''): string =>
  iconAt(icon, 11, y + h / 2 - 11, 22, (verdict && SIGNS[verdict]) ?? INK, 2.1) + named(y, h, name, act);

interface ChartStyle {
  /** Lies on top of the orange line. */
  readonly over?: string;
  /** Has nothing to do with the hour: no orange line, and a finger does not move the time. */
  readonly still?: boolean;
}
/** One drawing over the hours. */
export function chart(
  w: number,
  h: number,
  say: string,
  draw: (hours: Hours) => string,
  { over = '', still = false }: ChartStyle = {}
): string {
  const hours = hoursOn(w);
  const { wide } = hours;
  const x = hours.at(hourOf(S.t));
  const open = `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${say}"`;
  if (still) return `${open}>${draw(hours)}${over}</svg>`;
  return (
    `${open} data-slide="chart:${w}" data-gutter="${GUTTER}">` +
    `<rect x="${f(x - wide / 2)}" width="${f(wide)}" height="${h}" fill="${TIME}" fill-opacity=".13"/>` +
    draw(hours) +
    `<path d="M${f(x)} 0V${h}" stroke="${TIME}" stroke-width="2"/>${over}</svg>`
  );
}
/** The hours under a chart, for a big screen: there the bar of time stands elsewhere. */
export function axis(w: number): string {
  const { at } = hoursOn(w);
  const now = Math.round(hourOf(S.t));
  const number = (hour: number): string => {
    const x = at(hour);
    const isNow = hour === now;
    const mark = `<rect x="${f(x - 14)}" y="4" width="28" height="19" rx="6.500" fill="${TIME}"/>`;
    const style = isNow ? { weight: 800, color: 'var(--wm-on-time)' } : { weight: 640, color: SOFT };
    return (isNow ? mark : '') + text(x, 18.5, String(hour), { size: 13.5, align: 'middle', ...style });
  };
  return `<svg class="axis" data-slide="chart:${w}" viewBox="0 0 ${w} 27" width="${w}" height="27" role="img" aria-label="Hours">${HOURS.map(number).join('')}</svg>`;
}

/* ---- numbers beside the orange line ---- */
interface PillStyle {
  readonly verdict?: Verdict | undefined;
  /** Stands after the number, smaller: a gust. */
  readonly small?: string;
  /** Stands before it, paler: a grid size. */
  readonly tag?: string;
  readonly icon?: IconName;
}
/** Width of a letter of the number, and of the smaller ones, px. */
const LETTER = 8.3;
const SMALL_LETTER = 6.7;
const ICON = 17;
/** Room before the number for its sign or its tag. */
const leadOf = ({ icon, tag }: PillStyle): number => {
  if (icon) return ICON;
  return tag ? 5 + tag.length * SMALL_LETTER : 0;
};
export const pillWidth = (words: string, style: PillStyle = {}): number =>
  14 + leadOf(style) + words.length * LETTER + (style.small ? style.small.length * SMALL_LETTER + 5 : 0);
export function pill(x: number, y: number, side: 1 | -1, words: string, style: PillStyle = {}): string {
  const { verdict, small, tag, icon } = style;
  const isMarked = warns(verdict);
  const ink = (verdict && LETTERS[verdict]) ?? INK;
  const soft = isMarked ? ink : SOFT;
  const lead = leadOf(style);
  const wide = pillWidth(words, style);
  const left = side > 0 ? x + 6 : x - 6 - wide;
  return (
    `<rect x="${f(left)}" y="${f(y - 10.5)}" width="${f(wide)}" height="21" rx="10.500" fill="${isMarked ? verdictFill(verdict) : PAPER}" stroke="${isMarked ? 'none' : 'var(--wm-line)'}" stroke-width="1.200"/>` +
    (tag ? text(left + 7, y + 4.5, tag, { size: 12, color: soft }) : '') +
    (icon ? iconAt(icon, left + 6, y - 7.5, 15, verdict === 'ok' ? 'var(--wm-ok-text)' : ink, 3) : '') +
    text(left + 7 + lead, y + 5, words, { size: 14.5, weight: 780, color: ink }) +
    (small ? text(left + 10 + lead + words.length * LETTER, y + 4.8, small, { size: 12, color: soft }) : '')
  );
}

/* ---- a finger anywhere on a chart picks the hour under it ---- */
/** The time under a place on a chart, between hours and as the hour it means. */
export function timeUnder(x: number, w: number): { readonly between: number; readonly whole: number } {
  const hour = (x * w - GUTTER) / hoursOn(w).wide;
  const midnight = dayOf(S.t) * 24;
  /* a route starts at any quarter of an hour */
  const picked = S.pane === 'route' ? Math.round((hour - 0.5) * 4) / 4 : Math.floor(hour);
  return {
    between: midnight + heldToDay(FIRST_HOUR + hour - 0.5),
    whole: midnight + heldToDay(FIRST_HOUR + picked)
  };
}
export function turnTo({ between, whole }: ReturnType<typeof timeUnder>): void {
  toward(between, dayOf(S.t) * 24 + shownHour());
  if (whole === S.t) return;
  S.t = whole;
  render();
}
/** A finger takes the time, and gives it back. */
export function startScrub(): void {
  stopPlay();
  S.scrub = true;
}
export function endScrub(): void {
  S.scrub = false;
  toward(S.t);
  render();
}
const pick = ({ x, arg }: Touch): void => turnTo(timeUnder(x, Number(arg)));
slider('chart', {
  sideways: true,
  start(touch) {
    startScrub();
    pick(touch);
  },
  move: pick,
  end: endScrub
});
