/** The frame of every shared picture: a head with the verdict, the content, and a foot with the forecast it is from. */
import type { Run } from '@av/feed';
import type { Verdict } from '@av/pilot';
import { clipShape, drawing, group, placed, rect, words } from '@av/sky/svg';
import { typeScale, type TypeSize } from '@av/tokens';
import { markSvg } from '@av/ui';
import { clockNow, dayLabel } from '../../core/clock.ts';
import { feed } from '../../core/feed.ts';
import { format } from '../../core/format.ts';
import { dayOf, hourOf } from '../../core/time.ts';

export const SHOT_W = 362;
/** Free space at both sides, px. */
export const INSET = 10;
export const FOOT_H = 44;
export interface Shot {
  readonly svg: string;
  readonly h: number;
  /** The picture in words, for screen readers and for the message that goes with it. */
  readonly text: string;
}

/* ---- head ---- */
interface HeadText {
  readonly verdict: Verdict;
  /** A check was not possible. */
  readonly soft?: boolean;
  readonly title: string;
  readonly line: string;
  readonly place?: string;
  readonly time?: string;
}
const HEAD_H = 70;
const HEAD_LONG = 86;
/** The mark of a verdict in half of its largest size, px. */
const MARK = 46;
/** Left edge and width of the text, px. */
const LEFT = 68;
const ROOM = SHOT_W - 80;
/** Mean width of a letter as a share of the type size. */
const LETTER = 0.5;
/** A longer name does not fit beside the verdict, px. */
const LONG_NAME = 110;
const MOST_TITLE = 22;
const widthOf = (text: string): number => text.length * typeScale.md * LETTER;
const cut = (text: string, most: number): string =>
  text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text;
/** A long name has a line of its own. */
export function headHeight({ line, place = '', time = '' }: HeadText): number {
  const beside = Math.max(widthOf(place), widthOf(time));
  return widthOf(place) > LONG_NAME || widthOf(line) + beside > ROOM ? HEAD_LONG : HEAD_H;
}
export function head(content: HeadText): string {
  const { verdict, soft = false, title, line, place = '', time = '' } = content;
  const h = headHeight(content);
  const most = Math.floor(ROOM / (typeScale.md * LETTER));
  const left = (y: number, text: string, size: TypeSize, strong: boolean): string =>
    words('shot-text', LEFT, y, text, { size, verdict, soft, strong });
  const right = (y: number, text: string, strong: boolean): string =>
    text && words('shot-text', SHOT_W - 12, y, text, { size: 'md', anchor: 'end', verdict, soft, strong });
  const where =
    h === HEAD_LONG
      ? right(32, time, false) + left(73, cut(place, most), 'md', true)
      : right(32, place, true) + right(53, time, false);
  const mark = placed({ x: 12, y: (h - MARK) / 2, scale: 0.5 }, markSvg(verdict, 'xl', { soft, inverse: !soft }));
  return (
    rect('shot-head', { width: SHOT_W, height: h }, { verdict, soft }) +
    mark +
    left(32, cut(title, MOST_TITLE), '2xl', true) +
    left(53, cut(line, most), 'md', false) +
    (place ? where : '')
  );
}

/* ---- foot ---- */
const FOOT_LINE = 18;
/** The limits, the forecast and its time: a shared picture may be opened days later. */
export function foot(y: number, limits: string, run: Run | null): string {
  const text = (x: number, down: number, content: string, anchor?: 'end'): string =>
    words('label', x, y + down, content, { size: 'sm', anchor });
  return (
    text(INSET, 0, limits) +
    (feed().invented ? text(SHOT_W - INSET, 0, 'Sample', 'end') : '') +
    text(INSET, FOOT_LINE, run ? `${run.name} forecast of ${stamp(clockNow().t(run.cycle))}` : '') +
    text(SHOT_W - INSET, FOOT_LINE, 'windmark.app', 'end')
  );
}
export function card(content: string, h: number, text: string): Shot {
  const sheet = { width: SHOT_W, height: h };
  const art =
    clipShape('shot-clip', rect('', { ...sheet, round: 14 })) +
    group('', rect('plate', sheet) + content, { clip: 'shot-clip' });
  return { svg: drawing('shot-art', { ...sheet, label: text }, art, { look: 'light' }), h, text };
}
/** `Sat 27, 13:00` */
export function stamp(t: number): string {
  const { short, number } = dayLabel(dayOf(t));
  return `${short} ${number}, ${format().clock(hourOf(t))}`;
}
