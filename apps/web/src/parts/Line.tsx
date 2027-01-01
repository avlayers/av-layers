/** Rows of the lists on full pages, and settings with their name in front of them. */
import type { ComponentChildren } from 'preact';
import type { Command } from '@av/state/view';
import type { IconRef } from '@av/tokens/icons';
import { Icon } from '@av/ui';
import { paneIcons } from '@av/tokens/pane-icons';

interface LinkLineProps {
  readonly href: string;
  readonly icon: IconRef;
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
  readonly icon: IconRef;
  readonly name: string;
}
/** Opens another page. */
export const GoLine = ({ act, icon, name }: GoLineProps) => (
  <button class="line" data-act={act} aria-label={name}>
    <Icon id={icon} size="lg" />
    <b>{name}</b>
    <Icon id={paneIcons.next} size="sm" />
  </button>
);

interface RowProps {
  readonly name: string;
  readonly children: ComponentChildren;
}
/** A setting with its name in front of it. */
export const Row = ({ name, children }: RowProps) => (
  <div class="setting">
    <span aria-hidden="true">{name}</span>
    {children}
  </div>
);
