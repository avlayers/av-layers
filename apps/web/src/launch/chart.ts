/**
 * What the pages of a launch share. They all lie on the same scale of hours as the bar of time, so none needs an axis and the orange line
 * runs through every one. Numbers stand beside that line and only turn amber or red over a limit.
 */
import { f } from '@av/sky/math';
import { light } from '@av/tokens';
import type { IconName } from '@av/tokens/icons';
import type { CheckId, Call, Verdict } from '@av/pilot';
import { iconAt } from '@av/ui';
import { shownHour, stopPlay, toward } from '../core/clockwork.ts';
import { render } from '../core/run.ts';
import { S } from '../core/state.ts';
import { dayOf, FIRST_HOUR, heldToDay, hourOf, HOURS } from '../core/time.ts';
import { EDGE, GUTTER, INK, PAPER, SOFT, text, TIME } from '../paint/text.ts';
import { slider } from '../shell/sliders.ts';

export { EDGE, GUTTER };
export const LINE = 'fill="none" stroke-linecap="round" stroke-linejoin="round"';
/** The pilot's own limit, dotted across a chart. */
export const limitLine = (y: number, w: number): string =>
  `<path d="M${GUTTER} ${f(y)}H${w - EDGE}" stroke="${INK}" stroke-width="1.600" stroke-dasharray="2 4" stroke-linecap="round"/>`;
export const rule = (y: number, w: number): string =>
  `<path d="M${GUTTER} ${f(y)}H${w - EDGE}" stroke="var(--wm-line)"/>`;
export const BAR = 'var(--wm-bar)';
export const BAR_STRONG = 'var(--wm-bar-strong)';
export const verdictFill = (verdict: Verdict | undefined): string =>
  verdict === 'no' ? light.no : verdict === 'care' ? light.care : BAR;
export const isHot = (verdict: Verdict | undefined): boolean => verdict === 'no' || verdict === 'care';
export const checkOf = (call: Call, id: CheckId): Verdict | undefined =>
  call.checks.find(check => check.id === id)?.verdict;

/** The sign left of a row. Hold it to read what the row is. */
export const sign = (icon: IconName, y: number, h: number, name: string, verdict?: Verdict, act = ''): string =>
  iconAt(
    icon,
    11,
    y + h / 2 - 11,
    22,
    verdict === 'no' ? 'var(--wm-no-text)' : verdict === 'care' ? 'var(--wm-care-text)' : INK,
    2.1
  ) + named(y, h, name, act);
export const named = (y: number, h: number, name: string, act = ''): string =>
  `<rect x="0" y="${f(y)}" width="${GUTTER - 5}" height="${f(h)}" fill="#fff" fill-opacity="0" data-hold="${name}"${act ? ` data-act="${act}" class="tap"` : ''}/>`;

/** One drawing over the hours. `draw` gets the width of an hour and where the middle of an hour is. `over` lies on top of the orange line. */
export function chart(
  w: number,
  h: number,
  say: string,
  draw: (hour: number, at: (hour: number) => number) => string,
  over = '',
  still = false
): string {
  const hour = (w - GUTTER - EDGE) / HOURS.length;
  const at = (q: number) => GUTTER + (q - FIRST_HOUR + 0.5) * hour;
  const x = at(hourOf(S.t));
  return (
    `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${say}"${still ? '' : ` data-slide="chart:${w}" data-gutter="${GUTTER}"`}>` +
    (still ? '' : `<rect x="${f(x - hour / 2)}" width="${f(hour)}" height="${h}" fill="${TIME}" fill-opacity=".13"/>`) +
    draw(hour, at) +
    (still ? '' : `<path d="M${f(x)} 0V${h}" stroke="${TIME}" stroke-width="2"/>`) +
    `${over}</svg>`
  );
}
/** The hours under a chart, for a big screen: there the bar of time stands elsewhere. */
export function axis(w: number): string {
  const hour = (w - GUTTER - EDGE) / HOURS.length;
  const now = Math.round(hourOf(S.t));
  const hours = HOURS.map(h => {
    const x = GUTTER + (h - FIRST_HOUR + 0.5) * hour;
    const on = h === now;
    return (
      (on ? `<rect x="${f(x - 14)}" y="4" width="28" height="19" rx="6.500" fill="${TIME}"/>` : '') +
      text(x, 18.5, String(h), {
        size: 13.5,
        weight: on ? 800 : 640,
        color: on ? 'var(--wm-on-time)' : SOFT,
        align: 'middle'
      })
    );
  }).join('');
  return `<svg class="axis" data-slide="chart:${w}" viewBox="0 0 ${w} 27" width="${w}" height="27" role="img" aria-label="Hours">${hours}</svg>`;
}
/** The hour under the orange line: its index, where it is, and on which side numbers fit. */
export function nowOn(w: number): { readonly i: number; readonly x: number; readonly side: 1 | -1 } {
  const i = Math.max(0, Math.min(HOURS.length - 1, Math.round(hourOf(S.t)) - FIRST_HOUR));
  return { i, x: GUTTER + ((i + 0.5) * (w - GUTTER - EDGE)) / HOURS.length, side: i > 7 ? -1 : 1 };
}

interface PillStyle {
  readonly verdict?: Verdict | undefined;
  /** Stands after the number, smaller: a gust. */
  readonly small?: string;
  /** Stands before it, paler: a grid size. */
  readonly tag?: string;
  readonly icon?: IconName;
}
const widthOf = (words: string, { small = '', tag = '', icon }: PillStyle): readonly [lead: number, wide: number] => {
  const lead = icon ? 17 : tag ? 5 + tag.length * 6.7 : 0;
  return [lead, 14 + lead + words.length * 8.3 + (small ? small.length * 6.7 + 5 : 0)];
};
export const pillWidth = (words: string, style: PillStyle = {}): number => widthOf(words, style)[1];
/** A number beside the orange line. */
export function pill(x: number, y: number, side: 1 | -1, words: string, style: PillStyle = {}): string {
  const { verdict, small = '', tag = '', icon } = style;
  const hot = isHot(verdict);
  const ink = verdict === 'no' ? '#fff' : verdict === 'care' ? light.ink : INK;
  const [lead, wide] = widthOf(words, style);
  const x0 = side > 0 ? x + 6 : x - 6 - wide;
  return (
    `<rect x="${f(x0)}" y="${f(y - 10.5)}" width="${f(wide)}" height="21" rx="10.500" fill="${hot ? verdictFill(verdict) : PAPER}" stroke="${hot ? 'none' : 'var(--wm-line)'}" stroke-width="1.200"/>` +
    (tag ? text(x0 + 7, y + 4.5, tag, { size: 12, color: hot ? ink : SOFT }) : '') +
    (icon ? iconAt(icon, x0 + 6, y - 7.5, 15, verdict === 'ok' ? 'var(--wm-ok-text)' : ink, 3) : '') +
    text(x0 + 7 + lead, y + 5, words, { size: 14.5, weight: 780, color: ink }) +
    (small ? text(x0 + 10 + lead + words.length * 8.3, y + 4.8, small, { size: 12, color: hot ? ink : SOFT }) : '')
  );
}

/** A finger anywhere on a chart picks the hour under it. A route steps in quarters. */
function pick(x: number, w: number): void {
  const hours = ((x * w - GUTTER) / (w - GUTTER - EDGE)) * HOURS.length;
  const day = dayOf(S.t) * 24;
  const hour = heldToDay(
    S.pane === 'route' ? Math.round((hours - 0.5) * 4) / 4 + FIRST_HOUR : Math.floor(hours) + FIRST_HOUR
  );
  toward(day + heldToDay(FIRST_HOUR + hours - 0.5), day + shownHour());
  if (day + hour !== S.t) {
    S.t = day + hour;
    render();
  }
}
slider('chart', {
  sideways: true,
  start(touch) {
    stopPlay();
    S.scrub = true;
    pick(touch.x, Number(touch.arg));
  },
  move: touch => pick(touch.x, Number(touch.arg)),
  end() {
    S.scrub = false;
    toward(S.t);
    render();
  }
});
