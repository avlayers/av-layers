/** What each number is, and how it is worked out. */
import type { ComponentType } from 'preact';
import { shapes } from '@av/sky';
import { light } from '@av/tokens';
import { chevronsSvg, Svg } from '@av/ui';
import { U } from '../../core/world.ts';
import { wing } from '../../paint/wing.ts';
import { Art, Line, Ring, Sign } from '../parts.tsx';
import { NUMBERS, type NumberId } from '../words.ts';

const SIGNS: Readonly<Record<NumberId, ComponentType>> = {
  wind: () => (
    <b class="guide-number">
      8<small>19</small>
    </b>
  ),
  land: () => <Sign id="flag" />,
  top: () => <b class="guide-number">{U().height(2700)}</b>,
  jump: () => <Sign id="shear" />,
  climb: () => <Svg of={chevronsSvg(3, 32)} />,
  base: () => <Art w={40} h={26} of={shapes.cloud(20, 22, 32, 15, { seed: 3 })} />,
  freeze: () => <Art w={30} h={30} box="-15 -15 30 30" of={shapes.flake(0, 0, 11)} />,
  get: () => <Art w={40} h={30} box="-20 -20 40 30" of={wing(1.7)} />,
  need: () => <Sign id="flag" />,
  tight: () => <b class="guide-number">130</b>,
  red: () => <Ring color={light.no} />,
  blue: () => <Ring color="#2f7ec0" />,
  trigger: () => <Sign id="thermo" />
};
export const NumbersPage = () => (
  <>
    {NUMBERS.map(([title, rows]) => (
      <section key={title}>
        <h2>{title}</h2>
        {rows.map(([id, name, text, how]) => {
          const Picture = SIGNS[id];
          return <Line key={id} sign={<Picture />} name={name} said={[text, how]} />;
        })}
      </section>
    ))}
  </>
);
