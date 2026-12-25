/** Parts of the pages of the guide. */
import type { ComponentChildren } from 'preact';
import { drawing } from '@av/sky/svg';
import type { IconName } from '@av/tokens/icons';
import { Icon, Svg } from '@av/ui';
import type { Entry } from './words.ts';

interface LineProps {
  readonly sign: ComponentChildren;
  readonly of: Entry;
  readonly title?: string;
}
/** A sign beside its meaning. */
export const Line = ({ sign, of: [text, how], title }: LineProps) => (
  <div class="guide-line">
    <span>{sign}</span>
    <p>
      {title && <b>{title}</b>}
      {text}
      {how && <small>{how}</small>}
    </p>
  </div>
);
export const Sign = ({ id }: { readonly id: IconName }) => <Icon id={id} size="xl" />;
export const ColorLine = ({ color }: { readonly color: string }) => <i class="guide-color" style={{ '--c': color }} />;
interface ArtProps {
  readonly w: number;
  readonly h: number;
  /** Upper left corner of the visible part. */
  readonly from?: readonly [x: number, y: number];
  readonly of: string;
}
export const Art = ({ w, h, from: [x, y] = [0, 0], of }: ArtProps) => (
  <Svg of={drawing('', { width: w, height: h, view: [x, y, w, h] }, of)} />
);
