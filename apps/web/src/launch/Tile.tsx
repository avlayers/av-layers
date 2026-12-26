import type { ComponentChildren } from 'preact';
import { NO_DATA } from '@av/sky';
import type { IconName } from '@av/tokens/icons';
import { Icon, spoken } from '@av/ui';

interface TileProps {
  readonly icon: IconName;
  readonly name: string;
  /** Null: not known. */
  readonly label: string | null;
  readonly act?: string;
  readonly href?: string;
}
/** A tile with one action, or only a fact without `act` and `href`. */
export function Tile({ icon, label, name: long, act, href }: TileProps) {
  const name = spoken(label ?? NO_DATA, long);
  const inside: ComponentChildren = (
    <>
      <Icon id={icon} size="lg" />
      <span>{label ?? NO_DATA}</span>
    </>
  );
  if (href)
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" aria-label={name}>
        {inside}
      </a>
    );
  if (act)
    return (
      <button data-act={act} aria-label={name}>
        {inside}
      </button>
    );
  return (
    <div role="img" aria-label={name} data-blank={label === null ? '' : undefined}>
      {inside}
    </div>
  );
}
