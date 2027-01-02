/** The picture on the page of a shared link: a head with the place, the time and the verdict, and the launch at that hour. */
import { VERDICTS, type Spot, type Verdict } from '@av/pilot';
import {
  clipShape,
  drawingParts,
  drawingText,
  group,
  placed,
  rect,
  widthOf,
  words,
  type DrawingParts
} from '@av/sky/svg';
import { assess, timeText } from '@av/state';
import type { DrawnSize } from '@av/tokens';
import { markSvg } from '@av/ui';
import { picture } from '../paint/picture.ts';
import { placeName } from './text/launch.ts';
import { sentence, whyOf } from './text/sentence.ts';

export const SHOT_W = 362;
const PICTURE_H = 186;
interface HeadText {
  readonly place: string;
  readonly time: string;
  readonly verdict: Verdict;
  /** A check was not possible. */
  readonly soft: boolean;
  /** The reason of the verdict, '' without one. */
  readonly why: string;
}
const HEAD_H = 66;
const HEAD_LONG = 86;
/** The mark of a verdict in half of its largest size, px. */
const MARK = 46;
/** Left edge and width of the text, px. */
const LEFT = 68;
const ROOM = SHOT_W - 80;
/** Shortens a text that is too long for a line. */
function cut(text: string, size: DrawnSize): string {
  if (widthOf(text, size) <= ROOM) return text;
  let end = text.length - 1;
  while (widthOf(`${text.slice(0, end)}…`, size) > ROOM) end--;
  return `${text.slice(0, end).trimEnd()}…`;
}
/** Least space between the texts of a line, px. */
const APART = 14;
const isBeside = ({ place, time, verdict, why }: HeadText): boolean =>
  widthOf(place, 'xl') + widthOf(VERDICTS[verdict], 'md') + APART <= ROOM &&
  widthOf(time, 'md') + widthOf(why, 'md') + APART <= ROOM;
const headHeight = (content: HeadText): number => (isBeside(content) ? HEAD_H : HEAD_LONG);
interface Look {
  readonly verdict?: Verdict;
  readonly strong?: true;
}
/** The place and the time, and the verdict beside them, or below them where there is no room. */
function head(content: HeadText): string {
  const { place, time, verdict, soft, why } = content;
  const left = (y: number, text: string, size: DrawnSize, is: Look): string =>
    words('shot-text', LEFT, y, cut(text, size), { size, ...is });
  const right = (y: number, text: string, is: Look): string =>
    words('shot-text', SHOT_W - 12, y, text, { size: 'md', anchor: 'end', ...is });
  const mark = placed({ x: 12, y: (headHeight(content) - MARK) / 2, scale: 0.5 }, markSvg(verdict, 'xl', { soft }));
  const call = isBeside(content)
    ? right(30, VERDICTS[verdict], { verdict, strong: true }) + right(51, why, {})
    : left(73, `${VERDICTS[verdict]}: ${why}`, 'md', { verdict, strong: true });
  return mark + left(30, place, 'xl', { strong: true }) + left(51, time, 'md', {}) + call;
}
/** For a page with a time bar below it. */
export function launchCard(spot: Spot, t: number): DrawingParts {
  const now = assess(spot, t);
  const { call } = now;
  const place = placeName(spot);
  const time = timeText(t);
  const text = { place, time, verdict: call.verdict, soft: call.soft, why: whyOf({ call }) };
  const top = headHeight(text);
  const sheet = { width: SHOT_W, height: top + PICTURE_H };
  const hour = drawingText(picture(spot, t, now, { w: SHOT_W, h: PICTURE_H, id: 'shot', hasUnits: true }));
  const clipped =
    clipShape('shot-clip', rect('', { ...sheet, round: 14 })) +
    group('', rect('plate', sheet) + head(text) + placed({ y: top }, hour), { clip: 'shot-clip' });
  const label = sentence({ call, place, time, facts: [] });
  return drawingParts('', { ...sheet, label }, clipped, { look: 'light' });
}
