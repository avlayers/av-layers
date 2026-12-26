/** Units, the reference of heights, and the light or dark look. */
import type { ComponentChildren } from 'preact';
import { IMPERIAL, METRIC, type Units } from '@av/pilot';
import type { IconName } from '@av/tokens/icons';
import { Icon, Segments } from '@av/ui';
import { act, define } from '../../core/run.ts';
import { isDark, S } from '../../core/state.ts';
import { choose } from '../../core/store/borrowed.ts';

interface Unit {
  readonly key: keyof Units;
  readonly icon: IconName;
  readonly name: string;
  readonly choice: readonly string[];
}
const WIND: Unit = { key: 'wind', icon: 'wind', name: 'Wind', choice: ['km/h', 'mph', 'kt', 'm/s'] };
const HEIGHT: Unit = { key: 'height', icon: 'top', name: 'Heights', choice: ['m', 'ft'] };
const OTHERS: readonly Unit[] = [
  { key: 'climb', icon: 'lift', name: 'Climb rate', choice: ['m/s', 'ft/min', 'kt'] },
  { key: 'distance', icon: 'ruler', name: 'Distance', choice: ['km', 'mi'] },
  { key: 'temp', icon: 'thermo', name: 'Temperature', choice: ['°C', '°F'] }
];
interface RowProps {
  readonly icon?: IconName;
  readonly name: string;
  readonly children: ComponentChildren;
}
const Row = ({ icon, name, children }: RowProps) => (
  <div class="setting">
    {icon ? <Icon id={icon} /> : <span />}
    <div>
      {children}
      {S.words && <small aria-hidden="true">{name}</small>}
    </div>
  </div>
);
const UnitRow = ({ of: { key, icon, name, choice } }: { readonly of: Unit }) => (
  <Row icon={icon} name={name}>
    <Segments
      act={`unit:${key},`}
      label={name}
      value={S.units[key] as string}
      options={choice.map(value => ({ value, show: value }))}
    />
  </Row>
);
const sign = (icon: IconName) => <Icon id={icon} />;
const HeightsFrom = () => (
  <Row name="Heights above the sea, or above launch">
    <Segments
      act="heights:"
      label="Heights above"
      value={S.above ? 'agl' : 'msl'}
      options={[
        { value: 'msl', show: sign('msl'), label: 'Heights above the sea' },
        { value: 'agl', show: sign('agl'), label: 'Heights above launch or the ground' }
      ]}
    />
  </Row>
);
const Shade = () => (
  <Row icon="half" name="Light or dark">
    <Segments
      act="shade:"
      label="Light or dark"
      value={isDark() ? 'dark' : 'light'}
      options={[
        { value: 'light', show: sign('sun'), label: 'Light' },
        { value: 'dark', show: sign('moon'), label: 'Dark' }
      ]}
    />
  </Row>
);
export const Appearance = () => (
  <>
    <UnitRow of={WIND} />
    <UnitRow of={HEIGHT} />
    <HeightsFrom />
    {OTHERS.map(unit => (
      <UnitRow key={unit.key} of={unit} />
    ))}
    <Shade />
  </>
);

const lastOf: Record<Units['height'], Units> = { m: METRIC, ft: IMPERIAL };
define({
  /** `wind,kt` */
  unit(text) {
    const [key, value] = text.split(',');
    const known = [WIND, HEIGHT, ...OTHERS].find(unit => unit.key === key)?.choice.includes(value ?? '');
    if (known) S.units = { ...S.units, [key!]: value };
  },
  /** Switches between metric and imperial units. A mixture is kept for the way back. */
  units() {
    const { height } = S.units;
    lastOf[height] = S.units;
    S.units = lastOf[height === 'm' ? 'ft' : 'm'];
  },
  heights(from) {
    if (S.above !== (from === 'agl')) act('above');
  },
  shade(value) {
    if (isDark() !== (value === 'dark')) S.theme = value === 'dark' ? 'slate' : 'stone';
    choose('theme');
  },
  words() {
    S.words = !S.words;
  }
});
