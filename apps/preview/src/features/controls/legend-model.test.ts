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
