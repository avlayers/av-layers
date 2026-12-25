/** The card every shared picture is laid on: a coloured head with the call in words, the drawings, and a foot that says where it comes from. */
import type { Run } from '@av/feed';
import type { Verdict } from '@av/pilot';
import { light } from '@av/tokens';
import { escapeText, markSvg } from '@av/ui';
import { S } from '../../core/state.ts';
import { dayOf, hourOf } from '../../core/time.ts';
import { clockNow, dayLabel, feed, U } from '../../core/world.ts';
import { text } from '../../paint/text.ts';

export const SHOT_W = 362;
/** Free left and right of a strip or a line of words, px. */
export const INSET = 10;
export const FOOT_H = 44;
export interface Shot {
  readonly svg: string;
  readonly h: number;
  /** What it shows, for screen readers and for the message it is sent with. */
  readonly words: string;
}

/** Another drawing at a place inside this one. */
export function inside(svg: string, x: number, y: number, w: number, h: number): string {
  const place = `x="${x}" y="${y}" width="${w}" height="${h}"`;
  return svg.replace(
    /^<svg\b([^>]*)>/,
    (_, own: string) => `<svg ${place}${own.replace(/ (?:width|height)="[^"]*"/g, '')}>`
  );
}
/** A picture for somebody else is drawn in the light look, whatever this phone wears. */
export function inLight<T>(draw: () => T): T {
  const { theme } = S;
  if (theme === 'slate') S.theme = 'stone';
  try {
    return draw();
  } finally {
    S.theme = theme;
  }
}

/* ---- the head ---- */
interface HeadWords {
  readonly verdict: Verdict;
  /** Something could not be checked. */
  readonly soft?: boolean;
  readonly title: string;
  readonly line: string;
  readonly place?: string;
  readonly time?: string;
}
interface Colours {
  readonly fill: string;
  readonly ink: string;
  readonly tint: string;
}
const COLOURS: Readonly<Record<Verdict, Colours>> = {
  ok: { fill: light.ok, ink: '#fff', tint: light['ok-tint'] },
  care: { fill: light.care, ink: light['on-care'], tint: light['care-tint'] },
  no: { fill: light.no, ink: '#fff', tint: light['no-tint'] },
  unknown: { fill: light.tile, ink: light.ink, tint: light.tile }
};
const HEAD_H = 70;
const HEAD_LONG = 86;
const MARK = 46;
/** Where words begin, right of the mark, and the room they have, px. */
const LEFT = 68;
const ROOM = SHOT_W - 80;
/** Pixels for a letter of the lines and of the place. */
const LETTER = { line: 6.6, place: 7.4 };
/** A name wider than this never fits beside the call, px. */
const LONG_NAME = 110;
const MOST_TITLE = 22;
const cut = (words: string, most: number): string =>
  words.length > most ? `${words.slice(0, most - 1).trimEnd()}…` : words;
/** A place with a long name gets a line of its own. */
export function headHeight({ line, place = '', time = '' }: HeadWords): number {
  const beside = Math.max(place.length, time.length);
  const isLong = place.length * LETTER.place > LONG_NAME || (line.length + beside) * LETTER.place > ROOM;
  return isLong ? HEAD_LONG : HEAD_H;
}
/** The call and why, and on the right the place and the time. */
export function head(words: HeadWords): string {
  const { verdict, soft = false, title, line, place = '', time = '' } = words;
  const { fill, ink, tint } = COLOURS[verdict];
  const isPale = soft && verdict !== 'no';
  const color = isPale ? light.ink : ink;
  const h = headHeight(words);
  const left = (y: number, said: string, size: number, weight: number): string =>
    text(LEFT, y, escapeText(said), { size, weight, color });
  const right = (y: number, said: string, weight: number): string =>
    said && text(SHOT_W - 12, y, escapeText(said), { size: 14, weight, color, align: 'end' });
  const ownLine = left(73, cut(place, Math.floor(ROOM / LETTER.place)), 14, 740);
  const where = h === HEAD_LONG ? right(32, time, 620) + ownLine : right(32, place, 740) + right(53, time, 620);
  return (
    `<rect width="${SHOT_W}" height="${h}" fill="${isPale ? tint : fill}"/>` +
    inside(markSvg(verdict, MARK, isPale, !isPale), 12, (h - MARK) / 2, MARK, MARK) +
    left(32, cut(title, MOST_TITLE), 21, 820) +
    left(53, cut(line, Math.floor(ROOM / LETTER.line)), 14, 620) +
    (place ? where : '')
  );
}

/* ---- the foot and the paper ---- */
const FOOT_LINE = 18;
/** What it was judged by, and which forecast it is: a picture is often looked at days later. */
export function foot(y: number, words: string, run: Run | null): string {
  const style = { size: 13, weight: 620 };
  const right = { ...style, align: 'end' } as const;
  const from = run ? `${run.name} forecast of ${stamp(clockNow().t(run.cycle))}` : '';
  return (
    text(INSET, y, words, style) +
    (feed().invented ? text(SHOT_W - INSET, y, 'Sample', right) : '') +
    text(INSET, y + FOOT_LINE, from, style) +
    text(SHOT_W - INSET, y + FOOT_LINE, 'windmark.app', right)
  );
}
export function card(body: string, h: number, words: string): Shot {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SHOT_W} ${h}" width="${SHOT_W}" height="${h}" font-family="Inter, system-ui, sans-serif" role="img" aria-label="${escapeText(words)}">` +
    `<defs><clipPath id="shot-clip"><rect width="${SHOT_W}" height="${h}" rx="14"/></clipPath></defs>` +
    `<g clip-path="url(#shot-clip)"><rect width="${SHOT_W}" height="${h}" fill="${light.paper}"/>${body}</g></svg>`;
  return { svg, h, words };
}
/** Sat 27, 13:00 */
export function stamp(t: number): string {
  const { short, number } = dayLabel(dayOf(t));
  return `${short} ${number}, ${U().clock(hourOf(t))}`;
}
