/** The coloured line on top of a pane: the call, the name, and what you can do with it. And the head of a page that covers everything. */
import type { ComponentChildren } from 'preact';
import { REASONS, sayCall, VERDICTS, warns, type Settled } from '@av/pilot';
import { liftInk, rises } from '@av/sky';
import type { IconName } from '@av/tokens/icons';
import { Chevrons, Icon, Mark, type MarkKind } from '@av/ui';
import { paneWidth } from '../core/size.ts';
import { isDark } from '../core/state.ts';
import { kindOf } from '../core/world.ts';

interface HeadProps {
  /** Colours the head; `plain` where there is nothing to judge, `plan` for things the pilot draws. */
  readonly tone: MarkKind | 'plain' | 'plan';
  readonly soft?: boolean;
  readonly title: ComponentChildren;
  /** The words of the title, so a long name gets smaller letters. `isCrowded`: more than buttons stand beside it. */
  readonly words?: string;
  readonly isCrowded?: boolean;
  readonly sub?: string | undefined;
  /** The call in words, where the mark alone does not say it all. */
  readonly say?: string | undefined;
  /** What a tap on the title does, and what the title is called then. */
  readonly act?: string | undefined;
  readonly name?: string;
  /** The sign behind the title: how strong the climbs are, else why it is not green. */
  readonly climb?: number | null;
  readonly sign?: IconName | null;
  readonly children?: ComponentChildren;
}

/** The head of something that is judged: its colour, the sign of what stands in the way, and both in words. */
export const judged = (said: Settled): Pick<HeadProps, 'tone' | 'soft' | 'sign' | 'say'> => ({
  tone: kindOf(said),
  soft: said.soft,
  sign: warns(said.verdict) && said.reason ? REASONS[said.reason].icon : null,
  say: sayCall(said)
});

/** Panes narrower than these hold fewer letters, px. */
const NARROW = 376;
const NARROWEST = 350;
/** Letters that fit in full size, and the longest word that fits in the size below. */
const lettersThatFit = (): number => (paneWidth() < NARROW ? 8 : 10);
const longestWord = (): number => (paneWidth() < NARROWEST ? 9 : 11);
/** Letters that what stands beside a crowded title takes from it. */
const CROWD = 2;
function sizeOf(words: string, isCrowded: boolean): 'sm' | 'xs' | undefined {
  const taken = isCrowded ? CROWD : 0;
  if (words.length <= lettersThatFit() - taken) return undefined;
  return words.split(' ').some(word => word.length > longestWord() - taken) ? 'xs' : 'sm';
}

/** What a mark says by itself. */
const MARKS: Readonly<Record<MarkKind, string>> = { ...VERDICTS, none: 'Nothing', wait: 'Loading' };

export function Head({ tone, soft = false, title, words = '', climb, sign, children, ...rest }: HeadProps) {
  const { sub, act, name, isCrowded = false } = rest;
  const kind = tone === 'plain' || tone === 'plan' ? null : tone;
  const say = kind && (rest.say ?? MARKS[kind]);
  const isPale = soft && tone !== 'no';
  const inside = (
    <>
      <h1 data-size={sizeOf(words, isCrowded)}>
        {title}
        {sub && <small>{sub}</small>}
      </h1>
      {rises(climb) ? (
        <Chevrons climb={climb} size={22} color={isPale ? liftInk(climb, isDark()) : 'currentColor'} />
      ) : (
        sign && <Icon id={sign} size={25} weight={2.2} />
      )}
    </>
  );
  return (
    <header
      class="head"
      data-tone={tone === 'wait' ? 'unknown' : tone}
      data-soft={isPale ? '' : undefined}
      tabIndex={-1}
    >
      {kind && <Mark kind={kind} size={33} soft={isPale} inverse={!isPale} {...(act ? {} : { label: say! })} />}
      {act ? (
        <button class="title" data-act={act} aria-label={[name, say].filter(Boolean).join(', ')}>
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
