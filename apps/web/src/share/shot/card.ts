/** A shared picture: a head with the verdict, the drawings, and a foot with the limits and the forecast. */
import type { Run } from '@av/feed';
import { reasonText, VERDICTS, verdictText, type Settled, type Verdict } from '@av/pilot';
import { clipShape, drawing, group, placed, rect, widthOf, words } from '@av/sky/svg';
import type { DrawnSize } from '@av/tokens';
import { markSvg } from '@av/ui';
import { clockNow, timeText } from '../../core/clock.ts';
import { feed } from '../../core/feed.ts';

export const SHOT_W = 362;
/** Free space at both sides, px. */
export const INSET = 10;
export interface Shot {
  readonly svg: string;
  /** The picture in words, for screen readers and for the message that goes with it. */
  readonly text: string;
}

/* ---- head ---- */
interface HeadText {
  readonly place: string;
  readonly time: string;
  readonly verdict: Verdict;
  /** A check was not possible. */
  readonly soft: boolean;
  /** The reason of the verdict. */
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

/* ---- foot ---- */
const LINE = 18;
/** Space above the first line and below the last one, px. */
const FOOT_TOP = 18;
const FOOT_END = 8;
/** Breaks a text at its commas where it is too long for a line. */
const linesOf = (text: string): readonly string[] =>
  text.split(', ').reduce<readonly string[]>((lines, part) => {
    const last = lines.at(-1);
    const longer = `${last}, ${part}`;
    return last !== undefined && widthOf(longer, 'sm') < SHOT_W - INSET * 2
      ? [...lines.slice(0, -1), longer]
      : [...lines, part];
  }, []);
const footHeight = (facts: readonly string[]): number => FOOT_TOP + facts.length * LINE + FOOT_END;
/** The facts, then the forecast and its time: a shared picture may be opened days later. */
function foot(y: number, facts: readonly string[], run: ShotContent['run']): string {
  const label = (line: number, text: string, anchor?: 'end'): string =>
    words('label', anchor ? SHOT_W - INSET : INSET, y + FOOT_TOP + line * LINE, text, { size: 'sm', anchor });
  const source = run ? `${run.name} forecast of ${timeText(clockNow().t(run.cycle))}` : '';
  return (
    [...facts, source].map((text, i) => label(i, text)).join('') +
    (feed().invented ? label(0, 'Sample', 'end') : '') +
    label(facts.length, 'windmark.app', 'end')
  );
}

/* ---- the picture ---- */
interface ShotContent {
  readonly call: Settled;
  /** The reason of the verdict in words, if there is more to say than that of the call. */
  readonly why?: string;
  readonly place: string;
  readonly time: string;
  /** Drawings from the top down, each with its height, px. */
  readonly art: readonly (readonly [drawing: string, height: number])[];
  /** Sentences for the foot. Without any there is no foot. */
  readonly facts: readonly string[];
  readonly run?: Run | null;
}
export function shot(content: ShotContent): Shot {
  const { call, place, time, art, facts } = content;
  const { verdict, soft } = call;
  const why = content.why || reasonText(call);
  const text = { place, time, verdict, soft, why };
  let y = headHeight(text);
  let inside = head(text);
  for (const [drawn, height] of art) {
    inside += placed({ y }, drawn);
    y += height;
  }
  if (facts.length) {
    const lines = facts.flatMap(linesOf);
    inside += foot(y, lines, content.run);
    y += footHeight(lines);
  }
  const sheet = { width: SHOT_W, height: y };
  const clipped =
    clipShape('shot-clip', rect('', { ...sheet, round: 14 })) +
    group('', rect('plate', sheet) + inside, { clip: 'shot-clip' });
  const said = [`${place}, ${time}: ${verdictText(verdict, call.reason ? why : '')}`, ...facts].join('. ');
  return { svg: drawing('', { ...sheet, label: said }, clipped, { look: 'light' }), text: `${said}.` };
}
