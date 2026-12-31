/** Units, the reference of heights, and the light or dark look. */
import { IMPERIAL, METRIC, UNITS, type Units } from '@av/pilot';
import { land, landNames } from '@av/tokens';
import { Segments } from '@av/ui';
import { act, define } from '../../core/run.ts';
import { S } from '../../core/state.ts';
import { choose } from '../../core/store/borrowed.ts';
import { Row } from './Row.tsx';
import { isDarkPage } from '../../paint/look.ts';

const NAMES: Readonly<Record<keyof Units, string>> = {
  wind: 'Wind',
  height: 'Altitude',
  climb: 'Climb rate',
  distance: 'Distance',
  temp: 'Temperature'
};
const QUANTITIES = Object.keys(NAMES) as readonly (keyof Units)[];
export const UnitRows = () => (
  <section>
    <h2>Units</h2>
    {QUANTITIES.map(id => (
      <Row key={id} name={NAMES[id]}>
        <Segments
          act={`unit:${id},`}
          label={NAMES[id]}
          value={S.units[id]}
          options={UNITS[id].map(value => ({ value, show: value }))}
        />
      </Row>
    ))}
  </section>
);
export const Appearance = () => (
  <>
    <Row name="Altitude reference">
      <Segments
        act="heights:"
        label="Altitude reference"
        value={S.above ? 'agl' : 'msl'}
        options={[
          { value: 'msl', show: 'MSL' },
          { value: 'agl', show: 'AGL' }
        ]}
      />
    </Row>
    <Row name="Theme">
      <Segments
        act="shade:"
        label="Theme"
        value={isDarkPage() ? 'dark' : 'light'}
        options={[
          { value: 'light', show: 'Light' },
          { value: 'dark', show: 'Dark' }
        ]}
      />
    </Row>
  </>
);

const lastOf: Record<Units['height'], Units> = { m: METRIC, ft: IMPERIAL };
define({
  /** `wind,mph` */
  unit(text) {
    const [key = '', value = ''] = text.split(',');
    const units: readonly string[] = Object.entries(UNITS).find(([name]) => name === key)?.[1] ?? [];
    if (units.includes(value)) S.units = { ...S.units, [key]: value };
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
    if (land[S.theme].pages !== value) S.theme = landNames.find(id => land[id].pages === value) ?? S.theme;
    choose('theme');
  }
});
