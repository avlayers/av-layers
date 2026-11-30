import { expect, it } from 'vitest';
import { fixtureBuild } from '../../../../../tests/forecast-fixture';
import { legendModel } from './legend-model';

it('keys a scalar field layer from its record: ramp steps over the range and its help text', () => {
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity'] });
  const model = legendModel(build, 'thermal-velocity', 'metric', 'slate')!;
  expect(model.title).toBe('Climb (m/s)');
  expect(model.stops.map(stop => stop.label)).toEqual(['0', '1', '2', '3', '4', '5+']);
  expect(model.reference).toMatch(/updraft strength/);
  expect(new Set(model.stops.map(stop => stop.color)).size).toBe(6);
  expect(legendModel(build, 'thermal-velocity', 'metric', 'stone')!.stops).not.toEqual(model.stops);
});

it('keys climb in ft/min for imperial units, as the readout and point card show it', () => {
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity'] });
  const model = legendModel(build, 'thermal-velocity', 'imperial', 'slate')!;
  expect(model.title).toBe('Climb (ft/min)');
  expect(model.stops.map(stop => stop.label)).toEqual(['0', '200', '390', '590', '790', '980+']);
  expect(model.noLift).toBe('Clear at 0 ft/min and below.');
});
