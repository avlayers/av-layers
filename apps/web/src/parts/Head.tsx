/** The head of a pane with the verdict, the name and the actions, and the head of a full page. */
import type { ComponentChildren } from 'preact';
import { callText, isWarning, nameOf, REASONS, VERDICTS, type Settled, type Verdict } from '@av/pilot';
import { emsOf } from '@av/sky/svg';
import type { IconName } from '@av/tokens/icons';
import { Icon, IconButton, Mark, type MarkKind } from '@av/ui';
import { markOf } from '../core/assessment.ts';
import { hasBelow } from '../core/navigation.ts';
import { isWide } from '../core/size.ts';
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
  /** The line below the title. The reason of a verdict takes its place. */
  readonly sub?: string | undefined;
  readonly why?: Why | null;
  /** The verdict in words, if the mark does not say all of it. */
  readonly text?: string | undefined;
  /** Command of the title, and its label if the title does not say what it is. */
  readonly act?: string | undefined;
  readonly name?: string;
  readonly children?: ComponentChildren;
}
/** The reason of a verdict. */
interface Why {
  readonly icon: IconName;
  readonly name: string;
  /** Of a warning. */
  readonly verdict: Verdict | undefined;
}
/** A verdict with its reason, which can have another name than usual. */
export const judged = (
  call: Settled,
  name = nameOf(call.reason)
): Pick<HeadProps, 'mark' | 'soft' | 'text' | 'why'> => ({
  mark: markOf(call),
  soft: call.soft,
  text: callText(call, name),
  why: call.reason && {
    icon: REASONS[call.reason].icon,
    name,
    verdict: isWarning(call.verdict) ? call.verdict : undefined
  }
});

/** Width of the longest word, em. The stylesheet chooses the size of a name by it and by the width of the whole. */
const longestIn = (words: string): number => Math.max(...words.split(/[\s-]/).map(emsOf));

/** Marks in words. */
const MARKS: Readonly<Record<MarkKind, string>> = { ...VERDICTS, wait: 'Loading' };

const Reason = ({ icon, name, verdict }: Why) => (
  <small class="why" data-verdict={verdict} style={{ '--ems': emsOf(name) }}>
    <Icon id={icon} size="xs" />
    {name}
  </small>
);
export function Head({ mark, soft = false, title, tools, sub, why, children, ...rest }: HeadProps) {
  const { act, name = title } = rest;
  const verdictLabel = mark && (rest.text ?? MARKS[mark]);
  const inside = (
    <>
      {tools}
      {title && (
        <div class="named">
          <h1 style={{ '--ems': emsOf(title), '--longest': longestIn(title) }}>{title}</h1>
          {why ? <Reason {...why} /> : sub && <small>{sub}</small>}
        </div>
      )}
    </>
  );
  /* in the wide layout the way out is here, on a phone it is over the map */
  const isColumn = isWide() && !S.isLarge;
  const isBack = hasBelow();
  return (
    <header class="head" tabIndex={-1}>
      {isColumn && isBack && <IconButton act="leave" icon="back" label="Back" word="" />}
      {mark && <Mark kind={mark} size="lg" soft={soft} {...(act ? {} : { label: verdictLabel! })} />}
      {act ? (
        <button class="title" data-act={act} aria-label={[name, verdictLabel].filter(Boolean).join(', ')}>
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
