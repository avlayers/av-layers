/** One line of a list on a full page: a sign, a name with small words under it, and something at the end. */
import type { ComponentChildren } from 'preact';
import type { IconName } from '@av/tokens/icons';
import { Icon } from '@av/ui';

interface LinkLineProps {
  readonly href: string;
  readonly icon: IconName;
  readonly name: string;
  readonly small?: string;
}
/** Leaves the app. */
export const LinkLine = ({ href, icon, name, small }: LinkLineProps) => (
  <a class="line" href={href} target="_blank" rel="noreferrer">
    <Icon id={icon} size={21} weight={2} />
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
    <Icon id={icon} size={24} weight={2} />
    <b>{name}</b>
    <span>
      {children}
      <Icon id="next" size={17} weight={2.6} />
    </span>
  </button>
);
