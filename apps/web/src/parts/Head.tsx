/** The coloured line on top of a pane: the call, the name, and what you can do with it. And the head of a page that covers everything. */
import type { ComponentChildren } from 'preact';
import { liftInk, RULES } from '@av/sky';
import type { IconName } from '@av/tokens/icons';
import { Chevrons, Icon, Mark, type MarkKind } from '@av/ui';
import { paneWidth } from '../core/size.ts';
import { isDark } from '../core/state.ts';

interface HeadProps {
  /** Colours the head; `plain` where there is nothing to judge, `plan` for things the pilot draws. */
  readonly tone: MarkKind | 'plain' | 'plan';
  readonly soft?: boolean;
  readonly title: ComponentChildren;
  /** The words of the title, so a long name gets smaller letters. */
  readonly words?: string;
  readonly sub?: string | undefined;
  /** What a tap on the title does, and its name. */
  readonly act?: string;
  readonly name?: string;
  /** The sign behind the title: how strong the climbs are, else why it is not green. */
  readonly climb?: number | null;
  readonly sign?: IconName | null;
  readonly children?: ComponentChildren;
}

/** Panes narrower than these hold fewer letters, px. */
const NARROW = 376;
const NARROWEST = 350;
/** Letters that fit in full size, and the longest word that fits in the size below. */
const lettersThatFit = (): number => (paneWidth() < NARROW ? 8 : 10);
const longestWord = (): number => (paneWidth() < NARROWEST ? 9 : 11);
function sizeOf(words: string): 'sm' | 'xs' | undefined {
  if (words.length <= lettersThatFit()) return undefined;
  return words.split(' ').some(word => word.length > longestWord()) ? 'xs' : 'sm';
}

export function Head({ tone, soft = false, title, words = '', sub, act, name, climb, sign, children }: HeadProps) {
  const isJudged = tone !== 'plain' && tone !== 'plan';
  const isPale = soft && tone !== 'no';
  const inside = (
    <>
      <h1 data-size={sizeOf(words)}>
        {title}
        {sub && <small>{sub}</small>}
      </h1>
      {climb != null && climb >= RULES.climbMin ? (
        <Chevrons climb={climb} size={22} color={isPale ? liftInk(climb, isDark()) : 'currentColor'} />
      ) : (
        sign && <Icon id={sign} size={25} weight={2.2} />
      )}
    </>
  );
  return (
    <header class="head" data-tone={tone === 'wait' ? 'unknown' : tone} data-soft={isPale ? '' : undefined}>
      {isJudged && <Mark kind={tone} size={33} soft={isPale} inverse={!isPale} />}
      {act ? (
        <button class="title" data-act={act} aria-label={name}>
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
      <Icon id="back" size={26} weight={2.6} />
    </button>
    {title !== undefined && <h1>{title}</h1>}
    {children}
  </header>
);
