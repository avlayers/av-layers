import type { Command } from '@av/state/view';
import type { IconRef } from '@av/tokens/icons';
import { Icon, spoken, Word } from '@av/ui';

interface TileProps {
  /** Without one the tile shows its label. */
  readonly icon?: IconRef;
  readonly name: string;
  readonly label: string;
  /** A command, or an address outside of the app. */
  readonly act?: Command;
  readonly href?: string;
  readonly disabled?: boolean;
}
export function Tile({ icon, label, name, act, href, disabled }: TileProps) {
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
    <button data-act={act} aria-label={spoken(label, name)} disabled={disabled}>
      {inside}
    </button>
  );
}
