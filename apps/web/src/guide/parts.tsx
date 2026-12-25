/** Parts of the pages of the guide. */
import type { ComponentChildren } from 'preact';
import { drawing } from '@av/sky/svg';
import type { IconName } from '@av/tokens/icons';
import { Icon, Svg } from '@av/ui';
import type { Entry } from './words.ts';

/** Keeps a number and its unit on one line. */
const tied = (text: string): string => text.replace(/(\d) (?=(?:m|km|kt|mph|knots|days|hours)\b)/g, '$1\u00a0');
interface TextProps {
  readonly of: string;
  /** An explanation in small type. */
  readonly isHow?: boolean;
}
export const Text = ({ of, isHow = false }: TextProps) => <p class={isHow ? 'how' : undefined}>{tied(of)}</p>;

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
      {tied(text)}
      {how && <small>{tied(how)}</small>}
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
