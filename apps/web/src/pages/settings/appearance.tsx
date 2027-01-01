/** Units, the reference of heights, and the light or dark look. */
import { UNITS, type Units } from '@av/pilot';
import { S } from '@av/state/view';
import { Segments } from '@av/ui';
import './commands.ts';
import { Row } from '../../parts/Line.tsx';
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
          act={value => `unit:${id},${value}`}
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
        act={from => `heights:${from}`}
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
        act={value => `shade:${value}`}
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
