/** What the pages of the guide are made of: a sign beside what it means. */
import type { ComponentChildren } from 'preact';
import type { IconName } from '@av/tokens/icons';
import { Icon, Svg } from '@av/ui';
import type { Said } from './words.ts';

interface LineProps {
  readonly sign: ComponentChildren;
  readonly said: Said;
  readonly name?: string;
}
export const Line = ({ sign, said: [text, how], name }: LineProps) => (
  <div class="guide-line">
    <span>{sign}</span>
    <p>
      {name && <b>{name} </b>}
      {text}
      {how && <small>{how}</small>}
    </p>
  </div>
);
export const Sign = ({ id }: { readonly id: IconName }) => <Icon id={id} size={32} weight={2} />;
export const Ring = ({ color }: { readonly color: string }) => <i class="guide-ring" style={{ '--c': color }} />;
interface ArtProps {
  readonly w: number;
  readonly h: number;
  /** The part of the drawing that shows; all of it from its corner without one. */
  readonly box?: string;
  readonly of: string;
}
export const Art = ({ w, h, box = `0 0 ${w} ${h}`, of }: ArtProps) => (
  <Svg of={`<svg width="${w}" height="${h}" viewBox="${box}" aria-hidden="true">${of}</svg>`} />
);
