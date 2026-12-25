/** The coloured head of a pane with the verdict, the name and the actions, and the head of a full page. */
import type { ComponentChildren } from 'preact';
import { callText, isWarning, REASONS, VERDICTS, type Settled } from '@av/pilot';
import { rises } from '@av/sky';
import type { IconName } from '@av/tokens/icons';
import { Chevrons, Icon, Mark, type MarkKind } from '@av/ui';
import { markOf } from '../core/assessment.ts';
import { paneWidth } from '../core/size.ts';

interface HeadProps {
  /** Sets the colour: `plain` without a verdict, `plan` for lines the pilot draws. */
  readonly tone: MarkKind | 'plain' | 'plan';
  readonly soft?: boolean;
  readonly title: ComponentChildren;
  /** The title as text, to choose its size. `isCrowded`: there is more than buttons beside it. */
  readonly words?: string;
  readonly isCrowded?: boolean;
  readonly sub?: string | undefined;
  /** The verdict in words, if the mark does not say all of it. */
  readonly text?: string | undefined;
  /** Command and label of the title. */
  readonly act?: string | undefined;
  readonly name?: string;
  /** The sign after the title: the climb rate, else the reason of the verdict. */
  readonly climb?: number | null;
  readonly sign?: IconName | null;
  readonly children?: ComponentChildren;
}

/** Colour, sign and words of a verdict. */
export const judged = (call: Settled): Pick<HeadProps, 'tone' | 'soft' | 'sign' | 'text'> => ({
  tone: markOf(call),
  soft: call.soft,
  sign: isWarning(call.verdict) && call.reason ? REASONS[call.reason].icon : null,
  text: callText(call)
});

/** Narrower panes have room for fewer letters, px. */
const NARROW = 376;
const NARROWEST = 350;
/** Letters that fit in full size, and the longest word that fits in the next smaller size. */
const lettersThatFit = (): number => (paneWidth() < NARROW ? 8 : 10);
const longestWord = (): number => (paneWidth() < NARROWEST ? 9 : 11);
/** Letters fewer in a crowded head. */
const CROWD = 2;
function sizeOf(words: string, isCrowded: boolean): 'sm' | 'xs' | undefined {
  const taken = isCrowded ? CROWD : 0;
  if (words.length <= lettersThatFit() - taken) return undefined;
  return words.split(' ').some(word => word.length > longestWord() - taken) ? 'xs' : 'sm';
}

/** Marks in words. */
const MARKS: Readonly<Record<MarkKind, string>> = { ...VERDICTS, none: 'Nothing', wait: 'Loading' };

export function Head({ tone, soft = false, title, words = '', climb, sign, children, ...rest }: HeadProps) {
  const { sub, act, name, isCrowded = false } = rest;
  const kind = tone === 'plain' || tone === 'plan' ? null : tone;
  const verdictLabel = kind && (rest.text ?? MARKS[kind]);
  const inside = (
    <>
      <h1 data-size={sizeOf(words, isCrowded)}>
        {title}
        {sub && <small>{sub}</small>}
      </h1>
      {rises(climb) ? <Chevrons climb={climb} /> : sign && <Icon id={sign} size="lg" />}
    </>
  );
  return (
    <header class="head" data-tone={tone === 'wait' ? 'unknown' : tone} data-soft={soft ? '' : undefined} tabIndex={-1}>
      {kind && <Mark kind={kind} size="lg" soft={soft} inverse={!soft} {...(act ? {} : { label: verdictLabel! })} />}
      {act ? (
        <button class="title" data-act={act} aria-label={[name, verdictLabel].filter(Boolean).join(', ')}>
          {inside}
        </button>
      ) : (
        <div class="title">{inside}</div>
      )}
      {children}
    </header>
  );
}

interface PageHeadProps {
  readonly title?: string;
  readonly children?: ComponentChildren;
}
export const PageHead = ({ title, children }: PageHeadProps) => (
  <header class="page-head">
    <button class="icon-button" data-act="shut" aria-label="Back">
      <Icon id="back" size="lg" bold />
    </button>
    {title !== undefined && <h1>{title}</h1>}
    {children}
  </header>
);
