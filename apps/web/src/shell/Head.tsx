import type { ComponentChildren } from 'preact';
import { liftInk } from '@av/sky';
import type { IconName } from '@av/tokens/icons';
import { Chevrons, Icon, Mark, type MarkKind } from '@av/ui';
import { isDark } from '../core/state.ts';
import { paneWidth } from './size.ts';

interface HeadProps {
  /** Colours the head; `plain` where there is nothing to judge, `plan` for things the pilot draws. */
  readonly tone: MarkKind | 'plain' | 'plan';
  readonly soft?: boolean;
  readonly title: ComponentChildren;
  /** How long the title is, so a long name gets smaller letters. */
  readonly words?: string;
  readonly sub?: string | undefined;
  /** What a tap on the name does. */
  readonly act?: string;
  readonly name?: string;
  /** The sign behind the name: why it is not green, or how strong the climbs are. */
  readonly sign?: IconName | null;
  readonly climb?: number | null;
  readonly children?: ComponentChildren;
}
const sizeOf = (words: string): string | undefined =>
  words.length <= (paneWidth() < 376 ? 8 : 10)
    ? undefined
    : words.split(' ').some(word => word.length > (paneWidth() < 350 ? 9 : 11))
      ? 'xs'
      : 'sm';

/** The coloured line on top of a pane: the call, the name, and what you can do with it. */
export function Head({ tone, soft = false, title, words = '', sub, act, name, sign, climb, children }: HeadProps) {
  const pale = soft && tone !== 'no';
  const inside = (
    <>
      <h1 data-size={sizeOf(words)}>
        {title}
        {sub && <small>{sub}</small>}
      </h1>
      {climb != null && climb >= 0.35 ? (
        <Chevrons climb={climb} size={22} color={pale ? liftInk(climb, isDark()) : 'currentColor'} />
      ) : (
        sign && <Icon id={sign} size={25} weight={2.2} />
      )}
    </>
  );
  return (
    <header class="head" data-tone={tone === 'wait' ? 'unknown' : tone} data-soft={pale ? '' : undefined}>
      {tone !== 'plain' && tone !== 'plan' && <Mark kind={tone} size={33} soft={pale} inverse={!pale} />}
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
/** The head of a page that covers everything. */
export const PageHead = ({ title, children }: { readonly title?: string; readonly children?: ComponentChildren }) => (
  <header class="page-head">
    <button class="icon-button" data-act="shut" aria-label="Back">
      <Icon id="back" size={26} weight={2.6} />
    </button>
    {title !== undefined && <h1>{title}</h1>}
    {children}
  </header>
);
