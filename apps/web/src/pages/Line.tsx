/** Rows of the lists on full pages. */
import type { Command } from '@av/state';
import type { IconName } from '@av/tokens/icons';
import { Icon } from '@av/ui';

interface LinkLineProps {
  readonly href: string;
  readonly icon: IconName;
  readonly name: string;
  readonly small?: string;
}
/** Opens another website, or an email. */
export const LinkLine = ({ href, icon, name, small }: LinkLineProps) => (
  <a class="line" href={href} target={href.startsWith('mailto:') ? undefined : '_blank'} rel="noreferrer">
    <Icon id={icon} size="lg" />
    <b>
      {name}
      {small && <small>{small}</small>}
    </b>
    <span />
  </a>
);
interface GoLineProps {
  readonly act: Command;
  readonly icon: IconName;
  readonly name: string;
}
/** Opens another page. */
export const GoLine = ({ act, icon, name }: GoLineProps) => (
  <button class="line" data-act={act} aria-label={name}>
    <Icon id={icon} size="lg" />
    <b>{name}</b>
    <Icon id="next" size="sm" />
  </button>
);
