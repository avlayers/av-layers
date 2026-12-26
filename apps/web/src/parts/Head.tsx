/** The head of a pane with the verdict, the name and the actions, and the head of a full page. */
import type { ComponentChildren } from 'preact';
import { callText, isWarning, nameOf, REASONS, VERDICTS, type Settled } from '@av/pilot';
import { emsOf } from '@av/sky/svg';
import type { IconName } from '@av/tokens/icons';
import { Icon, Mark, type MarkKind } from '@av/ui';
import { markOf } from '../core/assessment.ts';
import { S } from '../core/state.ts';
import { nameOfPage } from './panes.ts';

interface HeadProps {
  /** The mark of the verdict, if there is one. */
  readonly mark?: MarkKind;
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
  /** The sign after the title: the reason of the verdict. */
  readonly sign?: IconName | null;
  readonly children?: ComponentChildren;
}

/** Mark, sign and words of a verdict. */
export const judged = (call: Settled): Pick<HeadProps, 'mark' | 'soft' | 'sign' | 'text' | 'why'> => ({
  mark: markOf(call),
  soft: call.soft,
  sign: isWarning(call.verdict) && call.reason ? REASONS[call.reason].icon : null,
  text: callText(call),
  why: nameOf(call.reason)
});

/** Width of the longest word, em. The stylesheet chooses the size of a name by it and by the width of the whole. */
const longestIn = (words: string): number => Math.max(...words.split(/[\s-]/).map(emsOf));

/** Marks in words. */
const MARKS: Readonly<Record<MarkKind, string>> = { ...VERDICTS, wait: 'Loading' };

export function Head({ mark, soft = false, title, tools, sign, children, ...rest }: HeadProps) {
  const { act, name = title } = rest;
  const sub = (S.words && rest.why) || rest.sub;
  const verdictLabel = mark && (rest.text ?? MARKS[mark]);
  const inside = (
    <>
      {tools}
      {title && (
        <div class="named">
          <h1 style={{ '--ems': emsOf(title), '--longest': longestIn(title) }}>{title}</h1>
          {sub && <small>{sub}</small>}
        </div>
      )}
      {sign && <Icon id={sign} size="lg" />}
    </>
  );
  return (
    <header class="head" tabIndex={-1}>
      {mark && <Mark kind={mark} size="lg" soft={soft} {...(act ? {} : { label: verdictLabel! })} />}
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
