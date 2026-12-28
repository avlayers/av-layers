import { describe, expect, it } from 'vitest';
import { profileResponseSchema, SUPPORT_CUMULUS } from '@av/contracts';
import { formatPointMapLift, type PointFrame } from '@av/client';
import { buildWindgramView } from './windgram-view.ts';
import { createPointForecast } from './from-av-profile.ts';
import { readWindgram } from './windgram-inspector.ts';
import { renderWindgramKey } from './windgram-key.ts';
import { renderWindgramSvg } from './windgram-chart.ts';
import { formatWindgramReading } from './windgram-readout.ts';
import { compassDegrees, elevationTickMeters, precipIntervalDetail, roundedElevationLabel } from './windgram-format.ts';
import { hourSampling, sampleHeight } from './windgram-sampling.ts';
import { heightToY } from './windgram-vertical.ts';
import { add, dayView, fixture, merged, point, stitchedView } from '~tests/windgram-harness.ts';
import { skyCoverSpanSvg } from './windgram-cloud-svg.ts';

it('uses one temperature datum when a native level coincides with the 2 m observation', () => {
  const { forecast, profile, sample } = fixture([1]);
  const [hour] = forecast([sample.frames[0], profile.frames[0]]).hours;
  const frame = {
    ...hour, modelTerrainM: 500,
    surface: { ...hour.surface, temperatureC: 20 },
    levels: [{ ...hour.levels[0], heightM: 502, temperatureC: 19 }, { ...hour.levels[1], heightM: 602, temperatureC: 18 }],
  };
  const known = hourSampling(frame);
  expect(known.temperatureC).toEqual([{ altitudeM: 502, value: 20 }, { altitudeM: 602, value: 18 }]);
  expect(sampleHeight(known.lapseCPer1000Ft, 502)).toBeCloseTo(-6.096);
  const missing = hourSampling({ ...frame, surface: { ...frame.surface, temperatureC: null } });
  expect(sampleHeight(missing.temperatureC, 502)).toBe(19);
});

it('labels heights on a regular step instead of each model level', () => {
  expect(roundedElevationLabel(1258, 'metric')).toBe('1,300');
  expect(elevationTickMeters(1500, 2500, 'metric', 420).map(height => roundedElevationLabel(height, 'metric'))).toEqual([
    '1,600', '1,700', '1,800', '1,900', '2,000', '2,100', '2,200', '2,300', '2,400'
  ]);
  const fix = fixture([14, 15, 16, 17, 18, 19, 20]);
  const svg = renderWindgramSvg(dayView(fix.forecast(merged(fix)), { heightRange: 'soaring', widthPx: 620 }));
  const heights = [...svg.matchAll(/y="([^"]+)"[^>]*class="wg-axis-feet"/g)].map(match => Number(match[1]));
  const gaps = heights.slice(1).map((y, index) => Math.abs(y - heights[index]));
  for (const label of ['>1,600<', '>2,000<']) expect(svg).toContain(label);
  expect(svg).not.toContain('1,258');
  expect(gaps.length).toBeGreaterThan(3);
  expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(0.5);
  expect([...svg.matchAll(/class="wg-temperature[^"]*">([^<]*)</g)].map(match => match[1]).filter(value => value === '10°')).toHaveLength(1);
});

it('ticks a launch\'s elevation on the height axis up to the plot top, on the floor below it', () => {
  const fix = fixture([14, 15, 16]);
  const site = fix.forecast(merged(fix)), plain = dayView(site, { heightRange: 'soaring' });
  const launchM = (plain.floorM + plain.topM) / 2, view = dayView(site, { heightRange: 'soaring', launchM });
  // The wedge's point sits on the axis at the launch's height.
  const tick = /<path class="wg-launch" d="M[^ ]+ [^L]+L[^ ]+ ([^L]+)L/.exec(renderWindgramSvg(view));
  expect(Number(tick?.[1])).toBeCloseTo(heightToY(view, launchM), 1);
  for (const over of [{}, { launchM: plain.topM + 100 }, { launchM: null }]) {
    expect(renderWindgramSvg(dayView(site, { heightRange: 'soaring', ...over }))).not.toContain('wg-launch');
  }
  // A launch below the model ground sits on the chart floor.
  const low = dayView(site, { heightRange: 'soaring', launchM: plain.floorM - 100 });
  expect(Number(/<path class="wg-launch" d="M[^ ]+ [^L]+L[^ ]+ ([^L]+)L/.exec(renderWindgramSvg(low))?.[1])).toBeCloseTo(heightToY(low, low.floorM), 1);
});

it('crops the chart to the soaring band unless asked for the full profile', () => {
  const fix = fixture([20]);
  const site = fix.forecast(merged(fix));
  const [full, soaring] = [{ heightRange: 'full' as const }, { heightRange: 'soaring' as const }].map(over => dayView(site, over));
  expect(dayView(site).topM).toBe(soaring.topM);
  expect(soaring.topM).toBeLessThan(full.topM);
});

describe('Windgram scene', () => {
  it('shows the sampled ceiling below native ground', () => {
    const fix = fixture([20, 21, 22, 23]);
    const { forecast, view } = fix, frames = merged(fix);
    const [low, calm, missing, outside] = frames;
    low.layers['usable-lift-msl'] = { ...low.layers['usable-lift-msl'], value: 1300, interpolated: true, support: SUPPORT_CUMULUS };
    low.layers['usable-lift-agl'] = { ...low.layers['usable-lift-agl'], value: 350, interpolated: true, support: SUPPORT_CUMULUS };
    calm.layers['usable-lift-msl'] = { ...calm.layers['usable-lift-msl'], value: null, status: 'no-usable-lift' };
    calm.layers['usable-lift-agl'] = { ...calm.layers['usable-lift-agl'], value: 0, status: 'no-usable-lift' };
    calm.layers['thermal-top-msl'] = { ...calm.layers['thermal-top-msl'], value: 1500 };
    calm.layers['pbl-height-agl'] = { ...calm.layers['pbl-height-agl'], value: 100 };
    for (const layer of ['usable-lift-msl', 'usable-lift-agl'] as const) {
      missing.layers[layer] = { ...missing.layers[layer], value: null, status: 'unavailable' };
      outside.layers[layer] = { ...outside.layers[layer], value: null, status: 'outside-domain' };
    }
    const result = forecast(frames);
    expect(result.site.timeZone).toBe('America/New_York');
    const lift = result.hours.map(hour => hour.mapLift);
    expect(formatPointMapLift(lift[0], 'metric')).toBe('MSL 1,300 m · AGL 350 m · Surface elevation unknown · Map Cu');
    expect(lift[0].agl).toMatchObject({ value: 350, interpolated: true, surfaceId: 'gfs-fine' });
    expect(lift[1].agl).toMatchObject({ value: 0, status: 'no-usable-lift' });
    for (const [i, text] of [[1, 'AGL no usable lift'], [2, 'AGL unavailable'], [3, 'AGL outside coverage']] as const) {
      expect(formatPointMapLift(lift[i], 'metric')).toContain(text);
    }
    expect(frames.every(frame => frame.derived.usableLiftTopV2M === 2500)).toBe(true);

    const scene = view(frames);
    expect(scene.floorM).toBeLessThan(1300);
    expect(scene.hours.map(hour => hour.usableLiftTopM)).toEqual([1300, null, null, null]);
    const svg = renderWindgramSvg(scene);
    expect(svg.match(/data-map-lift-ceiling/g)).toHaveLength(1);
    expect(svg).toContain('<title>Top of lift</title>');
    expect(readWindgram(scene, 0, 1300)).toMatchObject({ heightM: 1300, temperatureF: null, speedKt: null, heightAglM: null });
    expect(readWindgram(scene, 1, 1800)).toMatchObject({ nativeThermalTopM: 1500, modelPblTopM: 1600, heightAglM: 300, heightAglReference: 'model' });
  });

  it('keeps the manifest time axis while a scheduled hour lacks data', () => {
    const { sample, profile, forecast, view } = fixture([22, 23, 24, 27]);
    const frames = [sample.frames[0], profile.frames[2], profile.frames[3]];
    const hours = forecast(frames).hours;
    expect(hours.map(hour => hour.levels.length)).toEqual([0, 0, 4, 4]);
    expect(hours[0].modelTerrainM).toBeNull();
    expect(hours[0].mapLift.terrainM).toBe(1500);
    const scene = view(frames);
    expect(scene.hours).toHaveLength(4);
    expect(scene.hours[3].x - scene.hours[2].x).toBeCloseTo(3 * (scene.hours[2].x - scene.hours[1].x));
    expect(readWindgram(scene, 0, 1900)).toMatchObject({ heightAglM: null, heightAglReference: null, speedKt: null });
    expect(readWindgram(scene, 1, 1900)).toMatchObject({ heightAglM: null, heightAglReference: null, temperatureF: null });
    expect(readWindgram(scene, 2, 1800).speedKt).toBeCloseTo(9.7192);
  });

  it('fits the plot and axes within the panel height budget', () => {
    const { profile, forecast } = fixture([20, 21, 22]);
    const site = forecast(profile.frames);
    const scene = dayView(site, { widthPx: 420, heightPx: 286 });
    expect(scene.height).toBe(286);
    expect(scene.hours.map(hour => hour.validAt)).toEqual(site.hours.map(hour => hour.validAt));
    expect(renderWindgramSvg(scene)).toContain('width="420" height="286" viewBox="0 0 420 286"');
  });

  it('preserves the gap where a native level has no height', () => {
    const { profile, view } = fixture([20, 21]);
    profile.frames[0].profile.levels[1].heightM = null;
    profile.frames[1].profile.levels[0].heightM = null;
    const scene = view(profileResponseSchema.parse(profile).frames);
    expect(readWindgram(scene, 0, 1800).temperatureF).toBeCloseTo(53.6);
    expect(readWindgram(scene, 0, 2400)).toMatchObject({
      temperatureF: null, speedKt: null, relativeHumidityPercent: null, verticalVelocityPaS: null, windShear: null
    });
    expect(readWindgram(scene, 0, 3000).temperatureF).toBeCloseTo(39.2);
    expect(readWindgram(scene, 1, 1502).temperatureF).not.toBeNull();
    expect(readWindgram(scene, 1, 1850)).toMatchObject({ temperatureF: null, speedKt: null });
  });

  it('reports the same interpolated humidity that controls hatching', () => {
    const { profile, forecast } = fixture([20]);
    const column = profile.frames[0].profile;
    column.levels = [
      { ...column.levels[0], pressureHpa: 510, heightM: 5000, temperatureC: -25, dewPointC: -32 },
      { ...column.levels[1], pressureHpa: 420, heightM: 6500, temperatureC: -40, dewPointC: -40 },
    ];
    const reading = readWindgram(dayView(forecast(profile.frames), { heightRange: 'full' }), 0, 6312.5);
    expect(reading).toMatchObject({ cloud: 'humidity', temperatureF: -36.625, dewPointC: -39 });
    expect(reading.relativeHumidityPercent).toBeCloseTo(94.014, 3);
  });

  it('keeps Day 1 hourly column width unchanged when 3-hourly later days are present', () => {
    const dayOneHours = [14, 15, 16, 17, 18];
    const mixedHours = [...dayOneHours, 27, 30, 33, 36, 39, 42, 45, 48, 51, 54];
    const [single, multi] = [dayOneHours, mixedHours].map(hours => { const fix = fixture(hours); return fix.forecast(fix.profile.frames); });
    const dayKey = single.hours[0].validAt.slice(0, 10);
    const columnWidth = (site: typeof single) => dayView(site, { hours: { timeZone: site.site.timeZone, dateKey: dayKey } }).columnWidth;
    expect(columnWidth(multi)).toBeCloseTo(columnWidth(single), 5);
  });

  it('reads gust and precipitation classes from the published descriptors', () => {
    const { build, profile, forecast } = fixture([15]);
    expect(forecast(profile.frames).semantics).toEqual({ capeLabel: 'CAPE', capeFactor: 1, gust: 'instant', precipitation: 'windowMeanRate' });
    if (build.manifest.version !== 5) throw new Error('Expected v5');
    build.manifest.descriptors.layers['wind-gust-10m']!.timeSupport = 'interval-maximum';
    expect(forecast(profile.frames).semantics.gust).toBe('hourMax');
    expect(renderWindgramKey('imperial')).toContain('Top of lift');
  });

  it('formats WMO-aligned horizontal wind thresholds in displayed units without adjectives while keeping knot feather increments', () => {
    const metric = renderWindgramKey('metric'), imperial = renderWindgramKey('imperial');
    expect(metric).toMatch(/>Wind \(km\/h\)<.*>Calm<.*wg-barb-ok.*>&lt; 23<.*wg-barb-mod.*>23–32<.*wg-barb-caution.*>32–51<.*wg-barb-danger.*>51–88<.*wg-barb-pennant.*>88\+</);
    for (const label of ['>Cu</span>', '>OD</span>']) expect(metric).toContain(label);
    for (const text of ['Cb', '⚡']) expect(metric).not.toContain(text);
    expect(metric).not.toMatch(/amber\/red strong/i);
    expect(imperial).toMatch(/>Wind \(mph\)<.*>&lt; 14<.*>14–20<.*>20–32<.*>32–55<.*>55\+</);
    expect(imperial).not.toMatch(/amber\/red strong/i);
  });

  it('uses pinned CAPE and gust semantics for an older build of the same model', () => {
    const { build, profile } = fixture([15]);
    const pointFrames = new Map(profile.frames.map(frame => [frame.id, frame]));
    const read = () => {
      const site = createPointForecast(build, point)(build.manifest.frames, pointFrames);
      const scene = buildWindgramView(site, { unitSystem: 'metric', timeZone: site.site.timeZone });
      const reading = { ...readWindgram(scene, 0, 1800), capeJkg: 500, gustKt: 10 };
      return formatWindgramReading(scene, reading, 'surface').join(' · ');
    };
    for (const text of ['CAPE 500 J/kg', 'gust sample']) expect(read()).toContain(text);
    build.manifest.descriptors.layers['cape-jkg'].label = 'Retained CAPE';
    build.manifest.descriptors.layers['wind-gust-10m'].timeSupport = 'interval-maximum';
    for (const text of ['Retained CAPE 500 J/kg', 'hour-max gust']) expect(read()).toContain(text);
  });

  it.each([
    [2, 1, undefined, 'metric', { windowTag: '1h mean', compactWindow: '1h', totalText: '2.0 mm' }],
    [2, 1, true, 'metric', { windowTag: '1h mean', compactWindow: '1h', totalText: '2.0 mm' }],
    [3, 3, true, 'metric', { windowTag: '3h outlook mean', compactWindow: '3h outlook', totalText: '9.0 mm' }],
    [3, 3, undefined, 'metric', { windowTag: '3h mean', compactWindow: '3h', totalText: '9.0 mm' }],
    [3, 3, true, 'imperial', { windowTag: '3h outlook mean', totalText: '0.35 in' }],
    [3, 0, true, 'metric', null], [3, null, true, 'metric', null]
  ] as const)('formats a %s mm/h precip window of %sh (outlook %s, %s) (#587)', (rate, windowH, outlook, system, expected) => {
    const detail = precipIntervalDetail(rate, windowH, outlook, system);
    if (expected) expect(detail).toMatchObject(expected); else expect(detail).toBeNull();
  });

  it('carries precip interval windows and GFS outlook means into Windgram inspection (#587)', () => {
    const runStartMs = Date.parse('2026-10-30T00:00:00Z');
    const iso = (h: number) => new Date(runStartMs + h * 3_600_000).toISOString();
    const { build, sample, profile } = fixture([12, 15], 2);
    build.manifest.model = 'gfs';
    build.manifest.mapFrameCount = 1;
    build.manifest.frames = [
      { id: 'f072', validTime: iso(72), intervalStart: iso(71), intervalEnd: iso(72) },
      { id: 'f075', validTime: iso(75), intervalStart: iso(72), intervalEnd: iso(75) },
    ];
    const baseCell = { status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'gfs-native' };
    const frozenFrame: PointFrame = {
      ...sample.frames[0]!,
      ...build.manifest.frames[0]!,
      profile: profile.frames[0]!.profile,
      layers: { ...sample.frames[0]!.layers, 'sfc-temp-c': { ...baseCell, value: -4.0 }, 'precip-rate': { ...baseCell, value: 2.0 } },
    };
    const showerFrame: PointFrame = {
      ...sample.frames[1]!,
      ...build.manifest.frames[1]!,
      profile: profile.frames[1]!.profile,
      layers: { ...sample.frames[1]!.layers, 'sfc-temp-c': { ...baseCell, value: 16.0 }, 'precip-rate': { ...baseCell, value: 3.0 } },
    };
    const convert = createPointForecast(build, point);
    const site = convert(build.manifest.frames, new Map([['f072', frozenFrame], ['f075', showerFrame]]));
    expect(site.hours[0]!.precipWindowH).toBe(1);
    expect(site.hours[0]!.outlook).toBeUndefined();
    expect(site.hours[1]!.precipWindowH).toBe(3);
    expect(site.hours[1]!.outlook).toBe(true);

    const scene = buildWindgramView(site, { unitSystem: 'metric', timeZone: site.site.timeZone });
    const surface = (hour: number) => formatWindgramReading(scene, readWindgram(scene, hour, 1800), 'surface').join(' · ');
    expect(surface(0)).toContain(precipIntervalDetail(2, 1, undefined, 'metric')!.windowTag);
    expect(surface(1)).toContain(precipIntervalDetail(3, 3, true, 'metric')!.windowTag);
  });

  it('converts only changed hours as sample and profile pages arrive', () => {
    const { build, sample, profile } = fixture(Array.from({ length: 120 }, (_, i) => i + 1), 24);
    const convert = createPointForecast(build, point);
    const frames = build.manifest.frames, first = sample.frames[0];
    const loaded = new Map<string, PointFrame>([[first.id, first]]);
    const before = convert(frames, loaded).hours;
    loaded.set(first.id, { ...profile.frames[0], layers: { ...profile.frames[0].layers, ...first.layers } });
    loaded.set(sample.frames[48].id, sample.frames[48]);
    const after = convert(frames, loaded).hours;
    expect(after.flatMap((hour, index) => hour === before[index] ? [] : [index])).toEqual([0, 48]);
    expect(after[0].levels).toBe(profile.frames[0].profile.levels);
    expect(convert(frames.slice(0, 24), loaded).hours[0]).toBe(after[0]);
    expect(convert(frames, loaded).hours[48]).toBe(after[48]);
  });
});

it('draws the map\'s storm bolt in the sky strip on storm hours, both levels alike, and nothing without the layer', () => {
  const fix = fixture([14, 15, 16, 17]), frames = merged(fix);
  for (const [i, level] of [[0, 0], [1, 2], [2, 3]] as const) add(frames[i], { 'storm-level': level });
  const site = fix.forecast(frames);
  expect(site.hours.map(hour => hour.stormLevel)).toEqual([null, 2, 3, null]);
  const view = dayView(site), svg = renderWindgramSvg(view);
  // Each bolt's first point sits 0.08 of its 10 units right of its hour, at the plot top.
  const bolts = [...svg.matchAll(/<path d="M([^ ]+) ([^L]+)L[^"]*" class="wg-storm-bolt"><title>Storm<\/title>/g)].map(m => [Number(m[1]), Number(m[2])]);
  expect(bolts).toEqual([1, 2].map(i => [expect.closeTo(view.hours[i]!.x + 0.8, 1), expect.closeTo(view.top + 0.2, 1)]));
  expect(svg).toContain('storm hours with a bolt');
  const plain = renderWindgramSvg(dayView(fix.forecast(merged(fix))));
  expect(plain).not.toContain('wg-storm-bolt');
  expect(plain).not.toContain('storm hours');
  // The key names the bolt on a build that publishes storm levels.
  expect(renderWindgramKey('metric', { storms: true })).toContain('>Storm</span>');
  expect(renderWindgramKey('metric')).not.toContain('>Storm</span>');
});

it('draws storm bolts only on a stitched chart\'s shown hours', () => {
  const fix = fixture([14, 16, 18, 20, 38, 40, 42, 44], 8), frames = merged(fix);
  for (const frame of frames) add(frame, { 'storm-level': 2 });
  const site = fix.forecast(frames), days = [...new Set(site.hours.map(h => h.validAt.slice(0, 10)))];
  const view = stitchedView(site, { heightRange: 'soaring', dateKeys: days.slice(0, 2), selectedDateKey: days[0] });
  const shown = view.hours.filter((hour, i) => view.dayPanels!.some(p => i >= p.startHourIndex && i <= p.endHourIndex && hour.x >= p.left && hour.x <= p.left + p.width));
  expect(shown.length).toBeGreaterThan(0);
  expect(renderWindgramSvg(view).match(/class="wg-storm-bolt"/g)).toHaveLength(shown.length);
});

it('moves the sky strip\'s OVC badge to the widest stretch clear of storm bolts, and drops it only when none fits', () => {
  const span = { x: 100, width: 60, tier: 'ovc' as const, coverPercent: 100 };
  const badge = (bolts: number[]) => skyCoverSpanSvg(span, { top: 0 }, bolts).match(/<text x="([\d.]+)"[^>]*>OVC</)?.[1] ?? null;
  expect(badge([])).toBe('130');
  expect(badge([158])).toBe('130');
  // A bolt at the centre and one at the edge: the badge takes the left stretch.
  expect(badge([130, 160])).toBe('112.5');
  expect(badge([116, 145])).toBeNull();
});

it('normalizes negative and wrapped wind directions in compassDegrees', () => {
  expect(compassDegrees(-10)).toBe('N 350°');
  expect(compassDegrees(-0.2)).toBe('N 0°');
  expect(compassDegrees(-360)).toBe('N 0°');
  expect(compassDegrees(-370)).toBe('N 350°');
  expect(compassDegrees(359.6)).toBe('N 0°');
  expect(compassDegrees(225)).toBe('SW 225°');
});
