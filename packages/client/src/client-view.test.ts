import { expect, it } from 'vitest';
import { deriveSoaringViews, LENSCHOW_F_MAX, lenschowNormalizedUpdraft, SINK_RATE_MPS, STAR_CHECK_WIND_ALOFT, STAR_CHECK_WIND_LOW, STAR_CHECK_WIND_PROFILE_MISSING, starReasonCode } from '@av/soaring';
import { LAUNCH_FILE_WIND_AGL_M } from '@av/contracts/launch-file';
import { thermalVelocityForNetClimb } from '@av/contracts/units';
import { PALETTES, SUPPORT_CUMULUS, SUPPORT_OVERDEVELOPED,
  SUPPORT_CLOUD_CAPPED, SUPPORT_PARCEL_CROSSING, paletteSchema, type LayerId } from '@av/contracts';
import { fixtureBuild, fixtureManifestV5 } from '~tests/forecast-fixture';
import { starHour } from '~tests/hour-fixture';
import { activePalettes, buildDiagnosticRows, compensatedGustKmh, pointCardValues, deriveTerrainM, formatAltitude, formatClimbRate, formatNumber, formatSupportFlags, layerMaxZoom, outsideCoverageLabel, pointFrameView, pointSeriesSelection, sampleFrameWindAtMsl, seriesTable, setNumberLanguage, surfaceVisibilityM } from './client-view';


it('formats independent physical support and cloud regime flags', () => {
  expect(formatSupportFlags(SUPPORT_PARCEL_CROSSING | SUPPORT_CUMULUS | SUPPORT_OVERDEVELOPED | SUPPORT_CLOUD_CAPPED)).toBe('parcel+Cu+OD+capped');
  expect(formatSupportFlags(0)).toBe('—');
  expect(outsideCoverageLabel('gfs')).toBe('Outside GFS');
  expect(outsideCoverageLabel('icon-eu')).toBe('Outside ICON-EU');
  expect(outsideCoverageLabel('av-wrf')).toBe('Outside WRF Caucasus');
  expect(outsideCoverageLabel('unknown-model')).toBe('Outside coverage');
  expect(outsideCoverageLabel(null)).toBe('Outside coverage');
});

it('honors pinned sample-only delivery for legends', () => {
  const build = fixtureBuild();
  // Samples-only Lift still draws its named palette, from map-data.
  expect(activePalettes(build.manifest.descriptors.palettes, 'usable-lift-msl', build.manifest.descriptors.layers).map(palette => palette.id)).toEqual(['lift']);
  // A samples-only layer that names no palette has none; a rendered one without a match keeps every palette.
  expect(activePalettes(build.manifest.descriptors.palettes, 'precip-rate', build.manifest.descriptors.layers)).toEqual([]);
});

it('serializes stepped interpolation without changing retained palette compatibility', () => {
  expect(paletteSchema.parse(JSON.parse(JSON.stringify(PALETTES.lift))).interpolation).toBe('step');
  const { interpolation: _, ...retained } = PALETTES.lift;
  expect(paletteSchema.parse(retained).interpolation).toBeUndefined();
  expect(paletteSchema.safeParse({ ...PALETTES.lift, interpolation: 'spline' }).success).toBe(false);
});

it('shows the actual horizon for irregular frames in channel order', () => {
  const frames = fixtureManifestV5().frames;
  const build = fixtureBuild({ frames: [frames[2], frames[0], frames.at(-1)!] });
  expect(buildDiagnosticRows(build).find(([label]) => label === 'Horizon')).toEqual([
    'Horizon', `${frames[0].validTime} → ${frames.at(-1)!.validTime}`
  ]);
  expect(build.manifest.frames.map(frame => frame.id)).toEqual([frames[2].id, frames[0].id, frames.at(-1)!.id]);
});

it('shows the pinned vertical reference and surface for each point value', () => {
  const manifest = fixtureManifestV5();
  const payload = { frames: [{ ...manifest.frames[0], layers: {
    'usable-lift-agl': { value: 300, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'gfs-fine' },
    'precip-rate': { value: 7, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'gfs-native' }
  } }] };
  const table = seriesTable(payload, ['usable-lift-agl', 'precip-rate'], manifest.descriptors.layers);
  expect(table.headings[2]).toBe('Usable lift depth (terrain AGL) (m AGL)');
  expect(table.headings[3]).toContain(manifest.descriptors.layers['precip-rate'].label);
  expect(table.rows[0][4]).toContain('gfs-fine');
  expect(table.rows[0][5]).toContain('gfs-native');
});

it('uses the zoom limit of the layer’s owning surface', () => {
  const { manifest } = fixtureBuild();
  expect(layerMaxZoom(manifest, 'precip-rate')).toBe(7);
  expect(layerMaxZoom(manifest, 'usable-lift-msl')).toBe(9);
  expect(layerMaxZoom(manifest, 'usable-lift-agl')).toBe(9);
});

it('reports each surface and its grid once', () => {
  const v5 = fixtureBuild();
  const rows = buildDiagnosticRows(v5);
  expect(rows).toContainEqual(['Usable lift depth (terrain AGL)', `m AGL · terrain-AGL · interval-flux-endpoint-profile · ${v5.manifest.descriptors.layers['usable-lift-agl'].methodId}`]);
  expect(rows.some(([label]) => label === 'Grid' || label === 'Display')).toBe(false);
  expect(rows.filter(([label]) => label.startsWith('Surface '))).toEqual([
    ['Surface gfs-native', '1,440 × 721 · 0.25° × 0.25° · precip-rate · z0–7'],
    ['Surface gfs-fine', '2,880 × 1,441 · 0.125° × 0.125° · usable-lift-msl, usable-lift-agl · z0–9 · DSM · EGM2008']
  ]);
});

it('selects the shared diurnal fields independently of wire page size', () => {
  const build = fixtureBuild();
  const native: LayerId[] = ['thermal-velocity', 'surface-lcl-msl', 'bl-mean-wind-u', 'bl-mean-wind-v', 'wind-10m-u', 'wind-10m-v', 'cloud-cover-total'];
  build.manifest.layers.push(...native);
  const selected = pointSeriesSelection(build);
  expect(selected.layers).toHaveLength(10);
  expect(selected.frames.length * selected.layers.length).toBeLessThanOrEqual(build.manifest.descriptors.maxSampleValues);
  expect(selected.layers.some(layer => layer.includes('80m'))).toBe(false);
  build.manifest.descriptors.maxSampleValues = 20;
  expect(pointSeriesSelection(build).frames).toEqual(selected.frames);
});

it('recovers terrain only when fine lift values share one uninterpolated basis', () => {
  const build = fixtureBuild();
  const layers = {
    'usable-lift-msl': { value: 2000, status: 'valid' as const, support: 4, interpolated: false, surfaceId: 'gfs-fine' },
    'usable-lift-agl': { value: 500, status: 'valid' as const, support: 4, interpolated: false, surfaceId: 'gfs-fine' }
  };
  const frame = { ...build.manifest.frames[0], layers };
  expect(deriveTerrainM(frame, build)).toBe(1500);
  layers['usable-lift-msl'].interpolated = true; layers['usable-lift-agl'].interpolated = true;
  expect(deriveTerrainM(frame, build)).toBeNull();
  layers['usable-lift-msl'].interpolated = false; layers['usable-lift-agl'].interpolated = false;
  layers['usable-lift-agl'].surfaceId = 'gfs-native';
  expect(deriveTerrainM(frame, build)).toBeNull();
  expect(deriveTerrainM(frame, fixtureBuild())).toBeNull();
});

it('formats point altitude, wind vectors and regime without inventing missing terrain', () => {
  const build = fixtureBuild();
  const frame = { ...build.manifest.frames[0], layers: {
    'usable-lift-msl': { value: null, status: 'no-usable-lift' as const, support: 0, interpolated: false, surfaceId: 'gfs-fine' },
    'usable-lift-agl': { value: 0, status: 'no-usable-lift' as const, support: SUPPORT_CUMULUS, interpolated: false, surfaceId: 'gfs-fine' },
    'wind-10m-u': { value: 0, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'gfs-native' },
    'wind-10m-v': { value: -5, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'gfs-native' },
    'thermal-velocity': { value: 1, status: 'valid' as const, support: SUPPORT_CUMULUS, interpolated: false, surfaceId: 'gfs-native' }
  } };
  const view = pointFrameView(frame, build, 'imperial');
  expect(view.terrainM).toBeNull(); expect(view.summary).toContain('Surface elevation unknown');
  expect(view.summary).toContain('10 m 11.2 mph 0°'); expect(view.summary).toContain('Cu');
  expect(view.summary).toContain('w* 195 ft/min');
  expect(pointFrameView(frame, build, 'metric').summary).toContain('w* 1.0 m/s');
  expect(view.summary).not.toContain('Blue');
  expect(formatAltitude(1000, 'imperial')).toBe('3,281 ft');
  expect(formatAltitude(null, 'metric')).toBe('—');
});

it('gives the point card the peak net climb its swatch shows, none at or below zero', () => {
  const build = fixtureBuild(), climb = (value: number) => pointCardValues({ ...build.manifest.frames[0]!, layers: {
    'usable-lift-msl': { value: 1500, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'gfs-native' },
    'thermal-velocity': { value, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'gfs-native' }
  } }).climbMps;
  expect(climb(2)).toBeCloseTo(2 * LENSCHOW_F_MAX - SINK_RATE_MPS, 9);
  expect([climb(0.5), climb(0)]).toEqual([null, null]);
  // No usable lift shows no climb, as the route does, whatever w* says.
  const noLift = pointCardValues({ ...build.manifest.frames[0]!, layers: {
    'thermal-velocity': { value: 3, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'gfs-native' },
    'usable-lift-agl': { value: null, status: 'no-usable-lift' as const, support: 0, interpolated: false, surfaceId: 'gfs-native' }
  } });
  expect(noLift).toMatchObject({ noLift: true, climbMps: null });
});

it('words the whole BL motion at the native grid\'s scale, with the part terrain flow leaves unexplained', () => {
  // The fixture is GFS (0.25°): its swatch tops out at 0.2 m/s, so its clear band ends near 0.014 m/s.
  const build = fixtureBuild(), cell = (value: number | null, status: 'valid' | 'no-usable-lift' | 'not-evaluated' = 'valid') => ({ value, status, support: 0, interpolated: false, surfaceId: 'gfs-native' });
  const summary = (layers: Record<string, ReturnType<typeof cell>>, from = build) => pointFrameView({ ...from.manifest.frames[0], layers }, from, 'metric').summary;
  expect(summary({ 'bl-convergence': cell(0.06), 'bl-terrain-w': cell(0.01) })).toMatch(/BL air rising 0\.07 m\/s$/);
  expect(summary({ 'bl-convergence': cell(0.04), 'bl-terrain-w': cell(0.03) })).toMatch(/BL air rising 0\.07 m\/s, 0\.04 m\/s beyond terrain flow$/);
  expect(summary({ 'bl-convergence': cell(0), 'bl-terrain-w': cell(-0.3) })).toContain('BL air sinking 0.30 m/s (terrain flow)');
  expect(summary({ 'bl-convergence': cell(0.05), 'bl-terrain-w': cell(0), 'bl-wind-convergence': cell(1e-4) })).toContain('BL air rising 0.05 m/s (10 m winds converging)');
  expect(summary({ 'bl-convergence': cell(-0.03), 'bl-terrain-w': cell(0), 'bl-wind-convergence': cell(-1e-4) })).toContain('BL air sinking 0.03 m/s (10 m winds spreading)');
  expect(summary({ 'bl-convergence': cell(0.01), 'bl-terrain-w': cell(0) })).toMatch(/BL air steady$/);
  // Two parts inside the clear band that sum past it name no cause.
  expect(summary({ 'bl-convergence': cell(0.008), 'bl-terrain-w': cell(0.008) })).toMatch(/BL air rising 0\.02 m\/s$/);
  // Without the removed part only the kept part is worded.
  expect(summary({ 'bl-convergence': cell(0.05) })).toMatch(/BL air rising 0\.05 m\/s beyond terrain flow$/);
  expect(summary({ 'bl-convergence': cell(0.01) })).toMatch(/BL air steady beyond terrain flow$/);
  expect(summary({ 'bl-convergence': cell(null, 'not-evaluated') })).toContain('BL convergence not evaluated');
  expect(summary({ 'bl-convergence': cell(null, 'no-usable-lift') })).toContain('BL convergence not evaluated');
  expect(summary({})).not.toContain('convergence');
  // A grid fine enough for the removal of motion aloft names wave too.
  const descriptors = build.manifest.descriptors, methodId = descriptors.layers['bl-convergence']!.methodId, method = descriptors.methods[methodId]!;
  const fine = { ...build, manifest: { ...build.manifest, descriptors: { ...descriptors, methods: { ...descriptors.methods, [methodId]: { ...method, parameters: { ...method.parameters, maximumAloftRemovalSpacingM: 1e6 } } } } } };
  expect(summary({ 'bl-convergence': cell(0.04), 'bl-terrain-w': cell(0.03) }, fine)).toMatch(/0\.04 m\/s beyond terrain flow and wave$/);
  expect(summary({ 'bl-convergence': cell(0), 'bl-terrain-w': cell(-0.3) }, fine)).toContain('BL air sinking 0.30 m/s (terrain flow or wave)');
});

it.each([
  { fine: 0, native: 0, top: 0, expected: 'Native cloud regime unknown' },
  { fine: 0, native: SUPPORT_CLOUD_CAPPED, top: 0, expected: 'capped' },
  { fine: 0, native: SUPPORT_CUMULUS, top: 0, expected: 'Cu' },
  { fine: SUPPORT_OVERDEVELOPED, native: 0, top: 0, expected: 'OD' },
  { fine: 0, native: 0, top: SUPPORT_OVERDEVELOPED, expected: 'OD' }
])('preserves independent cloud support and unknown clear-sky conditions: $expected', ({ fine, native, top, expected }) => {
  const build = fixtureBuild(), sample = (value: number, support = 0, surfaceId = 'gfs-native') => ({ value, support, surfaceId, status: 'valid' as const, interpolated: false });
  const frame = { ...build.manifest.frames[0], layers: {
    'usable-lift-msl': sample(2000, fine, 'gfs-fine'), 'usable-lift-agl': sample(500, fine, 'gfs-fine'),
    'thermal-velocity': sample(2, native), 'thermal-top-msl': sample(2500, top),
    'surface-lcl-msl': sample(3000), 'cloud-cover-total': sample(0)
  } };
  const summary = pointFrameView(frame, build, 'metric').summary;
  expect(summary).toContain(expected); expect(summary).not.toContain('Blue');
});


it('groups thousands and fixes decimals', () => {
  expect(formatNumber(10500)).toBe('10,500');
  expect(formatNumber(1525.4)).toBe('1,525');
  expect(formatNumber(999)).toBe('999');
  expect(formatNumber(-0.04, 1)).toBe('0.0');
  expect(formatNumber(1234.56, 1)).toBe('1,234.6');
  expect(formatAltitude(3200, 'imperial')).toBe('10,499 ft');
  expect(formatClimbRate(5.2, 'imperial')).toBe('1,025 ft/min');
  expect(formatClimbRate(1, 'imperial')).toBe('195 ft/min');
  expect(formatClimbRate(-1, 'imperial')).toBe('-195 ft/min');
  expect(formatClimbRate(-0.01, 'imperial')).toBe('0 ft/min');
  expect(formatClimbRate(-0.01, 'metric')).toBe('0.0 m/s');
  expect(formatClimbRate(3, { system: 'imperial', climb: 'm/s' })).toBe('3.0 m/s');
  expect(formatClimbRate(3, { system: 'metric', climb: 'ft/min' })).toBe('590 ft/min');
  expect(formatAltitude(3200, { system: 'imperial', climb: 'm/s', wind: 'km/h' })).toBe('10,499 ft');
});

it('leads the point summary with the hour\'s stars and their reason, or the hazard', () => {
  const build = fixtureBuild(), cell = (value: number | null, status: 'valid' | 'hazard' | 'unavailable' = 'valid') => ({ value, status, support: 0, interpolated: false, surfaceId: 'gfs-native' });
  const summary = (layers: Record<string, ReturnType<typeof cell>>) => pointFrameView({ ...build.manifest.frames[0], layers }, build, 'metric').summary;
  // Reason codes: factor index in the low 5 bits (climb 3, storm-nearby 13), weather flags above.
  expect(summary({ 'star-rating': cell(3.45), 'star-rating-reason': cell(3) })).toMatch(/^3★ \(limited by climb\) · /);
  expect(summary({ 'star-rating': cell(0, 'hazard'), 'star-rating-reason': cell(13 + 32) })).toMatch(/^Hazard: storm nearby · (?!storm)/);
  expect(summary({ 'star-rating': cell(0, 'hazard'), 'star-rating-reason': cell(16) })).toMatch(/^Hazard: strong wind near the ground · /);
  // Wind aloft (6) with storm, unstable and wet flags.
  expect(summary({ 'star-rating': cell(0.5), 'star-rating-reason': cell(6 + (7 << 5)) })).toMatch(/^0\.5★ \(strong wind aloft\) · storm nearby · unstable air · precip · /);
  expect(summary({ 'star-rating': cell(5), 'star-rating-reason': cell(3) })).toMatch(/^5★ · /);
  expect(summary({ 'star-rating': cell(null, 'unavailable') })).toMatch(/^Stars unavailable · /);
  expect(summary({})).not.toContain('★');
  // A bolt at the cell names the storm: it replaces a storm factor's words and the storm nearby and rain flags.
  expect(summary({ 'star-rating': cell(0, 'hazard'), 'star-rating-reason': cell(13 + 32), 'storm-level': cell(3) })).toMatch(/^Hazard: storm, model lightning · (?!storm)/);
  expect(summary({ 'star-rating': cell(0, 'hazard'), 'star-rating-reason': cell(13 + 32), 'storm-level': cell(2) })).toMatch(/^Hazard: storm · (?!storm)/);
  expect(summary({ 'star-rating': cell(0.5), 'star-rating-reason': cell(6 + (7 << 5)), 'storm-level': cell(2) })).toMatch(/^0\.5★ \(strong wind aloft\) · storm · unstable air · (?!rain)/);
  expect(summary({ 'star-rating': cell(0.5), 'star-rating-reason': cell(6 + (7 << 5)), 'storm-level': cell(0) })).toMatch(/^0\.5★ \(strong wind aloft\) · storm nearby · unstable air · precip · /);
  // An unrated hour still names its storm, as the map's bolt does.
  expect(summary({ 'star-rating': cell(null, 'unavailable'), 'storm-level': cell(3) })).toMatch(/^Stars unavailable · storm, model lightning · /);
});

it('keeps the assessment on a partial sample until the profile arrives', () => {
  const build = fixtureBuild({ layers: ['star-rating', 'wind-gust-10m'] });
  const cell = (value: number) => ({ value, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'gfs-native' });
  const frame = { ...build.manifest.frames[0]!, layers: { 'wind-gust-10m': cell(4) } };
  expect(pointCardValues(frame, build).stars?.status).toBe('unavailable');
  expect(pointCardValues({ ...frame, layers: { 'wind-gust-10m': cell(14) } }, build).stars?.status).toBe('hazard');
  expect(pointCardValues({ ...frame, layers: { ...frame.layers, 'star-rating': cell(3) } }, build).stars?.stars).toBe(3);
  expect(pointCardValues(frame, fixtureBuild({ layers: ['wind-gust-10m'] })).stars).toBeNull();
});

it('gives the point card the storm level: unknown where the build could not decide, absent on a build without it', () => {
  const build = fixtureBuild(), cell = (value: number | null, status = 'valid') => ({ value, status, support: 0, interpolated: false, surfaceId: 'gfs-native' });
  const storm = (layers: Record<string, ReturnType<typeof cell>>) => pointCardValues({ ...build.manifest.frames[0]!, layers: { 'star-rating': cell(2), 'star-rating-reason': cell(3), ...layers } } as never).stars?.stormLevel;
  expect([storm({ 'storm-level': cell(3) }), storm({ 'storm-level': cell(0) }), storm({ 'storm-level': cell(null, 'unavailable') }), storm({})])
    .toEqual([{ kind: 'level', level: 3 }, { kind: 'level', level: 0 }, { kind: 'unknown' }, { kind: 'absent' }]);
});


it('keeps point dry top and paired no-lift status separate from the pilot ceiling', () => {
  const build = fixtureBuild(), cell = (value: number | null, status: 'valid' | 'no-usable-lift' | 'unavailable' = 'valid') => ({ value, status, support: SUPPORT_CUMULUS, interpolated: false, surfaceId: 'fine' });
  const layers = { 'usable-lift-msl': cell(2000), 'usable-lift-agl': cell(1000), 'thermal-velocity': cell(3), 'surface-lcl-msl': cell(1800) };
  expect(pointCardValues({ ...build.manifest.frames[0]!, layers })).toMatchObject({ liftMslM: 1800, liftAglM: 800, dryTopMslM: 2000, dryTopAglM: 1000, cloudBase: true });
  expect(pointCardValues({ ...build.manifest.frames[0]!, layers: { ...layers, 'usable-lift-msl': cell(null, 'no-usable-lift'), 'usable-lift-agl': cell(null, 'no-usable-lift') } }))
    .toMatchObject({ noLift: true, liftMslM: null, liftAglM: null, climbMps: null });
  expect(pointCardValues({ ...build.manifest.frames[0]!, layers: { 'thermal-velocity': cell(3) } }).climbMps).toBeNull();
  // Cloud base at the ground leaves no depth to climb in, as the stars read it (`cloud-too-low`).
  expect(pointCardValues({ ...build.manifest.frames[0]!, layers: { ...layers, 'surface-lcl-msl': cell(1000) } })).toMatchObject({ liftAglM: 0, cloudBase: true, climbMps: null, noLift: false });
  expect(pointCardValues({ ...build.manifest.frames[0]!, layers: { ...layers, 'surface-lcl-msl': cell(1100) } }).climbMps).toBeGreaterThan(0);
});

it('accepts native surface visibility including zero, rejects interpolated or missing readings', () => {
  const cell = { status: 'valid' as const, value: 0, interpolated: false, support: 0, surfaceId: 'native' };
  expect(surfaceVisibilityM(cell)).toBe(0);
  expect(surfaceVisibilityM({ ...cell, interpolated: true })).toBeNull();
  expect(surfaceVisibilityM({ ...cell, value: -1 })).toBeNull();
  expect(surfaceVisibilityM(undefined)).toBeNull();
});

it('normalizes interval gusts only for comparison and clamps at calm', () => {
  expect([0, 1, 3].map(hours => compensatedGustKmh(36, hours))).toEqual([36, 33, 30]);
  expect(compensatedGustKmh(3, 3)).toBe(0);
  expect(compensatedGustKmh(5.06 * 3.6, null)).toBe(5.06 * 3.6);
});

it('gives the point card the raw published launch gust in km/h and records the interval-maximum window (#554)', () => {
  const build = fixtureBuild();
  const makeFrame = (hours: number) => ({
    ...build.manifest.frames[0]!,
    intervalStart: '2026-10-30T00:00:00Z',
    intervalEnd: new Date(Date.parse('2026-10-30T00:00:00Z') + hours * 3_600_000).toISOString(),
    layers: { 'wind-gust-10m': { value: 10, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'gfs-native' } }
  });
  const withSupport = (timeSupport: 'valid-time' | 'interval-maximum') => {
    build.manifest.descriptors.layers['wind-gust-10m'].timeSupport = timeSupport;
    return build;
  };
  const frame1h = makeFrame(1), frame3h = makeFrame(3);
  expect(pointCardValues(frame3h)).toMatchObject({ launchGustKmh: expect.closeTo(36, 9), gustWindowH: null });
  expect(pointCardValues(frame3h, withSupport('valid-time'))).toMatchObject({ launchGustKmh: expect.closeTo(36, 9), gustWindowH: 0 });
  expect(pointCardValues(frame1h, withSupport('interval-maximum'))).toMatchObject({ launchGustKmh: expect.closeTo(36, 9), gustWindowH: 1 });
  expect(pointCardValues(frame3h, withSupport('interval-maximum'))).toMatchObject({ launchGustKmh: expect.closeTo(36, 9), gustWindowH: 3 });
  expect(pointCardValues({ ...frame3h, layers: {} }, withSupport('interval-maximum'))).toMatchObject({ launchGustKmh: null, gustWindowH: null });
});

it('records liquid-equivalent precip interval length and marks 3h GFS outlook frames (hours 72-75) (#587)', () => {
  const runStartMs = Date.parse('2026-10-30T00:00:00Z');
  const iso = (h: number) => new Date(runStartMs + h * 3_600_000).toISOString();
  const f072 = { id: 'f072', validTime: iso(72), intervalStart: iso(71), intervalEnd: iso(72) };
  const f075 = { id: 'f075', validTime: iso(75), intervalStart: iso(72), intervalEnd: iso(75) };
  const build = fixtureBuild({ frames: [f072, f075], mapFrameCount: 1 });
  const cell = (value: number, status: 'valid' | 'hazard' = 'valid') => ({ value, status, support: 0, interpolated: false, surfaceId: 'gfs-native' });
  // 1h frozen-precipitation case: sub-freezing surface air with liquid-equivalent precip rate; never claims "rain".
  const frozenFrame = {
    ...f072,
    layers: {
      'precip-rate': cell(2.0),
      'sfc-temp-c': cell(-4.0),
      'star-rating': cell(0, 'hazard'),
      'star-rating-reason': cell(10), // rain factor
    },
  };
  const frozenCard = pointCardValues(frozenFrame, build);
  expect(frozenCard.precipWindowH).toBe(1);
  expect(frozenCard.precipOutlook).toBeUndefined();
  expect(frozenCard.stars?.text).toBe('Hazard: precip');
  // Concentrated shower spanning GFS hours 72-75 (9.0 mm total -> 3.0 mm/h 3h outlook mean).
  const shower72to75 = {
    ...f075,
    layers: { 'precip-rate': cell(3.0) },
  };
  expect(pointCardValues(shower72to75, build)).toMatchObject({ precipWindowH: 3, precipOutlook: true });
  // Instantaneous support reports 0; missing precip value reports null.
  build.manifest.descriptors.layers['precip-rate'].timeSupport = 'valid-time';
  expect(pointCardValues(shower72to75, build).precipWindowH).toBe(0);
  expect(pointCardValues({ ...f075, layers: {} }, build).precipWindowH).toBeNull();
});

it('interpolates 750 m AGL wind only between adjacent valid levels (#544)', () => {
  const build = fixtureBuild();
  const base = { ...build.manifest.frames[0]!, layers: {} };
  expect(pointCardValues(base, build).aloft).toBeNull();
  const level = (pressureHpa: number, heightM: number | null, uWindMps: number | null, vWindMps: number | null) => ({
    pressureHpa, heightM, temperatureC: 10, dewPointC: 2, uWindMps, vWindMps, omegaPaS: null,
  });
  const aloftFor = (levels: ReturnType<typeof level>[], modelTerrainM = 500) => pointCardValues({
    ...base,
    profile: { modelTerrainM, surfacePressureHpa: 955, status: 'valid' as const, levels },
  }, build).aloft;

  // Target is 500 + LAUNCH_FILE_WIND_AGL_M (1,250 m MSL). Missing wind or height breaks the bracket.
  expect(LAUNCH_FILE_WIND_AGL_M).toBe(750);
  for (const gap of [level(880, 1200, null, null), level(880, null, 1, 0), level(880, 1200, 3, null), level(880, 500 + LAUNCH_FILE_WIND_AGL_M, null, null)]) {
    expect(aloftFor([level(940, 600, 5, 0), gap, level(780, 2200, -7, 0)])).toBeNull();
  }
  expect(aloftFor([level(880, 500 + LAUNCH_FILE_WIND_AGL_M, 6, 0), level(820, null, null, null)]))
    .toMatchObject({ mps: expect.closeTo(6, 6), fromDeg: expect.closeTo(270, 6) });

  // Missing levels outside the enclosing adjacent bracket do not block valid interpolation.
  const adjacent = aloftFor([
    level(960, 520, null, null),
    level(900, 1000, 4, 0),
    level(850, 1500, 12, 0),
    level(800, null, null, null),
  ]);
  expect(adjacent?.mps).toBeCloseTo(8, 6);
  expect(adjacent?.fromDeg).toBeCloseTo(270, 6);
});

it('prefers 4-donor bilinear 10 m wind, gust, and aloft override over single-donor profile diagnostics in pointCardValues', () => {
  const build = fixtureBuild();
  const valid = (value: number, interpolated = true) => ({ value, status: 'valid' as const, support: 0, interpolated, surfaceId: 'gfs-native' });
  const leeProfile = {
    modelTerrainM: 1000, surfacePressureHpa: 900, status: 'valid' as const,
    levels: [
      { pressureHpa: 850, heightM: 1500, temperatureC: 10, dewPointC: 2, uWindMps: 0, vWindMps: -8, omegaPaS: null },
      { pressureHpa: 800, heightM: 2000, temperatureC: 6, dewPointC: -2, uWindMps: 0, vWindMps: -8, omegaPaS: null }
    ]
  };
  // Northerly single-donor (v = -4 m/s -> 0°, 14.4 km/h) vs bilinear southerly blend (v = +2.36 m/s -> 180°, 8.5 km/h)
  // and 38 km/h donor gust vs 29.79 km/h bilinear blend.
  const opposedFrame = {
    ...build.manifest.frames[0]!,
    intervalStart: '2026-10-30T00:00:00Z', intervalEnd: '2026-10-30T01:00:00Z',
    layers: {
      'wind-10m-u': valid(0),
      'wind-10m-v': valid(8.5 / 3.6),
      'wind-gust-10m': valid(29.79 / 3.6),
    },
    profile: leeProfile,
    derived: { wind10mSpeedMps: 4, wind10mDirDeg: 0 } as never,
  };
  build.manifest.descriptors.layers['wind-gust-10m'].timeSupport = 'valid-time';
  const opposed = pointCardValues(opposedFrame, build, { aloft: { mps: 15 / 3.6, fromDeg: 180 } });
  expect(opposed.windFromDeg).toBeCloseTo(180, 6);
  expect(opposed.windMps).toBeCloseTo(8.5 / 3.6, 6);
  expect(opposed.launchGustKmh).toBeCloseTo(29.79, 6);
  // Map 750 m bilinear override agrees with on-sector southerly aloft rather than single-donor northerly lee profile.
  expect(opposed.aloft).toEqual({ mps: 15 / 3.6, fromDeg: 180 });
  // Matches Point Details (pointFrameView).
  expect(pointFrameView(opposedFrame, build, 'metric').summary).toContain('10 m 8.5 km/h 180°');

  // Absent map aloft (#451): explicit null suppresses single-donor profile lee fallback.
  expect(pointCardValues(opposedFrame, build, { aloft: null }).aloft).toBeNull();
  // Without map aloft override, falls back to profile 750 m wind.
  expect(pointCardValues(opposedFrame, build).aloft).toMatchObject({ mps: expect.closeTo(8, 6), fromDeg: expect.closeTo(0, 6) });

  // Uniform southerly control: donor and bilinear agree.
  const uniformFrame = {
    ...opposedFrame,
    layers: { 'wind-10m-u': valid(0, false), 'wind-10m-v': valid(6, false), 'wind-gust-10m': valid(20 / 3.6, false) },
    derived: { wind10mSpeedMps: 6, wind10mDirDeg: 180 } as never,
  };
  const uniform = pointCardValues(uniformFrame, build);
  expect(uniform.windFromDeg).toBeCloseTo(180, 6);
  expect(uniform.windMps).toBeCloseTo(6, 6);
  expect(uniform.launchGustKmh).toBeCloseTo(20, 6);

  // Missing gust & fallback to derived 10 m wind when sampled components are absent.
  const derivedOnly = pointCardValues({ ...opposedFrame, layers: {} }, build);
  expect(derivedOnly.windMps).toBe(4);
  expect(derivedOnly.windFromDeg).toBe(0);
  expect(derivedOnly.gustMps).toBeNull();
  expect(derivedOnly.launchGustKmh).toBeNull();
});

it('groups thousands with a comma where the decimal mark is a point, else a narrow space, keeping the point', () => {
  try {
    expect(formatNumber(12500)).toBe('12,500');
    setNumberLanguage('de-DE');
    expect([formatNumber(12500), formatNumber(1503.25, 1), formatAltitude(1503, 'metric')]).toEqual(['12 500', '1 503.3', '1 503 m']);
    setNumberLanguage('en-GB');
    expect(formatNumber(1503)).toBe('1,503');
    setNumberLanguage('not a tag');
    expect(formatNumber(1503)).toBe('1,503');
  } finally { setNumberLanguage('en-US'); }
});

it('clips point card climb to the subcloud LCL envelope while preserving terrain-datum safety (#486)', () => {
  const build = fixtureBuild(), frame0 = build.manifest.frames[0]!;
  const cell = (value: number, support = 0, surfaceId = 'gfs-fine') => ({ value, status: 'valid' as const, support, interpolated: false, surfaceId });
  const wStar = thermalVelocityForNetClimb(2.44), groundM = 500;
  const capped = (aglM: number, support = SUPPORT_CUMULUS) => pointCardValues({ ...frame0, layers: {
    'usable-lift-msl': cell(groundM + 2400), 'usable-lift-agl': cell(2400),
    'thermal-velocity': cell(wStar, support, 'gfs-native'), 'surface-lcl-msl': cell(groundM + aglM, 0, 'gfs-native')
  } });
  expect(capped(3.83, SUPPORT_CLOUD_CAPPED)).toMatchObject({ cloudBase: true, liftAglM: expect.closeTo(3.83, 6), climbMps: null });
  expect(capped(150).climbMps).toBeCloseTo(wStar * lenschowNormalizedUpdraft(150 / 2400) - SINK_RATE_MPS, 6);
  expect(capped(1009)).toMatchObject({ cloudBase: true, liftAglM: 1009, climbMps: expect.closeTo(2.44, 6) });
  // Unequal model/fine terrain controls (Coronet +152 m fine peak; Wānaka -437 m fine valley) avoid double elevation adjustment.
  const coronet = pointCardValues({ ...frame0, layers: {
    'usable-lift-msl': cell(1890), 'usable-lift-agl': cell(816.6),
    'thermal-velocity': cell(1.637, SUPPORT_CUMULUS | SUPPORT_CLOUD_CAPPED, 'gfs-native'),
    'thermal-top-msl': cell(1871, 0, 'gfs-native'), 'surface-lcl-msl': cell(1630, 0, 'gfs-native'),
  }, profile: { status: 'valid', modelTerrainM: 922, surfacePressureHpa: 900, levels: [] } });
  expect(coronet.climbMps).toBeCloseTo(1.637 * LENSCHOW_F_MAX - SINK_RATE_MPS, 6);
  const wanaka = pointCardValues({ ...frame0, layers: {
    'usable-lift-msl': cell(2437), 'usable-lift-agl': cell(2096),
    'thermal-velocity': cell(2.395, SUPPORT_CUMULUS | SUPPORT_CLOUD_CAPPED, 'gfs-native'),
    'thermal-top-msl': cell(2548, 0, 'gfs-native'), 'surface-lcl-msl': cell(1727, 0, 'gfs-native'),
  }, profile: { status: 'valid', modelTerrainM: 777, surfacePressureHpa: 920, levels: [] } });
  expect(wanaka.climbMps).toBeCloseTo(2.395 * LENSCHOW_F_MAX - SINK_RATE_MPS, 6);
});

it('keeps supporting profile peaks inside the known low and climb bands (#702, #1022)', () => {
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'star-rating', 'star-rating-reason'] });
  const terrainM = 500, both = STAR_CHECK_WIND_ALOFT | STAR_CHECK_WIND_LOW;
  const observed = (surfaceKmh: number, levels: [aglM: number, kmh: number][], topAglM = 1000, capAglM = topAglM) => ({
    profile: {
      status: 'valid' as const, modelTerrainM: terrainM, surfacePressureHpa: 950,
      levels: levels.map(([aglM, kmh]) => ({
        pressureHpa: 950 - aglM / 10, heightM: terrainM + aglM, temperatureC: 10, dewPointC: 2, uWindMps: kmh / 3.6, vWindMps: 0, omegaPaS: null
      }))
    },
    derived: { ...deriveSoaringViews({ wind10mU: surfaceKmh / 3.6, wind10mV: 0 }), effectiveCloudLimitM: terrainM + capAglM, mixedLayerLclM: null },
    ...starHour('hazard', 'wind-low', 0, {
      'usable-lift-agl': topAglM, 'usable-lift-msl': terrainM + topAglM, 'thermal-top-msl': terrainM + topAglM
    }, both)
  });
  const card = (...inputs: Parameters<typeof observed>) => pointCardValues(observed(...inputs), build);
  const peak = (kmh: number, aglM: number) => ({ mps: expect.closeTo(kmh / 3.6, 6), fromDeg: expect.closeTo(270, 6), aglM });

  const shear = card(7, [[300, 54], [750, 11], [1800, 72]], 1800);
  expect(shear.lowBandWind).toEqual(peak(54, 300));
  expect(shear.aloftBandWind).toEqual(peak(72, 1800));
  expect(shear.aloft).toEqual({ mps: expect.closeTo(11 / 3.6, 6), fromDeg: expect.closeTo(270, 6) });

  // Interpolate to the low band's upper edge. A cloud cap excludes the strongest wind.
  const capped = card(10, [[200, 20], [600, 60], [1500, 48], [2200, 90]], 2500, 1500);
  expect(capped.lowBandWind).toEqual(peak(50, 500));
  expect(capped.aloftBandWind).toEqual(peak(60, 600));

  // Ties favour the lower height. 500 m belongs only to the low band.
  const tied = card(45, [[300, 45], [500, 50], [750, 46], [1000, 46]]);
  expect(tied.lowBandWind).toEqual(peak(50, 500));
  expect(tied.aloftBandWind).toEqual(peak(46, 750));
  expect(card(45, [[300, 45], [600, 20]]).lowBandWind).toEqual(peak(45, 10));
  const separate = card(10, [[500, 50], [1000, 25], [1500, 46]], 1500);
  expect(separate.lowBandWind).toEqual(peak(50, 500));
  expect(separate.aloftBandWind).toEqual(peak(46, 1500));

  // The low band is anchored to the same cell as the profile even with a different point sample.
  const sampled = observed(7, [[300, 12], [500, 14], [750, 46], [1000, 42]]);
  const point = pointCardValues({ ...sampled, layers: { ...sampled.layers, ...starHour('hazard', 'wind-aloft', 0, {
    'wind-10m-u': 20, 'wind-10m-v': 0
  }, both).layers } }, build);
  expect(point).toMatchObject({ windMps: 20, lowBandWind: null, aloftBandWind: peak(46, 750) });
  expect(card(12, [[15, 0], [600, 60]]).lowBandWind).toEqual(peak(52, 500));
  expect(card(10, [[347, 37], [500, 35]], 87).lowBandWind).toEqual(peak(37, 347));

  // WRF-NZ, 22 Dec 2026 00 UTC, 44.75 S 169.75 E. Strong crest flow lies above the 565 m climb.
  const shallow = observed(10, [[500, 29], [565, 32], [1000, 54], [1500, 80]], 565);
  const frame = { ...shallow, layers: { ...shallow.layers, ...starHour('hazard', 'wind-aloft', 0, {}, STAR_CHECK_WIND_ALOFT).layers } };
  const warned = pointCardValues(frame, build);
  expect(warned.stars?.hazards).toEqual([{ id: 'wind-aloft' }]);
  expect(warned.aloftBandWind).toBeNull();
  expect(warned.aloft?.mps).toBeGreaterThan(10);
  // A profile reading requiring unknown relief or a higher neighbour stays unattributed.
  expect(card(10, [[500, 15], [1000, 42], [1500, 90]]).aloftBandWind).toBeNull();
  expect(card(10, [[500, 48], [1000, 15], [1500, 42], [2500, 90]], 0).aloftBandWind).toBeNull();
  expect(card(10, [[500, 22], [1000, 46], [1500, 60]], 1500, 750).aloftBandWind).toBeNull();
  // Mismatched point and model terrain. Either height reference can put the peak above the shown climb.
  const differing = observed(7, [[500, 14], [750, 55], [1000, 60]]);
  for (const id of ['usable-lift-msl', 'usable-lift-agl']) {
    const layers = { ...differing.layers, [id]: { ...differing.layers[id]!, value: id === 'usable-lift-msl' ? terrainM + 600 : 600 } };
    expect(pointCardValues({ ...differing, layers }, build).aloftBandWind).toBeNull();
  }
  // A missing band, profile gap or unknown ceiling cannot support a peak.
  const missing = starHour('hazard', 'wind-low', 0, {}, both | STAR_CHECK_WIND_PROFILE_MISSING);
  expect(pointCardValues({ ...sampled, layers: { ...sampled.layers, ...missing.layers } }, build).aloftBandWind).toBeUndefined();
  const gap = observed(7, [[300, 12], [500, 14], [750, 46], [1000, 60]]);
  Object.assign(gap.profile.levels[2]!, { uWindMps: null });
  expect(pointCardValues(gap, build).aloftBandWind).toBeNull();
  expect(pointCardValues({ ...sampled, layers: starHour('hazard', 'wind-aloft').layers }, build).aloftBandWind).toBeNull();
  expect(pointCardValues(starHour('hazard', 'wind-aloft'), build).aloftBandWind).toBeUndefined();

  const cap = (kmh: number) => pointCardValues({
    ...sampled, layers: { ...sampled.layers, ...starHour(2, 'wind-aloft').layers },
    profile: observed(7, [[500, 14], [750, kmh], [1000, 15]]).profile
  }, build);
  expect(cap(15).aloftBandWind).toBeNull();
  expect(cap(26).aloftBandWind).toEqual(peak(26, 750));

  // Softened ½★ wind-aloft caution requires >= 36 km/h corroborating peak inside the climb (withholds 18 km/h breeze below a windy ridge).
  const cautionPeak = (kmh: number) => pointCardValues({
    ...sampled, layers: { ...sampled.layers, ...starHour(0.5, 'wind-aloft', 0, {}, STAR_CHECK_WIND_ALOFT).layers },
    profile: observed(7, [[500, 14], [750, kmh], [1000, 15]]).profile
  }, build);
  expect(cautionPeak(18).aloftBandWind).toBeNull();
  expect(cautionPeak(38).aloftBandWind).toEqual(peak(38, 750));
});

it('flags sheared thermals on dry climbing hours and keeps displayed gust >= sustained wind', () => {
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'precip-rate', 'wind-10m-u', 'wind-10m-v', 'wind-gust-10m'] });
  const frame0 = build.manifest.frames[0]!;
  const cell = (value: number | null, status: 'valid' | 'no-usable-lift' = 'valid') => ({ value, status, support: 0, interpolated: false, surfaceId: 'gfs-native' });
  const dryClimbing = {
    ...frame0,
    layers: {
      'usable-lift-msl': cell(2200), 'usable-lift-agl': cell(1000), 'thermal-velocity': cell(2.4),
      'precip-rate': cell(0), 'wind-10m-u': cell(0), 'wind-10m-v': cell(6), 'wind-gust-10m': cell(4.5),
    },
    derived: { buoyancyShearRatio: 0.35 } as never,
  };
  const card = pointCardValues(dryClimbing, build);
  expect(card.sheared).toBe(true);
  // Displayed gust never reads below sustained 10 m wind while launchGustKmh retains the raw published value.
  expect(card.windMps).toBeCloseTo(6, 6);
  expect(card.gustMps).toBeCloseTo(6, 6);
  expect(card.launchGustKmh).toBeCloseTo(4.5 * 3.6, 6);

  // Missing gust keeps gustMps and launchGustKmh null even when sustained wind is present.
  const noGust = pointCardValues({ ...dryClimbing, layers: { ...dryClimbing.layers, 'wind-gust-10m': cell(null) } }, build);
  expect(noGust.windMps).toBeCloseTo(6, 6);
  expect(noGust.gustMps).toBeNull();
  expect(noGust.launchGustKmh).toBeNull();

  // Suppressed when B/S > 0.35, raining, or climb < 0.2 m/s.
  expect(pointCardValues({ ...dryClimbing, derived: { buoyancyShearRatio: 0.36 } as never }, build).sheared).toBeUndefined();
  expect(pointCardValues({ ...dryClimbing, layers: { ...dryClimbing.layers, 'precip-rate': cell(0.2) } }, build).sheared).toBeUndefined();
  const weakClimb = pointCardValues({ ...dryClimbing, layers: { ...dryClimbing.layers, 'thermal-velocity': cell(0.65) } }, build);
  expect(weakClimb.climbMps).toBeGreaterThan(0);
  expect(weakClimb.climbMps).toBeLessThan(0.2);
  expect(weakClimb.sheared).toBeUndefined();
});

it('interpolates wind at MSL and AGL from 10 m anchor across valleys and blocks missing-level gaps', () => {
  const frame0 = fixtureManifestV5().frames[0]!;
  const cell = (value: number | null) => ({ value, status: value === null ? 'unavailable' as const : 'valid' as const, support: 0, interpolated: true, surfaceId: 'gfs-native' });
  const level = (heightM: number | null, uWindMps: number | null, vWindMps: number | null, pressureHpa = 900) => ({
    pressureHpa, heightM, temperatureC: 10, dewPointC: 2, uWindMps, vWindMps, omegaPaS: null
  });
  const valleyFrame = {
    ...frame0,
    layers: { 'wind-10m-u': cell(0), 'wind-10m-v': cell(4) },
    profile: {
      status: 'valid' as const,
      modelTerrainM: 600,
      surfacePressureHpa: 940,
      levels: [
        level(605, 0, 99, 939), // skipped: <= modelTerrainM + 10
        level(810, 0, 12, 915),
        level(1410, 0, 18, 855)
      ]
    }
  };

  // AGL above 600 m model terrain anchors 10 m wind at 610 m MSL: midpoint 710 m MSL (110 m AGL) = 8 m/s from S (180 deg).
  const agl110 = sampleFrameWindAtMsl(valleyFrame, 710, 600);
  expect(agl110?.mps).toBeCloseTo(8, 5);
  expect(agl110?.fromDeg).toBeCloseTo(180, 5);

  // Open-air valley MSL (460 m) above 300 m DEM floor (< 600 m donor terrain) interpolates smoothly from 310 m anchor (4 m/s) to 810 m (12 m/s).
  const valleyMsl = sampleFrameWindAtMsl(valleyFrame, 460, 300);
  expect(valleyMsl?.mps).toBeCloseTo(4 + ((460 - 310) / (810 - 310)) * 8, 5);
  expect(sampleFrameWindAtMsl(valleyFrame, 290, 300)).toBeNull();
  expect(sampleFrameWindAtMsl(valleyFrame, 2600, 600)).toBeNull();

  // Missing wind or missing height blocks its own bracket while preserving valid adjacent brackets above it.
  const gappedFrame = {
    ...valleyFrame,
    profile: {
      ...valleyFrame.profile,
      levels: [
        level(null, 0, 8, 928),
        level(810, 0, 12, 915),
        level(1410, 0, 18, 855)
      ]
    }
  };
  expect(sampleFrameWindAtMsl(gappedFrame, 700, 600)).toBeNull();
  expect(sampleFrameWindAtMsl(gappedFrame, 1110, 600)?.mps).toBeCloseTo(15, 5);
});

it('surfaces 30–35.9 km/h band peaks on ½★–1★ wind-caution hours while suppressing < 36 km/h peaks on 0★ hours (#1022)', () => {
  const b = fixtureBuild();
  const frame0 = b.manifest.frames[0]!;
  const cell = (value: number | null, status: 'valid' | 'no-usable-lift' = 'valid') => ({ value, status, support: 0, interpolated: false, surfaceId: 'gfs-native' });
  const level = (heightM: number, uWindMps: number) => ({
    pressureHpa: 900, heightM, temperatureC: 10, dewPointC: 2, uWindMps, vWindMps: 0, omegaPaS: null
  });
  const halfStarWindLow = starReasonCode({ status: 'valid', stars: 0.7, factor: 'wind-low', flags: 0, checks: 0 })!;
  const zeroStarWindLow = starReasonCode({ status: 'valid', stars: 0, factor: 'no-thermals', flags: 0, checks: 1 })!;
  const profile = { status: 'valid' as const, modelTerrainM: 500, surfacePressureHpa: 955, levels: [level(800, 33 / 3.6), level(1500, 20 / 3.6)] };

  const derived = { ...deriveSoaringViews({ wind10mU: 3, wind10mV: 0 }), effectiveCloudLimitM: null, mixedLayerLclM: null };

  // 0.5★ shown (0.7★ stored) capped by 33 km/h low-band wind surfaces lowBandWind for hazardCue.
  const halfCard = pointCardValues({
    ...frame0,
    layers: { 'usable-lift-msl': cell(1700), 'usable-lift-agl': cell(1200), 'thermal-top-msl': cell(1700), 'thermal-velocity': cell(1.8), 'star-rating': cell(0.5), 'star-rating-reason': cell(halfStarWindLow) },
    profile, derived
  }, b);
  expect(halfCard.stars?.cautions).toEqual(['wind-low']);
  expect(halfCard.lowBandWind?.mps).toBeCloseTo(33 / 3.6, 5);

  // 0★ hour requires >= 36 km/h to surface a band peak.
  const zeroCard = pointCardValues({
    ...frame0,
    layers: { 'usable-lift-msl': cell(null, 'no-usable-lift'), 'usable-lift-agl': cell(null, 'no-usable-lift'), 'star-rating': cell(0), 'star-rating-reason': cell(zeroStarWindLow) },
    profile, derived
  }, b);
  expect(zeroCard.stars?.cautions).toEqual(['wind-low']);
  expect(zeroCard.lowBandWind).toBeNull();
});
