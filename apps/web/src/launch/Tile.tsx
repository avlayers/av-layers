import type { Command } from '@av/state';
import type { IconName } from '@av/tokens/icons';
import { Icon, spoken, Word } from '@av/ui';

interface TileProps {
  /** Without one the tile shows its label. */
  readonly icon?: IconName;
  readonly name: string;
  readonly label: string;
  /** A command, or an address outside of the app. */
  readonly act?: Command;
  readonly href?: string;
}
export function Tile({ icon, label, name, act, href }: TileProps) {
  const inside = icon ? (
    <>
      <Icon id={icon} size="lg" />
      <Word is={label} />
    </>
  ) : (
    label
  );
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" aria-label={spoken(label, name)}>
      {inside}
    </a>
  ) : (
    <button data-act={act} aria-label={spoken(label, name)}>
      {inside}
    </button>
  );
}
