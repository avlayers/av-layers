/** The head of a pane with the verdict, the name and the actions, and the head of a full page. */
import type { ComponentChildren } from 'preact';
import { callText, isWarning, nameOf, REASONS, VERDICTS, type Settled } from '@av/pilot';
import { emsOf } from '@av/sky/svg';
import { isWide, markOf, reasonWithValue, S, type Command } from '@av/state/view';
import { Icon, IconButton, Mark, Sign, type MarkKind } from '@av/ui';
import { nameOfPage } from './panes.ts';

interface HeadProps {
  /** The mark of the verdict, if there is one. */
  readonly mark?: MarkKind;
  readonly soft?: boolean;
  /** The name of what is open. */
  readonly title?: string;
  /** In place of the title: a field or buttons. */
  readonly tools?: ComponentChildren;
  /** The line below the title, after the sign for the reason of the verdict. */
  readonly sub?: ComponentChildren;
  readonly why?: Why | null;
  /** The verdict in words, if the mark does not say all of it. */
  readonly text?: string | undefined;
  /** Command of the title, and its label if the title does not say what it is. */
  readonly act?: Command | undefined;
  /** Whether the pages that the title opens are open, if it opens pages. */
  readonly expanded?: boolean | undefined;
  readonly name?: string;
  /** Said after the verdict, if the title button hides what is under the title. */
  readonly more?: string;
  readonly children?: ComponentChildren;
}
/** The reason of a verdict, as a sign. */
type Why = Parameters<typeof Sign>[0];
/** A verdict with its reason, which can have another name than usual. */
export const judged = (call: Settled, own?: string): Pick<HeadProps, 'mark' | 'soft' | 'text' | 'why'> => {
  const name = own ?? nameOf(call.reason);
  return {
    mark: markOf(call),
    soft: call.soft,
    text: callText(call, name),
    why: call.reason && {
      icon: REASONS[call.reason].icon,
      name,
      more: own ?? reasonWithValue(call),
      verdict: isWarning(call.verdict) ? call.verdict : undefined
    }
  };
};

/** Width of the longest word, em. The stylesheet chooses the size of a name by it and by the width of the whole. */
const longestIn = (words: string): number => Math.max(...words.split(/[\s-]/).map(emsOf));

/** Marks in words. */
const MARKS: Readonly<Record<MarkKind, string>> = { ...VERDICTS, wait: 'Loading' };

export function Head({ mark, soft = false, title, tools, sub, why, children, ...rest }: HeadProps) {
  const { act, expanded, name = title, more } = rest;
  const verdictLabel = mark && (rest.text ?? MARKS[mark]);
  const inside = (
    <>
      {tools}
      {title && (
        <div class="named">
          <h1 style={{ '--ems': emsOf(title), '--longest': longestIn(title) }}>{title}</h1>
          {(why || sub) && (
            <small>
              {why && <Sign {...why} />}
              {sub && <span>{sub}</span>}
            </small>
          )}
        </div>
      )}
    </>
  );
  /* in the wide layout the way out is here, on a phone it is over the map */
  const isColumn = isWide();
  const isBack = S.paneHistory.length > 0;
  return (
    <header class="head" tabIndex={-1}>
      {isColumn && isBack && <IconButton act="leave" icon="back" label="Back" word="" />}
      {mark && (
        <span data-hold={verdictLabel}>
          <Mark kind={mark} size="lg" soft={soft} {...(act ? {} : { label: verdictLabel! })} />
        </span>
      )}
      {act ? (
        <button
          class="title"
          data-act={act}
          aria-expanded={expanded}
          aria-label={[name, verdictLabel, more].filter(Boolean).join(', ')}
        >
          {inside}
        </button>
      ) : (
        <div class="title">{inside}</div>
      )}
      {children}
      {isColumn && !isBack && <IconButton act="close" icon="close" label="Close" />}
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

/** A time marked with `≈` on screen and read as "about" by screen readers when rough. */
export const RoughTime = ({ text, rough }: { readonly text: string; readonly rough: boolean }) =>
  rough ? (
    <>
      <span aria-hidden="true">≈</span>
      <span class="sr-only">about </span>
      {text}
    </>
  ) : (
    <>{text}</>
  );
