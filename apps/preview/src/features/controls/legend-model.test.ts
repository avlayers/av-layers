import { expect, it } from 'vitest';
import { fixtureBuild, rasterFreeBuild } from '~tests/forecast-fixture';
import { LIFT_RENDER_STYLE, LIFT_STEP_RENDER_STYLE, PALETTES } from '@av/contracts/layers';
import { displayedGustSpeed, KPH_PER_MPS } from '@av/contracts/units';
import { STAR_GUST_ANCHORS } from '@av/soaring/parameters';
import { THEME_OPTIONS } from '../../themes/registry';
import type { LayerId } from '@av/contracts/layers';
import { NORTHERN_LAMBERT } from '~tests/lambert-fixtures';
import { createStartup } from '../../app/startup';
import { createPreviewStore } from '../../stores/app-store';
import { convergenceLinesNote, fieldNotes, legendModel, linesNote } from './legend-model';

it('keys a scalar field layer from its record: ramp steps over the range and its help text', () => {
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity'] });
  const model = legendModel(build, 'thermal-velocity', 'metric', 'slate')!;
  expect(model.title).toBe('Dry climb (m/s)');
  expect(model.stops.map(stop => stop.label)).toEqual(['0', '1', '2', '3', '4', '5+']);
  expect(model.reference).toBe('Dry peak net');
  expect(new Set(model.stops.map(stop => stop.color)).size).toBe(6);
});

it('keys climb in ft/min for imperial units, as the readout and point card show it', () => {
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity'] });
  const model = legendModel(build, 'thermal-velocity', 'imperial', 'slate')!;
  expect(model.title).toBe('Dry climb (ft/min)');
  expect(model.stops.map(stop => stop.label)).toEqual(['0', '200', '390', '590', '790', '980+']);
  expect(model.noLift).toBe('Clear: < 60 ft/min');
  expect(legendModel(build, 'thermal-velocity', 'metric', 'slate')!.noLift).toBe('Clear: < 0.3 m/s');
  // Mixed imperial altitude + m/s climb keeps m/s on climb and Lift sink cutoff.
  const mixed = legendModel(build, 'thermal-velocity', { system: 'imperial', climb: 'm/s' }, 'slate')!;
  expect(mixed.title).toBe('Dry climb (m/s)');
  expect(legendModel(build, 'usable-lift-agl', 'imperial', 'slate')!.cutoff).toContain('ft/min');
  expect(legendModel(build, 'usable-lift-agl', { system: 'imperial', climb: 'm/s' }, 'slate')!.cutoff).toContain('m/s');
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

it('keys convergence line levels only while lines draw, and says what each grid removes', () => {
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'bl-convergence', 'bl-w'] });
  // GFS (0.25°) is too coarse for the wave step: terrain flow only.
  expect(legendModel(build, 'bl-convergence', 'metric', 'stone')!.reference).toBe('Rising and sinking air, terrain flow removed');
  expect(legendModel(build, 'bl-w', 'metric', 'stone')!.reference).toBe('All rising and sinking air, terrain flow and wave included');
  Object.assign(build.manifest.surfaces.find(surface => surface.kind === 'native')!, { grid: { ...NORTHERN_LAMBERT, dxM: 3000, dyM: 3000 } });
  expect(legendModel(build, 'bl-convergence', 'metric', 'stone')!.reference).toBe('Rising and sinking air, terrain flow and wave removed');
  expect(legendModel(build, 'bl-convergence', 'metric', 'stone', false, true)!.noLift).toMatch(/^Lines 0\.\d+ \/ bold 0\.\d+ m\/s$/);
  expect(legendModel(build, 'bl-convergence', 'metric', 'stone')!.noLift).toBe('');
  expect(legendModel(build, 'bl-w', 'metric', 'stone', false, true)!.noLift).toBe('');
});

it('has no key for a layer the build does not describe', () => {
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'bl-convergence'] });
  delete (build.manifest.descriptors.layers as Partial<typeof build.manifest.descriptors.layers>)['bl-w'];
  expect(legendModel(build, 'bl-w', 'metric', 'stone')).toBeNull();
  expect(legendModel(build, 'bl-convergence', 'metric', 'stone')).not.toBeNull();
});

it('keys stars by band, strongest at 5, with the hazard hatch apart from the scale', () => {
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'star-rating'] });
  for (const theme of ['stone', 'slate'] as const) {
    const model = legendModel(build, 'star-rating', 'metric', theme)!;
    expect(model.title).toBe('Stars (★)');
    // Each swatch reads its band's lower edge: 3½★ sits in the swatch labelled 3½.
    expect(model.stops.map(stop => stop.label)).toEqual(['½', '1½', '2½', '3½', '4½']);
    expect(model.stops.every(stop => /^rgb\(\d+ \d+ \d+ \/ 1\.00\)$/.test(stop.color))).toBe(true);
    expect(model.veil).toMatchObject({ color: expect.stringMatching(/^repeating-linear-gradient/), label: 'hazard' });
    expect(model).toMatchObject({ noLift: '', cutoff: 'Gust limit 36 km/h', banded: true });
  }
  // Derived from STAR_GUST_ANCHORS[2] ([36, 1]) via displayedGustSpeed (rounds up: 36 km/h -> 23 mph).
  expect(legendModel(build, 'star-rating', 'imperial', 'stone')!.cutoff).toBe(
    `Gust limit ${displayedGustSpeed(STAR_GUST_ANCHORS[2][0] / KPH_PER_MPS, 'imperial')} mph`
  );
  expect(legendModel(build, 'star-rating', 'imperial', 'stone')!.cutoff).toBe('Gust limit 23 mph');
});

it('keys CAPE by band in J/kg and names the model\'s parcel', () => {
  const key = (model: 'gfs' | 'icon-eu') => legendModel(fixtureBuild({ model, layers: ['usable-lift-msl', 'usable-lift-agl', 'cape-jkg'] }), 'cape-jkg', 'imperial')!;
  expect(key('gfs')).toMatchObject({ title: 'CAPE (J/kg)', reference: 'Convective energy, surface parcel', banded: true });
  expect(key('gfs').stops.map(stop => stop.label)).toEqual(['250', '500', '1k', '1.5k', '2k', '3k', '4k']);
  expect(key('gfs').veil).toBeUndefined();
  expect(key('icon-eu').reference).toBe('Convective energy, mixed-layer');
});

it('notes a chosen Field the build lacks and convergence lines too coarse to trace', () => {
  const lift = fixtureBuild(), intent = { ...createPreviewStore(createStartup('', null, false).initial).view.intent.value };
  expect(fieldNotes({ ...intent, requestedLayer: 'bl-convergence' }, lift, null)).toMatchObject({ convergence: false, field: 'Not in GFS; showing Dry top' });
  expect(fieldNotes({ ...intent, requestedLayer: 'bl-convergence' }, lift, 'gfs').field).toBe('Not in This fixture; showing Dry top');
  const convergence = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'bl-convergence'] });
  convergence.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 };
  const coarse = fieldNotes(intent, convergence, null), lines = { ...intent, convergenceLinesVisible: true };
  expect(coarse).toEqual({ convergence: true, linesBlocked: 'Too coarse: GFS 28 km', field: '' });
  const displayed = (layer: LayerId) => ({ build: convergence, layer, frame: convergence.manifest.frames[0]!.id! });
  expect(linesNote(lines, coarse, displayed('usable-lift-agl'))).toBe(coarse.linesBlocked);
  expect(linesNote(lines, coarse, displayed('bl-convergence'))).toBeNull();
  expect(linesNote({ ...lines, peeking: true }, coarse, displayed('usable-lift-agl'))).toBeNull();
  expect(linesNote(lines, fieldNotes(intent, lift, null), displayed('usable-lift-agl'))).toBe('No lines on this model');
  const native = convergence.manifest.surfaces.find(surface => surface.kind === 'native')!;
  Object.assign(native, { grid: { ...NORTHERN_LAMBERT, dxM: 3000, dyM: 3000 } });
  const fine = fieldNotes(intent, convergence, null);
  expect(fine.linesBlocked).toBeUndefined();
  expect(linesNote(lines, fine, displayed('usable-lift-agl'))).toBe(convergenceLinesNote(convergence, 'metric'));
  // A failed hour names the failure; lines that cannot draw still say why.
  expect(linesNote(lines, fine, displayed('usable-lift-agl'), true)).toBe("Convergence lines didn't load");
  expect(linesNote(lines, coarse, displayed('usable-lift-agl'), true)).toBe(coarse.linesBlocked);
});


it('labels both dry-top references and keeps the no-lift key aligned with each theme', () => {
  const build = fixtureBuild();
  for (const layer of ['usable-lift-msl', 'usable-lift-agl'] as const) {
    expect(legendModel(build, layer, 'metric', 'stone')).toMatchObject({ title: `Dry top (m ${layer.endsWith('msl') ? 'MSL' : 'AGL'})`, noLift: 'No lift: clear' });
  }

});

it('keys Lift from the inputs the map paints: ground colours only for MSL on a theme that keeps the published palette', () => {
  const styled = (style: string) => { const build = fixtureBuild(); Object.assign(build.manifest.tool, { liftRenderStyle: style }); return build; };
  const builds = { step: styled(LIFT_STEP_RENDER_STYLE), linear: styled(LIFT_RENDER_STYLE), unstyled: fixtureBuild(), rasterFree: rasterFreeBuild() };
  expect(builds.rasterFree.templates).toEqual({});
  expect(builds.rasterFree.manifest.tool).not.toHaveProperty('liftRenderStyle');
  for (const theme of THEME_OPTIONS) for (const layer of ['usable-lift-msl', 'usable-lift-agl'] as const) {
    const ground = !theme.remap && layer === 'usable-lift-msl';
    const today = legendModel(builds.step, layer, 'metric', theme.id)!;
    expect(today.noLift, `${theme.id} ${layer}`).toBe(ground ? 'No lift: ground colours' : 'No lift: clear');
    for (const [name, build] of Object.entries(builds)) expect(legendModel(build, layer, 'metric', theme.id), `${name} ${theme.id} ${layer}`).toEqual(today);
  }
  // The samples-only build keys the lift palette's own bands.
  const free = legendModel(builds.rasterFree, 'usable-lift-msl', 'metric', 'classic')!;
  expect(free.stops).toHaveLength(PALETTES.lift.colors.length);
  expect(free.stops.map(stop => stop.color)).toEqual([...PALETTES.lift.colors]);
  expect(free).toMatchObject({ title: 'Dry top (m MSL)', noLift: 'No lift: ground colours' });
});

it('keys Cloud base as a smooth m MSL or ft MSL ramp to the hundred, brightening on slate, with no marks', () => {
  const build = fixtureBuild({ model: 'gfs', layers: ['usable-lift-msl', 'usable-lift-agl', 'surface-lcl-msl', 'star-rating'] });
  const metric = legendModel(build, 'surface-lcl-msl', 'metric', 'stone')!;
  expect(metric).toMatchObject({
    title: 'Cloud base (m MSL)',
    reference: '',
    noLift: 'Clear: blue sky',
    stops: [{ label: '0' }, { label: '1,000' }, { label: '2,000' }, { label: '3,000' }, { label: '4,000' }, { label: '5,000+' }]
  });
  expect(metric.marks).toBeUndefined();
  const imperial = legendModel(build, 'surface-lcl-msl', 'imperial', 'stone')!;
  expect(imperial).toMatchObject({ title: 'Cloud base (ft MSL)', noLift: 'Clear: blue sky' });
  expect(imperial.stops.map(stop => stop.label)).toEqual(['0', '3,300', '6,600', '9,800', '13,100', '16,400+']);
  const dark = legendModel(build, 'surface-lcl-msl', 'metric', 'slate')!;
  expect(dark.stops.map(stop => stop.color)).not.toEqual(metric.stops.map(stop => stop.color));
});

it('keys Visibility with 3 distance bands in km or mi, omitting the clear band and brightening on slate', () => {
  const build = fixtureBuild({ model: 'gfs', layers: ['usable-lift-msl', 'usable-lift-agl', 'visibility'] });
  const metric = legendModel(build, 'visibility', 'metric', 'stone')!;
  expect(metric).toMatchObject({
    title: 'Visibility (km)',
    banded: true,
    note: 'Experimental · still calibrating from model visibility.',
    noLift: 'Clear: ≥ 10 km',
    reference: 'Horizontal visibility at the surface'
  });
  expect(fieldNotes({ ...createPreviewStore(createStartup('', null, false).initial).view.intent.value, model: 'auto', requestedLayer: 'visibility', customLayer: null }, fixtureBuild({ model: 'wrf-va-1km' }), null, true).field).toBe('');
  expect(metric.stops).toHaveLength(3);
  expect(metric.stops.map(s => s.label)).toEqual(['< 1.5', '1.5–5', '5–10']);
  const imperial = legendModel(build, 'visibility', 'imperial', 'stone')!;
  expect(imperial).toMatchObject({ title: 'Visibility (mi)', noLift: 'Clear: ≥ 6.2 mi' });
  expect(imperial.stops.map(s => s.label)).toEqual(['< 0.9', '0.9–3.1', '3.1–6.2']);
  const dark = legendModel(build, 'visibility', 'metric', 'slate')!;
  expect(dark.stops.map(s => s.color)).not.toEqual(metric.stops.map(s => s.color));
});

it('keys Cloud cover from 0 to 100% without 100+, blended over land across all 4 themes', () => {
  const build = fixtureBuild({ model: 'icon-eu', layers: ['usable-lift-msl', 'usable-lift-agl', 'cloud-cover-total'] });
  const stone = legendModel(build, 'cloud-cover-total', 'metric', 'stone')!;
  expect(stone).toMatchObject({
    title: 'Cloud cover (%)',
    reference: 'Total sky cover, low to high',
    note: 'High cirrus and low overcast both read high',
    noLift: 'Clear: < 10%'
  });
  expect(stone.stops.map(s => s.label)).toEqual(['0', '20', '40', '60', '80', '100']);
  const classic = legendModel(build, 'cloud-cover-total', 'imperial', 'classic')!;
  const slate = legendModel(build, 'cloud-cover-total', 'imperial', 'slate')!;
  expect(classic.stops.map(s => s.label)).toEqual(['0', '20', '40', '60', '80', '100']);
  expect(classic.stops[5]!.color).not.toBe(stone.stops[5]!.color);
  expect(slate.stops[5]!.color).not.toBe(stone.stops[5]!.color);
});
