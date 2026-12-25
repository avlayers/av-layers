/** Rows of the lists on full pages. */
import type { ComponentChildren } from 'preact';
import type { IconName } from '@av/tokens/icons';
import { Icon } from '@av/ui';

interface LinkLineProps {
  readonly href: string;
  readonly icon: IconName;
  readonly name: string;
  readonly small?: string;
}
/** Opens another website. */
export const LinkLine = ({ href, icon, name, small }: LinkLineProps) => (
  <a class="line" href={href} target="_blank" rel="noreferrer">
    <Icon id={icon} />
    <b>
      {name}
      {small && <small>{small}</small>}
    </b>
    <span />
  </a>
);
interface GoLineProps {
  readonly act: string;
  readonly icon: IconName;
  readonly name: string;
  readonly children?: ComponentChildren;
}
/** Opens another page. */
export const GoLine = ({ act, icon, name, children }: GoLineProps) => (
  <button class="line" data-act={act} aria-label={name}>
    <Icon id={icon} size="lg" />
    <b>{name}</b>
    <span>
      {children}
      <Icon id="next" size="sm" />
    </span>
  </button>
);
