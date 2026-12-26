import type { IconName } from '@av/tokens/icons';
import { Icon, spoken } from '@av/ui';

interface TileProps {
  readonly icon: IconName;
  readonly name: string;
  readonly label: string;
  /** A command, or an address outside of the app. */
  readonly act?: string;
  readonly href?: string;
}
export function Tile({ icon, label, name, act, href }: TileProps) {
  const inside = (
    <>
      <Icon id={icon} size="lg" />
      <span>{label}</span>
    </>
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
