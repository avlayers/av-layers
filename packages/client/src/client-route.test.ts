import { expect, it, vi } from 'vitest';
import { SUPPORT_CLOUD_CAPPED, SUPPORT_CUMULUS, SUPPORT_OVERDEVELOPED } from '@av/contracts';
import { thermalVelocityForNetClimb } from '@av/contracts/units';
import { LENSCHOW_F_MAX, lenschowNormalizedUpdraft, SINK_RATE_MPS, STAR_CHECK_GUSTS, STAR_CHECK_LOW_CLOUD, STAR_CHECK_WIND_ALOFT, STAR_CHECK_WIND_LOW, STAR_CHECK_WIND_PROFILE_MISSING, STAR_FLAG_STORM, STAR_FLAG_WET, finishStarRating, rateStarColumn, shownStars, starReasonCode } from '@av/soaring';
import { reasonCode, starHour } from '~tests/hour-fixture';
import { fixtureBuild } from '~tests/forecast-fixture';
import { hourlyOutlookPointBuild, outlookPointBuild } from '~tests/client-point-fixture';
import { renderedFrames } from '@av/contracts/publication';
import { ApiClient } from './client-api';
import { prepareGridGeometry } from '@av/contracts/geometry';
import { decodeRoutePack, encodeRoutePack, ROUTE_PACK_NULL, routePackCells, routePackDays, routePackNativeCells, routePackSurface, type RoutePack } from '@av/contracts/route-pack';
import { routePackHazardValues, routePackReads, routePackValues, routeSampleValues } from './client-route';

it('uses sampled rain even without a packed gust and keeps sub-threshold gusts clear', () => {
  const sample = (layers: Record<string, number>) => routeSampleValues(starHour(5, 'climb', 0, layers));
  for (const rain of [1, 1.35]) expect(sample({ 'precip-rate': rain }).hazard).toBe('rain');
  for (const gust of [50, 50.4]) expect(sample({ 'wind-gust-10m': gust / 3.6 }).hazard).toBe('gusts');
  expect(sample({ 'precip-rate': 0.99 }).hazard).toBeNull();
  expect(sample({ 'wind-gust-10m': 49.9 / 3.6 })).toMatchObject({ hazard: null, weatherCap: 'gusts' });
  expect(sample({ 'wind-gust-10m': 35.9 / 3.6 })).toMatchObject({ hazard: null, weatherCap: null });
});

it('reads a route sample: lift, net climb, cloud base only under cumulus, BL wind and the hazard', () => {
  const build = fixtureBuild(), cell = (value: number | null, support = 0, status: 'valid' | 'no-usable-lift' | 'hazard' = 'valid') => ({ value, status, support, interpolated: false, surfaceId: 'gfs-native' });
  const sample = (layers: Record<string, ReturnType<typeof cell>>) => routeSampleValues({ ...build.manifest.frames[0], layers } as never);
  const lift = sample({
    'star-rating': cell(3.5), 'star-rating-reason': cell(0), 'usable-lift-msl': cell(2100, SUPPORT_CUMULUS), 'usable-lift-agl': cell(900), 'thermal-velocity': cell(2, SUPPORT_CUMULUS),
    'surface-lcl-msl': cell(2300), 'bl-mean-wind-u': cell(0), 'bl-mean-wind-v': cell(-5)
  });
  expect(lift).toMatchObject({ covered: true, noLift: false, liftMslM: 2100, liftAglM: 900, cloudBaseM: 2300, windFromDeg: 0, windMps: 5, hazard: null });
  expect(lift.climbMps).toBeCloseTo(2 * LENSCHOW_F_MAX - SINK_RATE_MPS);
  const blue = sample({ 'usable-lift-msl': cell(1500), 'thermal-velocity': cell(0.5), 'surface-lcl-msl': cell(2300), 'star-rating': cell(0, 0, 'hazard') });
  expect(blue).toMatchObject({ cloudBaseM: null, climbMps: null, hazard: 'unknown' });
  expect(sample({ 'usable-lift-msl': cell(null, 0, 'no-usable-lift') })).toMatchObject({ covered: true, noLift: true, liftMslM: null });
  expect(sample({})).toMatchObject({ covered: false, hazard: 'hazard-data-missing' });
  expect(sample({ 'usable-lift-msl': cell(2100), 'star-rating': cell(0, 0, 'hazard'), 'star-rating-reason': cell(12) })).toMatchObject({ covered: true, hazard: 'hazard-data-missing' });
  expect(sample({ 'usable-lift-msl': cell(2500), 'thermal-velocity': cell(4), 'star-rating': cell(4.5), 'star-rating-reason': cell(12) })).toMatchObject({ hazard: 'hazard-data-missing' });
  expect(sample({ 'star-rating': cell(4.5) })).toMatchObject({ hazard: 'hazard-data-missing' });
  // Five stars keep the factor they were written with; a factor index this client does not know is no reason.
  expect(sample({ 'usable-lift-msl': cell(2500), 'star-rating': cell(5), 'star-rating-reason': cell(12) })).toMatchObject({ hazard: 'hazard-data-missing' });
  expect(sample({ 'usable-lift-msl': cell(2500), 'star-rating': cell(5), 'star-rating-reason': cell(3) })).toMatchObject({ hazard: null });
  expect(sample({ 'usable-lift-msl': cell(2100), 'star-rating': cell(3), 'star-rating-reason': cell(20) })).toMatchObject({ hazard: 'hazard-data-missing' });
  expect(sample({ 'usable-lift-msl': cell(2100), 'star-rating': cell(0, 0, 'hazard'), 'star-rating-reason': cell(20) })).toMatchObject({ hazard: 'unknown' });
  // A rated hour in a storm's ring (storm flag above the reason) is a hazard, as on the launch marks.
  expect(sample({ 'usable-lift-msl': cell(2100), 'star-rating': cell(1), 'star-rating-reason': cell(13 + (STAR_FLAG_STORM << 5)) })).toMatchObject({ hazard: 'storm-nearby' });
  expect(sample({ 'usable-lift-msl': cell(2100), 'star-rating': cell(2), 'star-rating-reason': cell(3 + (STAR_FLAG_WET << 5)) })).toMatchObject({ hazard: null });
  // A known storm outranks a missing input.
  expect(sample({ 'usable-lift-msl': cell(2100), 'star-rating': cell(1), 'star-rating-reason': cell(12 + (STAR_FLAG_STORM << 5)) })).toMatchObject({ hazard: 'storm-nearby' });
  // A hazard holds where the lift top is missing: the profile shows it red, not as no data.
  expect(sample({ 'star-rating': cell(0, 0, 'hazard') })).toMatchObject({ covered: false, hazard: 'unknown' });
  // Post-sunset night hour (factor 'night', flags 0) still surfaces storm-level = 3 lightning.
  expect(sample({ 'usable-lift-msl': cell(null, 0, 'no-usable-lift'), 'star-rating': cell(0), 'star-rating-reason': cell(0), 'storm-level': cell(3) })).toMatchObject({ covered: true, noLift: true, hazard: 'storm' });
  // Incomplete wind band with a proven 16 m/s gale aloft remains a wind-aloft hazard in route samples even under a low-cloud cap.
  const model = { convectionResolving: false, climbScale: 1, capeFactor: 1, gustWindowH: 0, lowCloudTopHpa: 642 };
  const gale = finishStarRating(rateStarColumn({
    daylight: true, terrainM: 100, reliefM: 0, ridgeM: 100, thermalTopM: 2100, thermalVelocityMps: 2.5,
    effectiveCloudLimitM: 2100, surfaceLclM: 2100, mixedLayerLclM: 2400, saturatedLayerM: 175, thermalTopRhPercent: 60,
    surfacePressureHpa: 1000, wind10mMps: 3, gust10mMps: 5, blMeanWindMps: 4, crestWindMps: 16, lowWindMps: 4,
    nearWindMps: 0, clearWindMps: 16, clearHazardWindMps: 16, windProfileMissing: true, capeJkg: 100, lowCloudPercent: 100
  }, model), 0, 0);
  expect(gale).toMatchObject({ status: 'hazard', factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT | STAR_CHECK_WIND_PROFILE_MISSING | STAR_CHECK_LOW_CLOUD });
  expect(routeSampleValues({ layers: { 'usable-lift-msl': cell(1900), 'star-rating': cell(0, 0, 'hazard'), 'star-rating-reason': cell(starReasonCode(gale)!) } } as never, build))
    .toMatchObject({ covered: true, hazard: 'wind-aloft' });
});

it('reads storm-level from v2 packs and stays compatible with retained v2 packs that omit it', () => {
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'star-rating', 'star-rating-reason', 'storm-level'] });
  const point = prepareGridGeometry(routePackSurface(build.manifest.surfaces)!.grid).gridToGeographic(0, 0)!, frame = build.manifest.frames[0]!.id;
  const { reads, packs } = routePackReads(build, [{ ...point, frame }]);
  const withStorm = decodeRoutePack(encodeRoutePack({
    version: 2, buildId: build.manifest.buildId, block: [0, 0], columns: 1, rows: 1, frames: [frame],
    layers: ['usable-lift-msl'], scales: [1], values: new Int16Array([2000]), flags: new Uint8Array(1),
    native: { cells: [reads[0]!.nativeCell!], layers: ['star-rating', 'star-rating-reason', 'storm-level'], scales: [100, 100, 100], values: new Int16Array([0, 0, 300]), flags: new Uint8Array(3) }
  }));
  expect(routePackValues(build, reads[0]!, new Map([[packs[0]!.key, withStorm]]))).toMatchObject({ covered: true, hazard: 'storm' });
  // Retained v2 pack without storm-level continues to read cleanly without marking hazard-data-missing.
  const withoutStorm = decodeRoutePack(encodeRoutePack({
    version: 2, buildId: build.manifest.buildId, block: [0, 0], columns: 1, rows: 1, frames: [frame],
    layers: ['usable-lift-msl'], scales: [1], values: new Int16Array([2000]), flags: new Uint8Array(1),
    native: { cells: [reads[0]!.nativeCell!], layers: ['star-rating', 'star-rating-reason'], scales: [100, 100], values: new Int16Array([400, 300]), flags: new Uint8Array(2) }
  }));
  expect(routePackValues(build, reads[0]!, new Map([[packs[0]!.key, withoutStorm]]))).toMatchObject({ covered: true, liftMslM: 2000, hazard: null });
});

it('preserves simultaneous wind and gust warnings in both v2 readers', () => {
  const build = fixtureBuild({ model: 'icon-eu', layers: ['usable-lift-msl', 'usable-lift-agl', 'star-rating', 'star-rating-reason', 'storm-level', 'wind-gust-10m'] });
  const point = prepareGridGeometry(routePackSurface(build.manifest.surfaces)!.grid).gridToGeographic(0, 0)!;
  const frame = build.manifest.frames[0]!.id, { reads, packs } = routePackReads(build, [{ ...point, frame }]);
  const code = reasonCode('wind-low', 0, STAR_CHECK_WIND_LOW | STAR_CHECK_GUSTS);
  const pack = decodeRoutePack(encodeRoutePack({
    version: 2, buildId: build.manifest.buildId, block: [0, 0], columns: 1, rows: 1, frames: [frame],
    layers: ['usable-lift-msl'], scales: [1], values: new Int16Array([2000]), flags: new Uint8Array(1),
    native: { cells: [reads[0]!.nativeCell!], layers: ['star-rating', 'star-rating-reason', 'storm-level'], scales: [1, 1, 1],
      values: Int16Array.of(0, code, 0), flags: Uint8Array.of(1, 0, 0) }
  }));
  const byKey = new Map([[packs[0]!.key, pack]]);
  for (const read of [routePackValues, routePackHazardValues]) {
    expect(read(build, reads[0]!, byKey)).toMatchObject({ covered: true, hazard: 'wind-low', otherHazards: ['gusts'] });
  }
});

it.each([1, 2] as const)('matches profile hazards on every frame of a v%i pack', version => {
  const base = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'star-rating', 'star-rating-reason', 'storm-level', 'precip-rate'] });
  const frames = Array.from({ length: 6 }, (_, i) => ({
    ...base.manifest.frames[0]!, id: 'f' + i, validTime: new Date(Date.UTC(2026, 1, 2, 8 + i)).toISOString()
  }));
  const build = { ...base, manifest: { ...base.manifest, frames } };
  const point = prepareGridGeometry(routePackSurface(build.manifest.surfaces)!.grid).gridToGeographic(0, 0)!;
  const { reads, packs } = routePackReads(build, frames.map(({ id }) => ({ ...point, frame: id })));
  const native = {
    cells: [reads[0]!.nativeCell!], layers: ['storm-level', 'star-rating-reason', 'star-rating'] as const, scales: [1, 1, 1],
    values: Int16Array.from([
      0, 0, 0, 3, 0, 0,
      0, 3 + (STAR_FLAG_WET << 5), starReasonCode({ status: 'valid', stars: 2, factor: 'gusts', checks: STAR_CHECK_LOW_CLOUD, flags: 0 })!, 0, 3, 3,
      0, 4, 2, 0, 5, 4
    ]), flags: new Uint8Array(18)
  };
  const pack: RoutePack = {
    version, buildId: build.manifest.buildId, block: [0, 0], columns: 1, rows: 1, frames: frames.map(f => f.id),
    layers: ['precip-rate', 'usable-lift-msl', 'usable-lift-agl', 'sfc-temp-c', ...native.layers], scales: [1, 1, 1, 1, ...native.scales],
    values: Int16Array.from([0, 0, 0, 0, 2, 0, ...Array(18).fill(20), ...native.values]), flags: new Uint8Array(42),
    ...(version === 2 ? { native } : {})
  };
  pack.flags[11] = 2;
  pack.flags[17] = 1;
  const byKey = new Map([[packs[0]!.key, pack]]);
  for (const read of reads) {
    const { covered, night, lowCloud, hazard, advisories, weatherCap, surfaceTempC } = routePackValues(build, read, byKey)!;
    expect(surfaceTempC).toBe(20);
    expect(routePackHazardValues(build, read, byKey)).toMatchObject({ covered, night, lowCloud, hazard, advisories, weatherCap, surfaceTempC: null });
  }
});

it('negotiates native categories and only falls back for an unsupported version query', async () => {
  const build = fixtureBuild(), grid = routePackSurface(build.manifest.surfaces)!.grid;
  const [columns, rows] = routePackCells(grid, [0, 0]), all = renderedFrames(build.manifest);
  const frames = all.slice(0, routePackDays(all, grid)[0]![1]).map(f => f.id);
  const legacy: RoutePack = { version: 1, buildId: build.manifest.buildId, block: [0, 0], columns, rows, layers: [], frames, scales: [], values: new Int16Array(), flags: new Uint8Array() };
  const bytes = encodeRoutePack(legacy);
  const fetchImpl = vi.fn<typeof fetch>(async input => String(input).endsWith('&version=2')
    ? Response.json({ title: 'invalid-query', detail: 'Unknown query parameter: version' }, { status: 400 })
    : new Response(bytes as Uint8Array<ArrayBuffer>));
  const api = new ApiClient({ baseUrl: 'https://api.test', fetchImpl, now: () => Date.parse(build.manifest.createdAt) });
  expect((await api.routePack(build, [0, 0], 0)).version).toBe(1);
  expect(fetchImpl.mock.calls.map(call => String(call[0]).split('?')[1])).toEqual(['block=0,0&day=0&version=2', 'block=0,0&day=0']);
  fetchImpl.mockClear();
  fetchImpl.mockImplementation(async () => Response.json({ title: 'invalid-parameter', detail: 'Invalid route pack' }, { status: 400 }));
  await expect(api.routePack(build, [0, 0], 0)).rejects.toThrow('Invalid route pack');
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  for (const corrupt of [legacy, { ...legacy, version: 2 as const, frames: frames.map(() => 'wrong') }, { ...legacy, version: 2 as const, columns: columns + 1 }]) {
    fetchImpl.mockImplementation(async () => new Response(encodeRoutePack(corrupt) as Uint8Array<ArrayBuffer>));
    await expect(api.routePack(build, [0, 0], 0)).rejects.toThrow('route pack does not match pinned');
  }
  fetchImpl.mockImplementation(async () => new Response(bytes as Uint8Array<ArrayBuffer>, { headers: { 'x-av-device': '1' } }));
  expect((await api.routePack(build, [0, 0], 0)).version).toBe(1);
});

it('leaves malformed native categories unknown without rejecting the route', () => {
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'star-rating', 'star-rating-reason'] });
  const point = prepareGridGeometry(routePackSurface(build.manifest.surfaces)!.grid).gridToGeographic(0, 0)!, frame = build.manifest.frames[0]!.id;
  const { reads, packs } = routePackReads(build, [{ ...point, frame }]);
  const pack = decodeRoutePack(encodeRoutePack({
    version: 2, buildId: build.manifest.buildId, block: [0, 0], columns: 1, rows: 1, frames: [frame],
    layers: ['usable-lift-msl'], scales: [1], values: new Int16Array([2000]), flags: new Uint8Array(1),
    native: { cells: [0], layers: ['star-rating', 'star-rating-reason'], scales: [100, 100], values: new Int16Array([ROUTE_PACK_NULL, 0]), flags: new Uint8Array(2) }
  }));
  expect(routePackValues(build, reads[0]!, new Map([[packs[0]!.key, pack]])))
    .toMatchObject({ covered: true, liftMslM: 2000, hazard: 'hazard-data-missing' });
});

it('keeps a legacy hazard across a mixed-version block seam on a factor-one grid', () => {
  const build = fixtureBuild({ model: 'av-wrf', layers: ['usable-lift-msl', 'usable-lift-agl', 'star-rating', 'star-rating-reason'] });
  const grid = build.manifest.surfaces.find(surface => surface.kind === 'native')!.grid;
  build.manifest.surfaces.find(surface => surface.kind === 'fine')!.grid = grid;
  const point = prepareGridGeometry(grid).gridToGeographic(15.25, 8)!, frame = build.manifest.frames[0]!.id;
  const { reads, packs } = routePackReads(build, [{ ...point, frame }]);
  const legacy: RoutePack = {
    version: 1, buildId: build.manifest.buildId, block: [0, 0], columns: 16, rows: 16, frames: [frame],
    layers: ['star-rating', 'star-rating-reason'], scales: [100, 100],
    values: new Int16Array(512).fill(1400, 256), flags: new Uint8Array(512).fill(1, 0, 256)
  };
  const cells = routePackNativeCells(grid, grid, [1, 0]);
  const current: RoutePack = {
    version: 2, buildId: build.manifest.buildId, block: [1, 0], columns: 16, rows: 16, frames: [frame],
    layers: [], scales: [], values: new Int16Array(), flags: new Uint8Array(),
    native: { cells, layers: ['star-rating', 'star-rating-reason'], scales: [100, 100], values: new Int16Array(cells.length * 2).fill(100), flags: new Uint8Array(cells.length * 2) }
  };
  const read = () => routePackValues(build, reads[0]!, new Map([
    [packs[0]!.key, decodeRoutePack(encodeRoutePack(legacy))], [packs[1]!.key, decodeRoutePack(encodeRoutePack(current))]
  ]));
  expect(read()?.hazard).toBe('unknown');
  legacy.flags.fill(0);
  expect(read()?.hazard).toBe('hazard-data-missing');
  legacy.flags.fill(1, 0, 256); legacy.values.fill(1200, 256);
  expect(read()?.hazard).toBe('hazard-data-missing');
});

it('reads route packs over the map frames and nothing at an outlook frame', () => {
  const build = outlookPointBuild(), map = renderedFrames(build.manifest), grid = routePackSurface(build.manifest.surfaces)!.grid;
  const days = routePackDays(map, grid), point = prepareGridGeometry(grid).gridToGeographic(grid.width / 2, grid.height / 2)!;
  expect(days.at(-1)![0] + days.at(-1)![1]).toBe(40);
  const { reads, packs } = routePackReads(build, map.map(frame => ({ ...point, frame: frame.id })));
  reads.forEach((read, index) => {
    const day = days.findIndex(([first, count]) => index < first + count);
    expect(read).toMatchObject({ frameId: map[index]!.id, frame: index - days[day]![0] });
    expect(read!.neighbours.every(neighbour => neighbour.pack.endsWith(`,${day}`))).toBe(true);
  });
  expect(new Set(packs.map(pack => pack.day))).toEqual(new Set(days.keys()));
  expect(routePackReads(build, build.manifest.frames.slice(40).map(frame => ({ ...point, frame: frame.id })))).toEqual({ reads: Array(32).fill(null), packs: [] });
});

it('rejects a same-build, same-size pack for the next day and admits a corrected retry', async () => {
  const build = hourlyOutlookPointBuild(), grid = routePackSurface(build.manifest.surfaces)!.grid;
  const [columns, rows] = routePackCells(grid, [0, 0]), all = renderedFrames(build.manifest);
  const days = routePackDays(all, grid), day = days.findIndex(([, n], i) => n === days[i + 1]?.[1]);
  expect(day).toBeGreaterThanOrEqual(0);
  let served = day + 1;
  const api = new ApiClient({ baseUrl: 'https://api.test', now: () => Date.parse(build.manifest.createdAt), fetchImpl: async () => {
    const [start, count] = days[served]!;
    return new Response(encodeRoutePack({
      version: 2, buildId: build.manifest.buildId, block: [0, 0], columns, rows, layers: [], scales: [],
      frames: all.slice(start, start + count).map(f => f.id), values: new Int16Array(), flags: new Uint8Array()
    }) as Uint8Array<ArrayBuffer>);
  } });
  await expect(api.routePack(build, [0, 0], day)).rejects.toThrow('route pack does not match pinned');
  served = day;
  expect((await api.routePack(build, [0, 0], day)).frames[0]).toBe(all[days[day]![0]]!.id);
});

it('rejects a different build even with the former offline cycle header', async () => {
  const build = fixtureBuild(), bytes = encodeRoutePack({
    version: 2, buildId: 'other-build', block: [0, 0], columns: 1, rows: 1, frames: [build.manifest.frames[0]!.id],
    layers: ['usable-lift-msl'], scales: [1], values: new Int16Array([1800]), flags: new Uint8Array(1)
  });
  const api = new ApiClient({
    baseUrl: 'https://api.test', now: () => Date.parse(build.manifest.createdAt),
    fetchImpl: async () => new Response(bytes as Uint8Array<ArrayBuffer>, { headers: { 'x-av-device': '1', 'x-av-cycle': build.manifest.cycle } })
  });
  await expect(api.routePack(build, [0, 0], 0)).rejects.toThrow('route pack does not match pinned build or block');
});

it('clips route sample climb to the subcloud LCL envelope with terrain-datum safety (#486)', () => {
  const cell = (value: number, support = 0, surfaceId = 'gfs-fine') => ({ value, status: 'valid' as const, support, interpolated: false, surfaceId });
  const wStar = thermalVelocityForNetClimb(2.44), groundM = 500;
  // Cloud base meeting terrain (ground 400 m, dry top 2,400 m, SUPPORT_CUMULUS LCL 400 m, w* = 2.25 m/s) clips climbMps to null (#695).
  expect(routeSampleValues({ layers: {
    'usable-lift-msl': cell(2400), 'usable-lift-agl': cell(2000),
    'thermal-velocity': cell(2.25, SUPPORT_CUMULUS, 'gfs-native'),
    'surface-lcl-msl': cell(400, 0, 'gfs-native'),
  } })).toMatchObject({ covered: true, noLift: false, cloudBaseM: 400, wStarMps: 2.25, climbMps: null });
  // Shallow cap: 3.83 m AGL LCL beneath 2,400 m dry depth clips subcloud net climb to null.
  expect(routeSampleValues({ layers: {
    'usable-lift-msl': cell(groundM + 2400), 'usable-lift-agl': cell(2400),
    'thermal-velocity': cell(wStar, SUPPORT_CLOUD_CAPPED, 'gfs-native'),
    'surface-lcl-msl': cell(groundM + 3.83, 0, 'gfs-native'),
  } })).toMatchObject({ covered: true, noLift: false, cloudBaseM: groundM + 3.83, climbMps: null });
  // Intermediate 150 m AGL LCL clips climb below the unconstrained +2.44 m/s peak.
  expect(routeSampleValues({ layers: {
    'usable-lift-msl': cell(groundM + 2400), 'usable-lift-agl': cell(2400),
    'thermal-velocity': cell(wStar, SUPPORT_CUMULUS, 'gfs-native'),
    'surface-lcl-msl': cell(groundM + 150, 0, 'gfs-native'),
  } }).climbMps).toBeCloseTo(wStar * lenschowNormalizedUpdraft(150 / 2400) - SINK_RATE_MPS, 6);
  // Deep cap: 1,009 m AGL LCL (> 750 m peak height) preserves the full +2.44 m/s peak.
  expect(routeSampleValues({ layers: {
    'usable-lift-msl': cell(groundM + 2400), 'usable-lift-agl': cell(2400),
    'thermal-velocity': cell(wStar, SUPPORT_CUMULUS, 'gfs-native'),
    'surface-lcl-msl': cell(groundM + 1009, 0, 'gfs-native'),
  } }).climbMps).toBeCloseTo(2.44, 6);
  // Unequal model/fine terrain controls (Coronet / Wānaka saved-column ratios) avoid false cross-datum clipping.
  expect(routeSampleValues({ layers: {
    'usable-lift-msl': cell(1890), 'usable-lift-agl': cell(816.6),
    'thermal-velocity': cell(1.637, SUPPORT_CUMULUS | SUPPORT_CLOUD_CAPPED, 'gfs-native'),
    'thermal-top-msl': cell(1871, 0, 'gfs-native'), 'surface-lcl-msl': cell(1630, 0, 'gfs-native'),
  } }).climbMps).toBeCloseTo(1.637 * LENSCHOW_F_MAX - SINK_RATE_MPS, 6);
  expect(routeSampleValues({ layers: {
    'usable-lift-msl': cell(2437), 'usable-lift-agl': cell(2096),
    'thermal-velocity': cell(2.395, SUPPORT_CUMULUS | SUPPORT_CLOUD_CAPPED, 'gfs-native'),
    'thermal-top-msl': cell(2548, 0, 'gfs-native'), 'surface-lcl-msl': cell(1727, 0, 'gfs-native'),
  } }).climbMps).toBeCloseTo(2.395 * LENSCHOW_F_MAX - SINK_RATE_MPS, 6);
});

it('exposes lowCloud from star-rating factor without fabricating a cloud base (#474)', () => {
  const build = fixtureBuild();
  const cell = (value: number | null, support = 0, status: 'valid' | 'no-usable-lift' | 'hazard' = 'valid') => ({ value, status, support, interpolated: false, surfaceId: 'gfs-native' });
  const model = { convectionResolving: false, climbScale: 1, capeFactor: 1, gustWindowH: 0, lowCloudTopHpa: 642 };
  const wStar = thermalVelocityForNetClimb(2.6);

  // Trapped stratus deck (100% low cloud, 262 m saturated layer) beneath a dry 2,600 m convective profile (+2.6 m/s).
  const stratus = finishStarRating(rateStarColumn({
    daylight: true, terrainM: 350, reliefM: 0, ridgeM: 350, thermalTopM: 2600, thermalVelocityMps: wStar,
    effectiveCloudLimitM: 2600, surfaceLclM: 2600, mixedLayerLclM: 2800, saturatedLayerM: 262, thermalTopRhPercent: 45,
    surfacePressureHpa: 975, wind10mMps: 2, gust10mMps: 4, blMeanWindMps: 3, crestWindMps: 4, lowWindMps: 3,
    nearWindMps: 2, clearWindMps: 4, clearHazardWindMps: 4, windProfileMissing: false, capeJkg: 50, lowCloudPercent: 100
  }, model), 0, 0);
  expect(stratus).toMatchObject({ status: 'valid', stars: 1, factor: 'low-cloud' });
  const stratusSample = routeSampleValues({ layers: {
    'usable-lift-msl': cell(2600), 'usable-lift-agl': cell(2250), 'thermal-velocity': cell(wStar),
    'thermal-top-msl': cell(2600), 'surface-lcl-msl': cell(2600), 'cloud-cover-low': cell(100),
    'star-rating': cell(stratus.stars), 'star-rating-reason': cell(starReasonCode(stratus)!)
  } } as never, build);
  expect(stratusSample).toMatchObject({ covered: true, noLift: false, liftMslM: 2600, cloudBaseM: null, overdeveloped: false, lowCloud: true, hazard: null });
  expect(stratusSample.climbMps).toBeCloseTo(2.6, 4);

  // Blue-thermal control (4★, factor: 'climb') leaves lowCloud false.
  const blueReason = starReasonCode({ status: 'valid', stars: 4, factor: 'climb', checks: 0, flags: 0 })!;
  expect(routeSampleValues({ layers: {
    'usable-lift-msl': cell(2600), 'usable-lift-agl': cell(2250), 'thermal-velocity': cell(wStar),
    'star-rating': cell(4), 'star-rating-reason': cell(blueReason)
  } } as never, build)).toMatchObject({ lowCloud: false, hazard: null });

  // Near-saturation low LCL (204 m MSL) carries its parcel cloud base with lowCloud false.
  expect(routeSampleValues({ layers: {
    'usable-lift-msl': cell(204, SUPPORT_CLOUD_CAPPED), 'usable-lift-agl': cell(104), 'thermal-velocity': cell(wStar, SUPPORT_CLOUD_CAPPED),
    'surface-lcl-msl': cell(204), 'star-rating': cell(2), 'star-rating-reason': cell(blueReason)
  } } as never, build)).toMatchObject({ cloudBaseM: 204, lowCloud: false, hazard: null });

  // Missing or unrated star reason keeps lowCloud false.
  expect(routeSampleValues({ layers: { 'usable-lift-msl': cell(2600) } } as never, build)).toMatchObject({ lowCloud: false, hazard: 'hazard-data-missing' });
});

it('retains RouteSampleValues.lowCloud across lower or tying caps and round-trips bit 12 through RoutePack (#689)', () => {
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'star-rating', 'star-rating-reason'] });
  const cell = (value: number | null, support = 0, status: 'valid' | 'no-usable-lift' | 'hazard' = 'valid') => ({ value, status, support, interpolated: false, surfaceId: 'gfs-native' });
  const model = { convectionResolving: false, climbScale: 1, capeFactor: 1, gustWindowH: 0, lowCloudTopHpa: 642 };
  const baseInput = {
    daylight: true, terrainM: 500, reliefM: 0, ridgeM: 500, thermalTopM: 3500, thermalVelocityMps: 2.6,
    effectiveCloudLimitM: 2500, surfaceLclM: 3100, mixedLayerLclM: 3800, saturatedLayerM: 975, thermalTopRhPercent: 60,
    surfacePressureHpa: 950, wind10mMps: 10 / 3.6, gust10mMps: 15 / 3.6, blMeanWindMps: 10 / 3.6, crestWindMps: 0,
    lowWindMps: 0, nearWindMps: 0, clearWindMps: 10 / 3.6, clearHazardWindMps: 10 / 3.6, capeJkg: 150, lowCloudPercent: 95
  };

  // Lowering climb (w* = 1.1 m/s -> climb 1½★), dry depth (650 m AGL -> height 1½★), adding 0.6 mm/h rain or 38 km/h gusts
  // beats capF = 2★ yet preserves STAR_CHECK_LOW_CLOUD and RouteSampleValues.lowCloud === true.
  const cases = [
    ['climb', finishStarRating(rateStarColumn({ ...baseInput, thermalVelocityMps: 1.1, effectiveCloudLimitM: 2000 }, model), 0, 0)],
    ['height', finishStarRating(rateStarColumn({ ...baseInput, thermalVelocityMps: 1.8, effectiveCloudLimitM: 1150 }, model), 0, 0)],
    ['rain', finishStarRating(rateStarColumn(baseInput, model), 0.6, 0)],
    ['gusts', finishStarRating(rateStarColumn({ ...baseInput, gust10mMps: 38 / 3.6 }, model), 0, 0)]
  ] as const;
  for (const [expectedFactor, rating] of cases) {
    expect(rating.factor).toBe(expectedFactor);
    expect(rating.checks & STAR_CHECK_LOW_CLOUD).toBe(STAR_CHECK_LOW_CLOUD);
    const sample = routeSampleValues({ layers: {
      'usable-lift-msl': cell(2000), 'usable-lift-agl': cell(1500),
      'star-rating': cell(rating.stars), 'star-rating-reason': cell(starReasonCode(rating)!)
    } } as never, build);
    expect(sample.lowCloud).toBe(true);
  }

  // Round-trip through encodeRoutePack / decodeRoutePack (Int16Array at scale = 1), including max reason code 8176.
  const climbCode = starReasonCode(cases[0]![1])!;
  expect(climbCode).toBeGreaterThanOrEqual(4096);
  expect(climbCode).toBeLessThanOrEqual(8176);
  const point = prepareGridGeometry(routePackSurface(build.manifest.surfaces)!.grid).gridToGeographic(0, 0)!, frame = build.manifest.frames[0]!.id;
  const { reads, packs } = routePackReads(build, [{ ...point, frame }]);
  const pack = decodeRoutePack(encodeRoutePack({
    version: 2, buildId: build.manifest.buildId, block: [0, 0], columns: 1, rows: 1, frames: [frame],
    layers: ['usable-lift-msl'], scales: [1], values: new Int16Array([2000]), flags: new Uint8Array(1),
    native: { cells: [reads[0]!.nativeCell!], layers: ['star-rating', 'star-rating-reason'], scales: [100, 1], values: new Int16Array([150, climbCode]), flags: new Uint8Array(2) }
  }));
  expect(pack.native!.values[1]).toBe(climbCode);
  expect(routePackValues(build, reads[0]!, new Map([[packs[0]!.key, pack]]))).toMatchObject({ covered: true, lowCloud: true, hazard: null });

  // Max reason code (8176) round-trips losslessly in Int16Array at scale = 1.
  const maxPack = decodeRoutePack(encodeRoutePack({
    version: 2, buildId: build.manifest.buildId, block: [0, 0], columns: 1, rows: 1, frames: [frame],
    layers: ['usable-lift-msl'], scales: [1], values: new Int16Array([2000]), flags: new Uint8Array(1),
    native: { cells: [reads[0]!.nativeCell!], layers: ['star-rating', 'star-rating-reason'], scales: [100, 1], values: new Int16Array([0, 8176]), flags: new Uint8Array(2) }
  }));
  expect(maxPack.native!.values[1]).toBe(8176);

  // Retained v12 build ignores bit 12 and keeps factor === 'low-cloud' fallback.
  const v12 = { ...build, manifest: { ...build.manifest, descriptors: { ...build.manifest.descriptors, layers: { ...build.manifest.descriptors.layers,
    'star-rating': { ...build.manifest.descriptors.layers['star-rating'], methodId: 'native-star-rating-v12' } } } } };
  expect(routeSampleValues({ layers: {
    'usable-lift-msl': cell(2000), 'star-rating': cell(1.5), 'star-rating-reason': cell(climbCode)
  } } as never, v12).lowCloud).toBe(false);
  expect(routeSampleValues({ layers: {
    'usable-lift-msl': cell(2000), 'star-rating': cell(2), 'star-rating-reason': cell(starReasonCode({ status: 'valid', stars: 2, factor: 'low-cloud', flags: 0, checks: 0 })!)
  } } as never, v12).lowCloud).toBe(true);
});

it('refuses to interpolate route-pack neighbours from mismatched builds (#542)', () => {
  const base = fixtureBuild({ model: 'av-wrf', layers: ['usable-lift-msl', 'usable-lift-agl', 'star-rating', 'star-rating-reason'] });
  const baseMs = Date.parse('2026-12-03T00:00:00.000Z');
  const frames = Array.from({ length: 16 }, (_, h) => ({
    ...base.manifest.frames[0]!,
    id: `f${String(h).padStart(3, '0')}`,
    validTime: new Date(baseMs + h * 3_600_000).toISOString()
  }));
  const pinned = { ...base, manifest: { ...base.manifest, buildId: 'build-00z', cycle: '2026-12-03T00:00:00.000Z', frames } };
  const grid = routePackSurface(pinned.manifest.surfaces)!.grid;
  const point = prepareGridGeometry(grid).gridToGeographic(15.25, 8)!;
  const { reads, packs } = routePackReads(pinned, [{ ...point, frame: 'f012' }]);
  expect(packs).toHaveLength(2);
  const days = routePackDays(frames, grid), [dayStart, dayCount] = days[packs[0]!.day]!;
  const dayFrames = frames.slice(dayStart, dayStart + dayCount).map(f => f.id);
  const makePack = (block: readonly [number, number], value: number): RoutePack => ({
    version: 2, buildId: pinned.manifest.buildId, block, columns: 16, rows: 16, frames: dayFrames,
    layers: ['usable-lift-msl'], scales: [1],
    values: new Int16Array(dayCount * 256).fill(value), flags: new Uint8Array(dayCount * 256)
  });
  const left00 = makePack(packs[0]!.block, 1800), right00 = makePack(packs[1]!.block, 2200);
  const values = (left: RoutePack, right: RoutePack) => routePackValues(pinned, reads[0]!, new Map([[packs[0]!.key, left], [packs[1]!.key, right]]));
  expect(values(left00, right00)?.liftMslM).toBeCloseTo(1900, 4);
  const other = { ...right00, buildId: 'rerun' };
  expect(values(left00, other)).toBeNull();
  expect(values({ ...left00, buildId: 'rerun' }, other)).toBeNull();
  expect(values(left00, { ...right00, frames: ['f000'] })).toBeNull();
});

it('propagates storm-risk and unstable advisories on RouteSampleValues while keeping storm hazards distinct (#557)', () => {
  const build = fixtureBuild();
  const cell = (value: number | null, support = 0, status: 'valid' | 'no-usable-lift' | 'hazard' = 'valid') => ({ value, status, support, interpolated: false, surfaceId: 'gfs-native' });
  const model = { convectionResolving: false, climbScale: 1, capeFactor: 1, gustWindowH: 0, lowCloudTopHpa: 642 };
  const wStar = thermalVelocityForNetClimb(2.6);

  // Zero-rain CAPE 900 J/kg with deep cumulus: valid storms-limited rating with unstable + storm-risk advisories.
  const dryCap = finishStarRating(rateStarColumn({
    daylight: true, terrainM: 500, reliefM: 0, ridgeM: 500, thermalTopM: 2800, thermalVelocityMps: wStar,
    effectiveCloudLimitM: 2800, surfaceLclM: 1800, mixedLayerLclM: 1800, saturatedLayerM: 0, thermalTopRhPercent: 60,
    surfacePressureHpa: 950, wind10mMps: 2, gust10mMps: 4, blMeanWindMps: 3, crestWindMps: 4, lowWindMps: 3,
    nearWindMps: 2, clearWindMps: 4, clearHazardWindMps: 4, windProfileMissing: false, capeJkg: 900, lowCloudPercent: 20
  }, model), 0, 0);
  expect(dryCap).toMatchObject({ status: 'valid', factor: 'storms' });
  const drySample = routeSampleValues({ layers: {
    'usable-lift-msl': cell(2600), 'usable-lift-agl': cell(2100), 'thermal-velocity': cell(wStar),
    'precip-rate': cell(0), 'star-rating': cell(dryCap.stars), 'star-rating-reason': cell(starReasonCode(dryCap)!)
  } } as never, build);
  expect(drySample).toMatchObject({ covered: true, hazard: null, precipMmHr: 0, advisories: ['unstable', 'storm-risk'] });

  // Precipitation-supported storm hazard stays a direct hazard (never downgraded).
  const wetStorm = finishStarRating(rateStarColumn({
    daylight: true, terrainM: 500, reliefM: 0, ridgeM: 500, thermalTopM: 2800, thermalVelocityMps: wStar,
    effectiveCloudLimitM: 2800, surfaceLclM: 1800, mixedLayerLclM: 1800, saturatedLayerM: 0, thermalTopRhPercent: 88,
    surfacePressureHpa: 950, wind10mMps: 2, gust10mMps: 4, blMeanWindMps: 3, crestWindMps: 4, lowWindMps: 3,
    nearWindMps: 2, clearWindMps: 4, clearHazardWindMps: 4, windProfileMissing: false, capeJkg: 1300, lowCloudPercent: 20
  }, model), 0.5, 0);
  expect(wetStorm).toMatchObject({ status: 'hazard', factor: 'storm' });
  const wetSample = routeSampleValues({ layers: {
    'usable-lift-msl': cell(2600), 'usable-lift-agl': cell(2100), 'thermal-velocity': cell(wStar),
    'precip-rate': cell(0.5), 'star-rating': cell(null, 0, 'hazard'), 'star-rating-reason': cell(starReasonCode(wetStorm)!)
  } } as never, build);
  expect(wetSample).toMatchObject({ covered: true, hazard: 'storm', precipMmHr: 0.5 });

  // Benign blue-thermal control carries no advisories.
  const blueReason = starReasonCode({ status: 'valid', stars: 4, factor: 'climb', checks: 0, flags: 0 })!;
  expect(routeSampleValues({ layers: {
    'usable-lift-msl': cell(2600), 'usable-lift-agl': cell(2100), 'thermal-velocity': cell(wStar),
    'star-rating': cell(4), 'star-rating-reason': cell(blueReason)
  } } as never, build)).toMatchObject({ hazard: null, advisories: [] });

  // Version 1 fine route packs clear resampled advisories when downgrading to hazard-data-missing.
  const v1Build = fixtureBuild({ model: 'av-wrf', layers: ['usable-lift-msl', 'usable-lift-agl', 'star-rating', 'star-rating-reason'] });
  const v1Grid = v1Build.manifest.surfaces.find(surface => surface.kind === 'native')!.grid;
  v1Build.manifest.surfaces.find(surface => surface.kind === 'fine')!.grid = v1Grid;
  const v1Point = prepareGridGeometry(v1Grid).gridToGeographic(4, 4)!, v1Frame = v1Build.manifest.frames[0]!.id;
  const { reads: v1Reads, packs: v1Packs } = routePackReads(v1Build, [{ ...v1Point, frame: v1Frame }]);
  const v1Values = new Int16Array(512);
  v1Values.fill(Math.round(dryCap.stars! * 100), 0, 256);
  v1Values.fill(starReasonCode(dryCap)! * 100, 256, 512);
  const v1Pack = decodeRoutePack(encodeRoutePack({
    version: 1, buildId: v1Build.manifest.buildId, block: v1Packs[0]!.block, columns: 16, rows: 16, frames: [v1Frame],
    layers: ['star-rating', 'star-rating-reason'], scales: [100, 100], values: v1Values, flags: new Uint8Array(512)
  }));
  expect(routePackValues(v1Build, v1Reads[0]!, new Map([[v1Packs[0]!.key, v1Pack]]))).toMatchObject({ hazard: 'hazard-data-missing', advisories: [] });
});

it('exposes night from star-rating factor while preserving positive lift fields and hazards (#562)', () => {
  const build = fixtureBuild();
  const cell = (value: number | null, support = 0, status: 'valid' | 'no-usable-lift' | 'hazard' = 'valid') => ({ value, status, support, interpolated: false, surfaceId: 'gfs-native' });
  const model = { convectionResolving: false, climbScale: 1, capeFactor: 1, gustWindowH: 0, lowCloudTopHpa: 642 };
  const wStar = thermalVelocityForNetClimb(2.0);
  const baseColumn = {
    daylight: false, terrainM: 500, reliefM: 0, ridgeM: 500, thermalTopM: 2500, thermalVelocityMps: wStar,
    effectiveCloudLimitM: 2500, surfaceLclM: 2500, mixedLayerLclM: 2700, saturatedLayerM: 0, thermalTopRhPercent: 45,
    surfacePressureHpa: 950, wind10mMps: 2, gust10mMps: 4, blMeanWindMps: 3, crestWindMps: 4, lowWindMps: 3,
    nearWindMps: 2, clearWindMps: 4, clearHazardWindMps: 4, windProfileMissing: false, capeJkg: 50, lowCloudPercent: 10
  };

  // Final daylight flux interval ending after sunset: factor === 'night' with positive w* still marks night: true.
  const nightRated = finishStarRating(rateStarColumn(baseColumn, model), 0, 0);
  expect(nightRated).toMatchObject({ status: 'valid', stars: 0, factor: 'night' });
  const nightSample = routeSampleValues({ layers: {
    'usable-lift-msl': cell(2500), 'usable-lift-agl': cell(2000), 'thermal-velocity': cell(wStar),
    'star-rating': cell(nightRated.stars), 'star-rating-reason': cell(starReasonCode(nightRated)!)
  } } as never, build);
  expect(nightSample).toMatchObject({ covered: true, noLift: false, night: true, liftMslM: 2500, hazard: null });
  expect(nightSample.wStarMps).toBeCloseTo(wStar, 4);
  expect(nightSample.climbMps).toBeCloseTo(2.0, 4);

  // Storm in the ring on a night column keeps its hazard priority alongside night: true.
  const nightStormRing = finishStarRating(rateStarColumn(baseColumn, model), 0, 1);
  expect(nightStormRing).toMatchObject({ status: 'valid', stars: 0, factor: 'night' });
  expect(routeSampleValues({ layers: {
    'usable-lift-msl': cell(2500), 'usable-lift-agl': cell(2000), 'thermal-velocity': cell(wStar),
    'star-rating': cell(nightStormRing.stars), 'star-rating-reason': cell(starReasonCode(nightStormRing)!)
  } } as never, build)).toMatchObject({ night: true, hazard: 'storm-nearby' });

  // Gale hazard at night stays a direct wind hazard (never hidden behind night).
  const nightGale = finishStarRating(rateStarColumn({ ...baseColumn, gust10mMps: 15 }, model), 0, 0);
  expect(nightGale).toMatchObject({ status: 'hazard', factor: 'gusts' });
  expect(routeSampleValues({ layers: {
    'usable-lift-msl': cell(2500), 'usable-lift-agl': cell(2000), 'thermal-velocity': cell(wStar),
    'star-rating': cell(null, 0, 'hazard'), 'star-rating-reason': cell(starReasonCode(nightGale)!)
  } } as never, build)).toMatchObject({ night: false, hazard: 'gusts' });

  // Daylight control and missing star reason leave night: false.
  const dayRated = finishStarRating(rateStarColumn({ ...baseColumn, daylight: true }, model), 0, 0);
  expect(routeSampleValues({ layers: {
    'usable-lift-msl': cell(2500), 'usable-lift-agl': cell(2000), 'thermal-velocity': cell(wStar),
    'star-rating': cell(dayRated.stars), 'star-rating-reason': cell(starReasonCode(dayRated)!)
  } } as never, build)).toMatchObject({ night: false, hazard: null });
  expect(routeSampleValues({ layers: { 'usable-lift-msl': cell(2500) } } as never, build)).toMatchObject({ night: false, hazard: 'hazard-data-missing' });
});

it('keeps local overdeveloped false at 0.1% OD weight across interior, domain-edge, and antimeridian route samples (#586)', () => {
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'surface-lcl-msl', 'star-rating', 'star-rating-reason'] });
  const frame = build.manifest.frames[0]!.id;
  const native = build.manifest.surfaces.find(s => s.kind === 'native')!;
  const grid = { kind: 'regular-latlon' as const, earthRadiusM: 6371229, width: 4, height: 2, lon0: 0, lat0: 45, dx: 1, dy: -1, wrapLongitude: false };
  native.grid = grid;
  build.manifest.surfaces.find(s => s.kind === 'fine')!.grid = grid;

  const packWithFlags = (tvFlags: number[], lclValues = [2200, 2200, 2200, 2200, 2200, 2200, 2200, 2200]): RoutePack => {
    const cells = grid.width * grid.height;
    const layers = ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'surface-lcl-msl'] as const;
    const values = new Int16Array(layers.length * cells);
    const flags = new Uint8Array(layers.length * cells);
    values.fill(2000, 0, cells);
    values.fill(1000, cells, 2 * cells);
    values.fill(200, 2 * cells, 3 * cells);
    for (let i = 0; i < cells; i++) {
      values[3 * cells + i] = lclValues[i]!;
      flags[2 * cells + i] = tvFlags[i]!;
    }
    return decodeRoutePack(encodeRoutePack({
      version: 2, buildId: build.manifest.buildId, block: [0, 0], columns: grid.width, rows: grid.height, frames: [frame],
      layers: [...layers], scales: [1, 1, 100, 1], values, flags
    }));
  };

  // Cell 0 is blue (0); cell 1 is Cu + OD + capped.
  const interiorPack = packWithFlags([0, SUPPORT_CUMULUS | SUPPORT_OVERDEVELOPED | SUPPORT_CLOUD_CAPPED, 0, 0, 0, 0, 0, 0]);
  const { reads, packs } = routePackReads(build, [
    { lat: 45, lon: 0.001, frame },   // 99.9% blue + 0.1% OD/Cu
    { lat: 45, lon: 0.999, frame },   // 0.1% blue + 99.9% OD/Cu
    { lat: 44, lon: 3, frame },       // southeast domain corner (1 donor, blue)
    { lat: 44, lon: 1.001, frame }    // south domain edge: 99.9% cell 5 (blue) + 0.1% cell 6 (blue)
  ]);
  const packMap = new Map([[packs[0]!.key, interiorPack]]);
  expect(routePackValues(build, reads[0]!, packMap)).toMatchObject({ covered: true, overdeveloped: false, cloudBaseM: null });
  expect(routePackValues(build, reads[1]!, packMap)).toMatchObject({ covered: true, overdeveloped: true, cloudBaseM: 2200 });
  expect(routePackValues(build, reads[2]!, packMap)).toMatchObject({ covered: true, overdeveloped: false, cloudBaseM: null });
  expect(routePackValues(build, reads[3]!, packMap)).toMatchObject({ covered: true, overdeveloped: false, cloudBaseM: null });

  // Antimeridian wrapping: wrapLongitude = true, lon0 = -180, dx = 90 -> lon 90..180 wraps column 3 -> column 0.
  const wrapBuild = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'surface-lcl-msl', 'star-rating', 'star-rating-reason'] });
  const wrapGrid = { kind: 'regular-latlon' as const, earthRadiusM: 6371229, width: 4, height: 2, lon0: -180, lat0: 10, dx: 90, dy: -10, wrapLongitude: true };
  wrapBuild.manifest.surfaces.find(s => s.kind === 'native')!.grid = wrapGrid;
  wrapBuild.manifest.surfaces.find(s => s.kind === 'fine')!.grid = wrapGrid;
  const wrapPack = decodeRoutePack(encodeRoutePack({
    version: 2, buildId: wrapBuild.manifest.buildId, block: [0, 0], columns: 4, rows: 2, frames: [frame],
    layers: ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'surface-lcl-msl'], scales: [1, 1, 100, 1],
    values: Int16Array.from([
      2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000,
      1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000,
      200, 200, 200, 200, 200, 200, 200, 200,
      2200, 2200, 2200, 2200, 2200, 2200, 2200, 2200
    ]),
    flags: Uint8Array.from([
      0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0,
      // Column 0 is OD/Cu; column 3 is blue.
      SUPPORT_CUMULUS | SUPPORT_OVERDEVELOPED, 0, 0, 0, SUPPORT_OVERDEVELOPED, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0
    ])
  }));
  const { reads: wrapReads, packs: wrapPacks } = routePackReads(wrapBuild, [
    { lat: 10, lon: 90 + 90 * 0.001, frame }, // 99.9% col 3 (blue) + 0.1% col 0 (OD/Cu)
    { lat: 10, lon: 90 + 90 * 0.999, frame }  // 0.1% col 3 (blue) + 99.9% col 0 (OD/Cu)
  ]);
  const wrapMap = new Map([[wrapPacks[0]!.key, wrapPack]]);
  expect(routePackValues(wrapBuild, wrapReads[0]!, wrapMap)).toMatchObject({ covered: true, overdeveloped: false, cloudBaseM: null });
  expect(routePackValues(wrapBuild, wrapReads[1]!, wrapMap)).toMatchObject({ covered: true, overdeveloped: true, cloudBaseM: 2200 });
});

it('exposes non-hazard rain, wind/gust star caps (<= 2★), and spreading-out overdevelopment on RouteSampleValues (#697)', () => {
  const build = fixtureBuild();
  const cell = (value: number | null, support = 0, status: 'valid' | 'no-usable-lift' | 'hazard' = 'valid') => ({ value, status, support, interpolated: false, surfaceId: 'gfs-native' });
  const instantModel = { convectionResolving: true, climbScale: 1, capeFactor: 1, gustWindowH: 0, lowCloudTopHpa: 642 };
  const paramModel = { convectionResolving: false, climbScale: 1, capeFactor: 1, gustWindowH: 0, lowCloudTopHpa: 642 };
  const hourlyModel = { convectionResolving: false, climbScale: 1, capeFactor: 1, gustWindowH: 1, lowCloudTopHpa: 642 };
  const wStar = thermalVelocityForNetClimb(2.6);
  const baseInput = {
    daylight: true, terrainM: 500, reliefM: 0, ridgeM: 500, thermalTopM: 2800, thermalVelocityMps: wStar,
    effectiveCloudLimitM: 2800, surfaceLclM: 2600, mixedLayerLclM: 3100, saturatedLayerM: 0, thermalTopRhPercent: 55,
    surfacePressureHpa: 950, wind10mMps: 2, gust10mMps: 4, blMeanWindMps: 3, crestWindMps: 4, lowWindMps: 3,
    nearWindMps: 2, clearWindMps: 4, clearHazardWindMps: 4, windProfileMissing: false, capeJkg: 50, lowCloudPercent: 10
  };
  const fromRating = (rating: ReturnType<typeof finishStarRating>, precipMmHr = 0, targetBuild = build) => routeSampleValues({ layers: {
    'usable-lift-msl': cell(2600), 'usable-lift-agl': cell(2100), 'thermal-velocity': cell(wStar),
    'precip-rate': cell(precipMmHr),
    'star-rating': cell(rating.status === 'hazard' ? null : rating.stars, 0, rating.status === 'hazard' ? 'hazard' : 'valid'),
    'star-rating-reason': cell(starReasonCode(rating)!)
  } } as never, targetBuild);

  // 1. 0.8 mm/h sub-hazard rain (1★, factor: 'rain', STAR_FLAG_WET) surfaces weatherCap: 'rain' and advisories: ['wet'].
  const rain08 = finishStarRating(rateStarColumn(baseInput, instantModel), 0.8, 0);
  expect(rain08).toMatchObject({ status: 'valid', stars: 1, factor: 'rain' });
  expect(fromRating(rain08, 0.8)).toMatchObject({ hazard: null, advisories: ['wet'], weatherCap: 'rain' });

  // 0.8 mm/h rain beneath a 95% low-cloud deck still surfaces weatherCap: 'rain' and advisories: ['wet'].
  const lowCloudRain = finishStarRating(rateStarColumn({ ...baseInput, saturatedLayerM: 975, lowCloudPercent: 95 }, instantModel), 0.8, 0);
  expect(lowCloudRain).toMatchObject({ status: 'valid', stars: 1, factor: 'rain' });
  expect(fromRating(lowCloudRain, 0.8)).toMatchObject({ hazard: null, lowCloud: true, advisories: ['wet'], weatherCap: 'rain' });

  // 0.6 mm/h parameterised rain (<= 2★) exposes weatherCap: 'rain', while 0.25 mm/h trace drizzle (4.5★) does not,
  // and 0.55 mm/h parameterised rain masked by a 1★ low-cloud deck still exposes weatherCap: 'rain'.
  const paramBuild = { ...build, manifest: { ...build.manifest, model: 'gfs' } } as typeof build;
  const fiveStarInput = {
    ...baseInput,
    thermalTopM: 4200,
    effectiveCloudLimitM: 4200,
    surfaceLclM: 3800,
    mixedLayerLclM: 4200,
    thermalVelocityMps: 3.5
  };
  const rain06 = finishStarRating(rateStarColumn(baseInput, paramModel), 0.6, 0);
  expect(rain06).toMatchObject({ status: 'valid', factor: 'rain' });
  expect(fromRating(rain06, 0.6, paramBuild)).toMatchObject({ hazard: null, advisories: [], weatherCap: 'rain' });
  const drizzle025 = finishStarRating(rateStarColumn(fiveStarInput, paramModel), 0.25, 0);
  expect(drizzle025.factor).toBe('rain');
  expect(drizzle025.stars).toBeGreaterThan(2);
  expect(fromRating(drizzle025, 0.25, paramBuild)).toMatchObject({ hazard: null, weatherCap: null });
  const paramMaskedRain = finishStarRating(rateStarColumn({ ...baseInput, saturatedLayerM: 800, lowCloudPercent: 95 }, paramModel), 0.55, 0);
  expect(paramMaskedRain.factor).toBe('low-cloud');
  expect(fromRating(paramMaskedRain, 0.55, paramBuild)).toMatchObject({ hazard: null, lowCloud: true, weatherCap: 'rain' });
  // Keep the low-cloud cap fixed to isolate the route reader's own rain check.
  for (const [target, boundary] of [[paramBuild, 0.5], [fixtureBuild({ model: 'av-wrf' }), 0.3]] as const) {
    expect(fromRating(paramMaskedRain, boundary - 0.001, target).weatherCap).toBeNull();
    expect(fromRating(paramMaskedRain, boundary, target).weatherCap).toBe('rain');
    expect(fromRating(paramMaskedRain, boundary + 0.001, target).weatherCap).toBe('rain');
  }
  // Convection-resolving neighbourhood rain (STAR_FLAG_WET from 0.8 mm/h nearby while local cell precip is 0.1 mm/h) masked by low-cloud still surfaces weatherCap: 'rain'.
  expect(fromRating(lowCloudRain, 0.1)).toMatchObject({ hazard: null, lowCloud: true, advisories: ['wet'], weatherCap: 'rain' });

  // 2. 43 km/h instant gust (½★) and 37 km/h 1-hour gust (½★ under v15 raw launch-gust convergence) surface weatherCap: 'gusts'; 45 km/h gust and 1.1 mm/h rain stay direct hazards.
  const gust43 = finishStarRating(rateStarColumn({ ...baseInput, gust10mMps: 43 / 3.6 }, instantModel), 0, 0);
  expect(gust43).toMatchObject({ status: 'valid', stars: 0.5, factor: 'gusts' });
  expect(fromRating(gust43)).toMatchObject({ hazard: null, weatherCap: 'gusts' });

  const gust37Hourly = finishStarRating(rateStarColumn({ ...baseInput, gust10mMps: 37 / 3.6 }, hourlyModel), 0, 0);
  expect(gust37Hourly).toMatchObject({ status: 'valid', factor: 'gusts' });
  expect(shownStars(gust37Hourly.stars!)).toBe(0.5);
  expect(fromRating(gust37Hourly)).toMatchObject({ hazard: null, weatherCap: 'gusts' });

  const gust45 = finishStarRating(rateStarColumn({ ...baseInput, gust10mMps: 45 / 3.6 }, instantModel), 0, 0);
  expect(gust45).toMatchObject({ status: 'valid', stars: 0.5, factor: 'gusts' });
  expect(fromRating(gust45)).toMatchObject({ hazard: null, weatherCap: 'gusts' });

  const gust50 = finishStarRating(rateStarColumn({ ...baseInput, gust10mMps: 50 / 3.6 }, instantModel), 0, 0);
  expect(gust50).toMatchObject({ status: 'hazard', factor: 'gusts' });
  expect(fromRating(gust50)).toMatchObject({ hazard: 'gusts', weatherCap: null });

  // 0-lift valley crossing with softened wind-aloft check surfaces weatherCap even when factor === 'no-thermals'.
  const valleyWind = starReasonCode({ status: 'valid', stars: 0, factor: 'no-thermals', flags: 0, checks: STAR_CHECK_WIND_ALOFT })!;
  expect(routeSampleValues({ layers: {
    'usable-lift-msl': { value: null, status: 'no-usable-lift', support: 0, interpolated: false, surfaceId: 'gfs-native' },
    'star-rating': cell(0), 'star-rating-reason': cell(valleyWind)
  } } as never, build)).toMatchObject({ noLift: true, hazard: null, weatherCap: 'wind-aloft' });

  const rain11 = finishStarRating(rateStarColumn(baseInput, instantModel), 1.1, 0);
  expect(rain11).toMatchObject({ status: 'hazard', factor: 'rain' });
  expect(fromRating(rain11, 1.1)).toMatchObject({ hazard: 'rain', weatherCap: null });

  // 3. Sub-hazard wind-low and wind-aloft caps (<= 2★) expose weatherCap; > 2★ leaves weatherCap null.
  for (const factor of ['gusts', 'wind-low', 'wind-aloft'] as const) {
    const capped = starReasonCode({ status: 'valid', stars: 2, factor, flags: 0, checks: 0 })!;
    expect(routeSampleValues({ layers: { 'usable-lift-msl': cell(2600), 'star-rating': cell(2), 'star-rating-reason': cell(capped) } } as never, build))
      .toMatchObject({ hazard: null, weatherCap: factor });
    const mild = starReasonCode({ status: 'valid', stars: 2.5, factor, flags: 0, checks: 0 })!;
    expect(routeSampleValues({ layers: { 'usable-lift-msl': cell(2600), 'star-rating': cell(2.5), 'star-rating-reason': cell(mild) } } as never, build))
      .toMatchObject({ hazard: null, weatherCap: null });
  }

  // 4. factor === 'spreading-out' marks overdeveloped: true even without SUPPORT_OVERDEVELOPED bit (odPot < 0).
  const spreadingOut = starReasonCode({ status: 'valid', stars: 2, factor: 'spreading-out', flags: 0, checks: 0 })!;
  expect(routeSampleValues({ layers: {
    'usable-lift-msl': cell(2600), 'thermal-velocity': cell(wStar, 0),
    'star-rating': cell(2), 'star-rating-reason': cell(spreadingOut)
  } } as never, build)).toMatchObject({ hazard: null, overdeveloped: true, weatherCap: null });
});

it('flags hazardChecksIncomplete when gust or CAPE checks are omitted or missing, including packed route inputs (#862)', () => {
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'star-rating', 'star-rating-reason', 'storm-level', 'precip-rate'] });
  const cell = (value: number | null, status: 'valid' | 'unavailable' = 'valid') => ({ value, status, support: 0, interpolated: false, surfaceId: 'gfs-native' });
  const cleanReason = starReasonCode({ status: 'valid', stars: 4, factor: 'climb', flags: 0, checks: 0 })!;

  // Full point-style sample with valid gust, CAPE, and rain clears hazardChecksIncomplete.
  const full = routeSampleValues({ layers: {
    'usable-lift-msl': cell(2200), 'star-rating': cell(4), 'star-rating-reason': cell(cleanReason),
    'wind-gust-10m': cell(20 / 3.6), 'cape-jkg': cell(100), 'precip-rate': cell(0), 'storm-level': cell(0)
  } } as never, build);
  expect(full.hazard).toBeNull();
  expect(full.hazardChecksIncomplete).toBeUndefined();

  // Point-flagged 50 km/h gust is a direct hazard; 45 km/h is a caution cap; omitting wind-gust-10m / cape-jkg marks hazardChecksIncomplete rather than clear.
  const pointGust = routeSampleValues({ layers: {
    'usable-lift-msl': cell(2200), 'star-rating': cell(4), 'star-rating-reason': cell(cleanReason),
    'wind-gust-10m': cell(50 / 3.6), 'cape-jkg': cell(100), 'precip-rate': cell(0), 'storm-level': cell(0)
  } } as never, build);
  expect(pointGust.hazard).toBe('gusts');
  expect(pointGust.hazardChecksIncomplete).toBeUndefined();

  const missingGust = routeSampleValues({ layers: {
    'usable-lift-msl': cell(2200), 'star-rating': cell(4), 'star-rating-reason': cell(cleanReason),
    'wind-gust-10m': cell(null, 'unavailable'), 'cape-jkg': cell(100), 'precip-rate': cell(0), 'storm-level': cell(0)
  } } as never, build);
  expect(missingGust).toMatchObject({ hazard: null, hazardChecksIncomplete: true });

  // Omitted storm-level or unknown windChecks (null build or pre-v8 star method) also mark hazardChecksIncomplete via checkedHour.
  const withoutStorm = routeSampleValues({ layers: {
    'usable-lift-msl': cell(2200), 'star-rating': cell(4), 'star-rating-reason': cell(cleanReason),
    'wind-gust-10m': cell(20 / 3.6), 'cape-jkg': cell(100), 'precip-rate': cell(0)
  } } as never, build);
  expect(withoutStorm).toMatchObject({ hazard: null, hazardChecksIncomplete: true });

  const noBuildWindChecks = routeSampleValues({ layers: {
    'usable-lift-msl': cell(2200), 'star-rating': cell(4), 'star-rating-reason': cell(cleanReason),
    'wind-gust-10m': cell(20 / 3.6), 'cape-jkg': cell(100), 'precip-rate': cell(0), 'storm-level': cell(0)
  } } as never, null);
  expect(noBuildWindChecks).toMatchObject({ hazard: null, hazardChecksIncomplete: true });

  // RoutePack round-trip omits wind-gust-10m and cape-jkg: v15 certifies completeness via star-rating-reason, while missing input bit or pre-v15 builds flag hazardChecksIncomplete: true (#577).
  const point = prepareGridGeometry(routePackSurface(build.manifest.surfaces)!.grid).gridToGeographic(0, 0)!, frame = build.manifest.frames[0]!.id;
  const { reads, packs } = routePackReads(build, [{ ...point, frame }]);
  const makePack = (reasonCode: number) => decodeRoutePack(encodeRoutePack({
    version: 2, buildId: build.manifest.buildId, block: [0, 0], columns: 1, rows: 1, frames: [frame],
    layers: ['usable-lift-msl', 'precip-rate'], scales: [1, 100], values: new Int16Array([2200, 0]), flags: new Uint8Array(2),
    native: { cells: [reads[0]!.nativeCell!], layers: ['star-rating', 'star-rating-reason', 'storm-level'], scales: [100, 1, 1], values: new Int16Array([400, reasonCode, 0]), flags: new Uint8Array(3) }
  }));
  const cleanPack = makePack(cleanReason);
  const v15Clean = routePackValues(build, reads[0]!, new Map([[packs[0]!.key, cleanPack]]));
  expect(v15Clean).toMatchObject({ covered: true, liftMslM: 2200, hazard: null });
  expect(v15Clean?.hazardChecksIncomplete).toBeUndefined();

  // v15 RoutePack with STAR_CHECK_HAZARD_INPUT_MISSING (bit 14 = 64 << 8) flags hazardChecksIncomplete: true.
  const missingInputReason = starReasonCode({ status: 'valid', stars: 2.5, factor: 'climb', flags: 0, checks: 64 })!;
  expect(routePackValues(build, reads[0]!, new Map([[packs[0]!.key, makePack(missingInputReason)]]))).toMatchObject({ covered: true, hazard: null, hazardChecksIncomplete: true });

  // Pre-v15 (v14) RoutePack retains strict raw-layer checks (hazardChecksIncomplete: true when gust/CAPE unread).
  const v14Build = { ...build, manifest: { ...build.manifest, descriptors: { ...build.manifest.descriptors,
    layers: { ...build.manifest.descriptors.layers, 'star-rating': { ...build.manifest.descriptors.layers['star-rating']!, methodId: 'native-star-rating-v14' } } } } };
  expect(routePackValues(v14Build, reads[0]!, new Map([[packs[0]!.key, cleanPack]]))).toMatchObject({ covered: true, liftMslM: 2200, hazard: null, hazardChecksIncomplete: true });

  // v15 RoutePack with STAR_CHECK_BOUNDARY_INCOMPLETE (bit 13 = 32 << 8) preserves clear check while exposing boundaryIncomplete: true (#869).
  const edgeReason = starReasonCode({ status: 'valid', stars: 4, factor: 'climb', flags: 0, checks: 32 })!;
  const edgeVal = routePackValues(build, reads[0]!, new Map([[packs[0]!.key, makePack(edgeReason)]]));
  expect(edgeVal).toMatchObject({ covered: true, liftMslM: 2200, hazard: null, boundaryIncomplete: true });
  expect(edgeVal?.hazardChecksIncomplete).toBeUndefined();
});

it('maps donor order into partial route blocks and rejects invalid prepared geometry', () => {
  const build = fixtureBuild(), frame = build.manifest.frames[0]!.id;
  const grid = { kind: 'regular-latlon' as const, earthRadiusM: 6371229, width: 18, height: 17, lon0: 0, lat0: 0, dx: 1, dy: 1, wrapLongitude: false };
  for (const surface of build.manifest.surfaces) surface.grid = grid;
  const points = [{ lat: 15.75, lon: 15.25, frame }, { lat: 16, lon: 17, frame }, { lat: 16, lon: 17.1, frame }];
  const { reads, packs } = routePackReads(build, points);
  expect(packs.map(p => p.key)).toEqual(['0,0,0', '1,0,0', '0,1,0', '1,1,0']);
  expect(reads[0]!.neighbours).toEqual([
    { pack: '0,0,0', row: 15, column: 15, index: 255, weight: 0.1875 },
    { pack: '1,0,0', row: 15, column: 16, index: 30, weight: 0.0625 },
    { pack: '0,1,0', row: 16, column: 15, index: 15, weight: 0.5625 },
    { pack: '1,1,0', row: 16, column: 16, index: 0, weight: 0.1875 }
  ]);
  expect(reads[0]!.nativeCell).toBe(303);
  expect(reads[1]!.neighbours).toEqual([{ pack: '1,1,0', row: 16, column: 17, index: 1, weight: 1 }]);
  expect(reads[2]).toBeNull();
  grid.dx = 2;
  expect(routePackReads(build, points)).toEqual({ reads, packs });
  for (const invalid of [{ earthRadiusM: 0 }, { width: 0x80000000 }, { width: 65536, height: 65536 }]) {
    // Layouts are pinned to a manifest. Validate each malformed grid on its first read.
    const malformed = fixtureBuild();
    routePackSurface(malformed.manifest.surfaces)!.grid = { ...grid, ...invalid };
    expect(routePackReads(malformed, points)).toEqual({ reads: [null, null, null], packs: [] });
  }
});
