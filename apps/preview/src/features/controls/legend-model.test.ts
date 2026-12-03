import { expect, it } from 'vitest';
import { fixtureBuild } from '../../../../../tests/forecast-fixture';
import { legendModel } from './legend-model';

it('keys a scalar field layer from its record: ramp steps over the range and its help text', () => {
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity'] });
  const model = legendModel(build, 'thermal-velocity', 'metric', 'slate')!;
  expect(model.title).toBe('Climb (m/s)');
  expect(model.stops.map(stop => stop.label)).toEqual(['0', '1', '2', '3', '4', '5+']);
  expect(model.reference).toMatch(/updraft/);
  expect(new Set(model.stops.map(stop => stop.color)).size).toBe(6);
});

it('keys climb in ft/min for imperial units, as the readout and point card show it', () => {
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity'] });
  const model = legendModel(build, 'thermal-velocity', 'imperial', 'slate')!;
  expect(model.title).toBe('Climb (ft/min)');
  expect(model.stops.map(stop => stop.label)).toEqual(['0', '200', '390', '590', '790', '980+']);
  expect(model.noLift).toBe('Clear: ≤ 0 ft/min');
});

it('keys convergence by the swatch bands in the native grid scale', () => {
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'bl-convergence'] });
  const model = legendModel(build, 'bl-convergence', 'metric', 'stone')!;
  expect(model.title).toBe('Convergence (m/s)');
  expect(model.stops).toHaveLength(11);
  expect(model.stops[3]!.color).toBe('#F6C9CF');
  expect(model.cutoff).toMatch(/km grid/);
});

it('drops the sink bands when ascent only', () => {
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'bl-convergence'] });
  const model = legendModel(build, 'bl-convergence', 'metric', 'stone', true)!;
  expect(model.ascentOnly).toBe(true);
  expect(model.stops).toHaveLength(9);
  expect(model.stops[0]!.color).toBe('#FFFFFF');
  expect(legendModel(build, 'usable-lift-agl', 'metric', 'stone', true)!.ascentOnly).toBeUndefined();
});

it('labels every convergence band apart in ft/min on a coarse grid, and keys its lines only where it draws them', () => {
  // The fixture is GFS (0.25°): bands sit about 5 ft/min apart, and the grid is too coarse for lines.
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'bl-convergence'] });
  const model = legendModel(build, 'bl-convergence', 'imperial', 'stone')!;
  const labels = model.stops.map(stop => stop.label);
  expect(new Set(labels).size).toBe(labels.length);
  expect(model.noLift).not.toMatch(/lines/);
  expect(model.veil).toMatchObject({ color: expect.stringMatching(/^rgb\(/), label: 'not evaluated' });
});

it('keys stars by band, strongest at 5, with the hazard hatch apart from the scale', () => {
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'star-rating'] });
  for (const theme of ['stone', 'slate'] as const) {
    const model = legendModel(build, 'star-rating', 'metric', theme)!;
    expect(model.title).toBe('Stars');
    expect(model.stops.map(stop => stop.label)).toEqual(['1★', '2★', '3★', '4★', '5★']);
    expect(model.stops.every(stop => /^rgb\(\d+ \d+ \d+ \/ 1\.00\)$/.test(stop.color))).toBe(true);
    expect(model.veil).toMatchObject({ color: expect.stringMatching(/^repeating-linear-gradient/), label: 'hazard' });
    expect(model).toMatchObject({ noLift: '', cutoff: '' });
  }
});
