/** The coloured head of a pane with the verdict, the name and the actions, and the head of a full page. */
import type { ComponentChildren } from 'preact';
import { callText, isWarning, REASONS, VERDICTS, type Settled } from '@av/pilot';
import { rises } from '@av/sky';
import { emsOf } from '@av/sky/svg';
import type { IconName } from '@av/tokens/icons';
import { Chevrons, Icon, Mark, type MarkKind } from '@av/ui';
import { markOf } from '../core/assessment.ts';
import { S } from '../core/state.ts';
import { nameOfPage } from './panes.ts';

interface HeadProps {
  /** Sets the colour: `plain` without a verdict, `plan` for lines the pilot draws. */
  readonly tone: MarkKind | 'plain' | 'plan';
  readonly soft?: boolean;
  /** The name of what is open. */
  readonly title?: string;
  /** In place of the title: a field or buttons. */
  readonly tools?: ComponentChildren;
  readonly sub?: string | undefined;
  /** The reason of the verdict. It takes the place of `sub` while labels are shown. */
  readonly why?: string;
  /** The verdict in words, if the mark does not say all of it. */
  readonly text?: string | undefined;
  /** Command of the title, and its label if the title does not say what it is. */
  readonly act?: string | undefined;
  readonly name?: string;
  /** The sign after the title: the climb rate, else the reason of the verdict. */
  readonly climb?: number | null;
  readonly sign?: IconName | null;
  readonly children?: ComponentChildren;
}

/** Colour, sign and words of a verdict. */
export const judged = (call: Settled): Pick<HeadProps, 'tone' | 'soft' | 'sign' | 'text' | 'why'> => ({
  tone: markOf(call),
  soft: call.soft,
  sign: isWarning(call.verdict) && call.reason ? REASONS[call.reason].icon : null,
  text: callText(call),
  why: call.reason ? REASONS[call.reason].name : ''
});

/** Width of the longest word, em. The stylesheet chooses the size of a name by it and by the width of the whole. */
const longestIn = (words: string): number => Math.max(...words.split(/[\s-]/).map(emsOf));

/** Marks in words. */
const MARKS: Readonly<Record<MarkKind, string>> = { ...VERDICTS, none: 'Nothing', wait: 'Loading' };

export function Head({ tone, soft = false, title, tools, climb, sign, children, ...rest }: HeadProps) {
  const { act, name = title } = rest;
  const sub = (S.words && rest.why) || rest.sub;
  const kind = tone === 'plain' || tone === 'plan' ? null : tone;
  const verdictLabel = kind && (rest.text ?? MARKS[kind]);
  const inside = (
    <>
      {tools}
      {title && (
        <div class="named">
          <h1 style={{ '--ems': emsOf(title), '--longest': longestIn(title) }}>{title}</h1>
          {sub && <small>{sub}</small>}
        </div>
      )}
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
  /** In place of the name of the page, and buttons after it. */
  readonly tabs?: ComponentChildren;
  readonly children?: ComponentChildren;
}
export const PageHead = ({ tabs, children }: PageHeadProps) => (
  <header class="page-head">
    <button class="icon-button" data-act="shut" aria-label="Back">
      <Icon id="back" size="lg" bold />
    </button>
    {tabs ?? <h1>{S.full && nameOfPage(S.full)}</h1>}
    {children}
  </header>
);
