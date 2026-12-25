/** Every number of the app with its calculation. */
import type { ComponentType } from 'preact';
import { shapes } from '@av/sky';
import { path } from '@av/sky/svg';
import { chevronsSvg, Svg } from '@av/ui';
import { format } from '../../core/format.ts';
import { wing } from '../../paint/wing.ts';
import { Art, Line, Sign } from '../parts.tsx';
import { NUMBERS, type NumberId } from '../words.ts';

const Curve = ({ name }: { readonly name: 'temperature' | 'dew' }) => (
  <Art w={34} h={10} of={path(`curve ${name}`, 'M2 5H32')} />
);
const SIGNS: Readonly<Record<NumberId, ComponentType>> = {
  wind: () => (
    <b class="guide-number">
      8<small>19</small>
    </b>
  ),
  land: () => <Sign id="flag" />,
  top: () => <b class="guide-number">{format().height(2700)}</b>,
  jump: () => <Sign id="shear" />,
  climb: () => <Svg of={chevronsSvg(3, 'xl')} />,
  base: () => <Art w={40} h={26} of={shapes.cloud(20, 22, 32, 15, { seed: 3 })} />,
  freeze: () => <Art w={30} h={30} from={[-15, -15]} of={shapes.flake(0, 0, 11)} />,
  get: () => <Art w={40} h={30} from={[-20, -20]} of={wing(1.7)} />,
  need: () => <Sign id="flag" />,
  tight: () => <b class="guide-number">130</b>,
  temperature: () => <Curve name="temperature" />,
  dew: () => <Curve name="dew" />,
  trigger: () => <Sign id="thermo" />
};
export const NumbersPage = () => (
  <>
    {NUMBERS.map(([title, rows]) => (
      <section key={title}>
        <h2>{title}</h2>
        {rows.map(([id, name, text, how]) => {
          const Picture = SIGNS[id];
          return <Line key={id} sign={<Picture />} name={name} of={[text, how]} />;
        })}
      </section>
    ))}
  </>
);
