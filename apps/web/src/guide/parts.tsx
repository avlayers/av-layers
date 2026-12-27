/** Parts of the pages of the guide. */
import type { ComponentChildren } from 'preact';
import { fillQuantities } from '@av/pilot';
import { shapes } from '@av/sky';
import { KNOTS } from '@av/sky/math';
import { drawing } from '@av/sky/svg';
import type { IconName } from '@av/tokens/icons';
import { Icon, Svg } from '@av/ui';
import { format } from '../core/format.ts';
import type { Entry } from './words.ts';

/** A text in the units of the pilot, with each number and its unit on one line. */
export const written = (text: string): string =>
  fillQuantities(text, format().units).replace(/(\d) (?=(?:m|ft|km|mi|mph|mm|days|hours)\b)/g, '$1\u00a0');
interface TextProps {
  readonly of: string;
  /** An explanation in small type. */
  readonly isHow?: boolean;
}
export const Text = ({ of, isHow = false }: TextProps) => <p class={isHow ? 'how' : undefined}>{written(of)}</p>;

interface LineProps {
  readonly sign: ComponentChildren;
  readonly of: Entry;
  readonly title?: string;
}
/** A sign beside its meaning. */
export const Line = ({ sign, of: [text, how], title }: LineProps) => (
  <div class="guide-line">
    {sign && <span>{sign}</span>}
    <p>
      {title && <b>{title}</b>}
      {written(text)}
      {how && <small>{written(how)}</small>}
    </p>
  </div>
);
/** Speeds of barbs, in the knots in which they are defined. */
const SPEEDS = [0, 5, 10, 15, 50, 65] as const;
/** Barbs with their speeds in the unit of the pilot. */
export function Barbs() {
  const { wind, units } = format();
  return (
    <>
      <Text of={`Shaft: into the wind. Barbs: speed, ${units.wind}`} />
      <div class="guide-row">
        {SPEEDS.map(knots => {
          const speed = knots / KNOTS;
          const barb = shapes.barb(11, 8, { from: 300, speed }, { size: 27 });
          return (
            <span key={knots}>
              <Art w={44} h={44} from={[-22, -22]} of={barb} />
              <b>{knots ? wind(speed) : `<${wind(SPEEDS[1] / KNOTS)}`}</b>
            </span>
          );
        })}
      </div>
    </>
  );
}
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
