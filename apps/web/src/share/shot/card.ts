/** A shared picture: a head with the verdict, the drawings, and a foot with the limits and the forecast. */
import type { Run } from '@av/feed';
import { reasonText, VERDICTS, verdictText, type Settled, type Verdict } from '@av/pilot';
import { clipShape, drawing, group, placed, rect, words } from '@av/sky/svg';
import { typeScale, type TypeSize } from '@av/tokens';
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
const MAX_TITLE = 22;
const widthOf = (text: string): number => text.length * typeScale.md * LETTER;
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
/** A long name has a line of its own. */
function headHeight({ line, place = '', time = '' }: HeadText): number {
  const beside = Math.max(widthOf(place), widthOf(time));
  return widthOf(place) > LONG_NAME || widthOf(line) + beside > ROOM ? HEAD_LONG : HEAD_H;
}
function head(content: HeadText): string {
  const { verdict, soft = false, title, line, place = '', time = '' } = content;
  const h = headHeight(content);
  const max = Math.floor(ROOM / (typeScale.md * LETTER));
  const left = (y: number, text: string, size: TypeSize, strong: boolean): string =>
    words('shot-text', LEFT, y, text, { size, verdict, soft, strong });
  const right = (y: number, text: string, strong: boolean): string =>
    text && words('shot-text', SHOT_W - 12, y, text, { size: 'md', anchor: 'end', verdict, soft, strong });
  const where =
    h === HEAD_LONG
      ? right(32, time, false) + left(73, cut(place, max), 'md', true)
      : right(32, place, true) + right(53, time, false);
  const mark = placed({ x: 12, y: (h - MARK) / 2, scale: 0.5 }, markSvg(verdict, 'xl', { soft, inverse: !soft }));
  return (
    rect('shot-head', { width: SHOT_W, height: h }, { verdict, soft }) +
    mark +
    left(32, cut(title, MAX_TITLE), '2xl', true) +
    left(53, cut(line, max), 'md', false) +
    (place ? where : '')
  );
}

/* ---- foot ---- */
const LINE = 18;
/** Space above the first line and below the last one, px. */
const FOOT_TOP = 18;
const FOOT_END = 8;
/** Letters in a line of the foot. */
const PER_LINE = Math.floor((SHOT_W - INSET * 2) / (typeScale.sm * LETTER));
/** Breaks a text at its commas where it is too long for a line. */
const linesOf = (text: string): readonly string[] =>
  text.split(', ').reduce<readonly string[]>((lines, part) => {
    const last = lines.at(-1);
    const longer = `${last}, ${part}`;
    return last !== undefined && longer.length < PER_LINE ? [...lines.slice(0, -1), longer] : [...lines, part];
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
  const why = content.why ?? reasonText(call);
  const text = { verdict, soft, title: VERDICTS[verdict], line: why, place, time };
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
