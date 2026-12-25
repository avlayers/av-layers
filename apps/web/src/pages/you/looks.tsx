/** How numbers and the map look: units, what heights count from, light or dark. */
import type { ComponentChildren } from 'preact';
import { IMPERIAL, METRIC, type Units } from '@av/pilot';
import type { IconName } from '@av/tokens/icons';
import { Icon, Segments } from '@av/ui';
import { act, define } from '../../core/run.ts';
import { isDark, S } from '../../core/state.ts';

interface Unit {
  readonly key: keyof Units;
  readonly icon: IconName;
  readonly name: string;
  readonly choice: readonly string[];
}
const WIND: Unit = { key: 'wind', icon: 'gust', name: 'Wind', choice: ['km/h', 'mph', 'kt', 'm/s'] };
const HEIGHT: Unit = { key: 'height', icon: 'top', name: 'Heights', choice: ['m', 'ft'] };
const OTHERS: readonly Unit[] = [
  { key: 'climb', icon: 'lift', name: 'Climb', choice: ['m/s', 'ft/min', 'kt'] },
  { key: 'distance', icon: 'ruler', name: 'Distance', choice: ['km', 'mi'] },
  { key: 'temp', icon: 'thermo', name: 'Temperature', choice: ['°C', '°F'] }
];
const Row = ({ icon, children }: { readonly icon?: IconName; readonly children: ComponentChildren }) => (
  <div class="setting">
    {icon ? <Icon id={icon} size={22} weight={2} /> : <span />}
    {children}
  </div>
);
const UnitRow = ({ of: { key, icon, name, choice } }: { readonly of: Unit }) => (
  <Row icon={icon}>
    <Segments
      act={`unit:${key},`}
      label={name}
      value={S.units[key] as string}
      options={choice.map(value => ({ value, show: value }))}
    />
  </Row>
);
const sign = (icon: IconName) => <Icon id={icon} size={21} weight={2.2} />;
const HeightsFrom = () => (
  <Row>
    <Segments
      act="heights:"
      label="Heights above"
      value={S.above ? 'agl' : 'msl'}
      options={[
        { value: 'msl', show: sign('msl'), label: 'Heights above the sea' },
        { value: 'agl', show: sign('agl'), label: 'Heights above launch and ground' }
      ]}
    />
  </Row>
);
const Shade = () => (
  <Row icon="half">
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
export const Looks = () => (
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

define({
  /** `wind,kt` */
  unit(text) {
    const [key, value] = text.split(',');
    const known = [WIND, HEIGHT, ...OTHERS].find(unit => unit.key === key)?.choice.includes(value ?? '');
    if (known) S.units = { ...S.units, [key!]: value };
  },
  /** Metres or feet, and all that goes with them. */
  units() {
    S.units = S.units.height === 'm' ? { ...IMPERIAL } : { ...METRIC };
  },
  heights(from) {
    if (S.above !== (from === 'agl')) act('above');
  },
  shade(value) {
    if (isDark() !== (value === 'dark')) S.theme = value === 'dark' ? 'slate' : 'stone';
  },
  words() {
    S.words = !S.words;
  }
});
