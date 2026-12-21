// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dewpointFromGfsV16RhC, dewpointFromTempAndRhC } from '@av/thermodynamics';
import { classifyParagliderWind, CLIMB_BANDS } from '@av/contracts/units';
import { SCENARIOS } from './fixtures/scenarios.ts';
import { scenarioForecast } from './fixtures/sounding.ts';
import { formatWindgramReading } from './windgram-readout.ts';
import { readWindgram } from './windgram-inspector.ts';
import type { PublishedForecastHour } from './internal-meteo.ts';
import { renderWindgramSvg } from './windgram-chart.ts';
import { analyzeHourCloudLayers, buildSkyCoverSpans, skyCoverageCode } from './windgram-clouds.ts';
import { tile2x2Renderer } from './windgram-callout-tile.ts';
import { cloudOktasSegments } from './windgram-callout-tile-cells.ts';
import { mpsToKnots } from './windgram-format.ts';
import { hourSampling } from './windgram-sampling.ts';
import { add, dateView, dayView, fixture, forecastOf, level, merged, noLift, point, set, tile } from '~tests/windgram-harness.ts';

describe('Windgram callout', () => {
  it('renders the hover tile with WMO 2.5+5n kt wind tiers, surface-only gusts, sky code + Clear vs Whiteout disambiguation, dewpoint and dual-halo crosshairs', () => {
    // m/s: <2.5 kt calm circle, 2.5–12.5 kt green, 12.5–17.5 kt white, 17.5–27.5 kt yellow, 27.5–47.5 kt coral, >=47.5 kt pennant.
    expect([null, 1.0, 5.5, 7.5, 13.0, 16.0, 26.0].map(classifyParagliderWind)).toEqual(['missing', 'calm', 'ok', 'moderate', 'caution', 'danger', 'pennant']);
    expect([0, 4, 15, 35, 75, 95].map(cloudOktasSegments)).toEqual([0, 0, 1, 2, 4, 5]);
    expect([0, 5, 18, 40, 72, 95].map(skyCoverageCode)).toEqual(['CLR', 'CLR', 'FEW', 'SCT', 'BKN', 'OVC']);

    const { sample, profile, view } = fixture([20, 21]);
    const frames = merged({ sample, profile });
    add(frames[0], { 'cloud-cover-total': 35 });
    const scene = view(frames);

    const defaultSvg = renderWindgramSvg(scene);
    for (const hook of ['data-cursor-vertical-halo=""', 'data-cursor-horizontal-halo=""',
      'data-cursor-point-halo=""', 'data-tile-wind-arrow=""', 'data-tile-climb-fill=""', 'data-tile-okta="4"', 'data-tile-sky-code=""',
      'data-tile-dewpoint=""', 'data-tile-rain-icon=""']) expect(defaultSvg).toContain(hook);

    // Live painting across dry, surface-gust, caution-wind/rain, and in-cloud states.
    const t = tile();
    const base = readWindgram(scene, 0, 1800);
    const oktas = () => [0, 1, 2, 3, 4].map(i => t.cls(`tile-okta="${i}"`)?.includes('is-lit') ?? false);
    // 1) W wind (downwind arrow rotated 90°) under SCT 35% sky at 300 m AGL: no surface gust aloft.
    const size = t.paint({ ...base, heightAglM: 300, speedKt: mpsToKnots(4.5), gustKt: 22, directionDeg: 270, precipitationMmHr: 0, windShear: null },
      '500 m AGL', '2,000 m MSL', { tol: true });
    expect(size).toEqual({ width: 204, height: 74 });
    expect(t.texts('cursor-badge', 'tile-wind-speed', 'tile-wind-dir', 'tile-sky-code', 'tile-cloud-text', 'tile-dewpoint', 'tile-hazard'))
      .toEqual(['▲ TOL', '16 km/h', 'W · Gnd G41', 'SCT 35%', 'Clear · RH 50%', 'Td 2°', 'Dry']);
    expect(t.el('tile-wind-arrow').getAttribute('transform')).toBe('translate(16.5 33) rotate(90)');
    // Aloft the dial is the wind alone: the ground gust does not colour its ring.
    expect([t.el('tile-dial').getAttribute('style'), t.el('tile-gust-ring').getAttribute('style')]).toEqual(['fill:#78ff78', 'fill:#78ff78']);
    expect(Number(t.el('tile-climb-fill').getAttribute('height'))).toBeGreaterThan(0);
    expect(oktas()).toEqual([true, true, false, false, false]);
    expect(t.el('tile-rain-icon').getAttribute('visibility')).toBe('hidden');

    // 1b) Near-surface hover (<=150 m AGL) shows the 10 m gust and a caution border.
    t.paint({ ...base, heightAglM: 80, speedKt: 10, gustKt: 22, directionDeg: 270, precipitationMmHr: 0, windShear: null }, '80 m AGL', '1,580 m MSL');
    expect(t.text('tile-wind-dir')).toBe('W · G41');
    // The point card's dial: the wind's barb colour on the face, the gust's on the ring.
    expect([t.el('tile-dial').getAttribute('style'), t.el('tile-gust-ring').getAttribute('style')]).toEqual(['fill:#78ff78', 'fill:#fde047']);
    expect(t.cls('cursor-back')).toContain('is-caution');
    // A ground gust under the hover height's wind leaves the ring on the face's colour.
    t.paint({ ...base, heightAglM: 140, speedKt: 20, gustKt: 14, surfaceWindSpeedMps: 4.1, directionDeg: 270, precipitationMmHr: 0, windShear: null }, '140 m AGL', '1,640 m MSL');
    expect(t.el('tile-gust-ring').getAttribute('style')).toBe('fill:#fde047');

    // 2) Yellow-tier wind with no adjectives, 0.8 mm/h, -2 °C, saturated RH >= 94%.
    t.paint({
      ...base, heightAglM: 900, speedKt: mpsToKnots(10.5), gustKt: 24, directionDeg: 292.5, temperatureF: 28.4, dewPointC: -2.4,
      relativeHumidityPercent: 96, cloudHumidityPercent: 96, cloud: 'humidity', cloudCoverTotalPercent: 85, precipitationMmHr: 0.8,
    }, '900 m AGL', '2,400 m MSL');
    expect(t.texts('cursor-badge', 'tile-wind-dir', 'tile-sky-code', 'tile-cloud-text', 'tile-temp', 'tile-dewpoint', 'tile-hazard'))
      .toEqual(['ALT', 'WNW · Gnd G45', 'OVC', '☁ In cloud · RH 96%', '❄ -2°C', 'Td -2°', '0.8 mm/h · ❄ Icing risk']);
    for (const name of ['cursor-back', 'tile-wind-bg']) expect(t.cls(name)).toContain('is-caution');
    expect(t.text('tile-wind-dir')).not.toMatch(/Caution|Strong/i);
    expect(t.cls('tile-cloud-bg')).toContain('is-cloud');
    expect(t.cls('tile-temp')).toContain('is-freeze');
    expect(t.el('tile-rain-icon').getAttribute('visibility')).toBe('visible');
  });

  it('keeps the dark inspector palette on Paper across wind and climb bands', () => {
    const fix = fixture([15], 1), view = fix.view(merged(fix)), reading = readWindgram(view, 0, 1800);
    // happy-dom applies SVG fills after removing the unsupported layer wrapper.
    const sheet = (name: string) => readFileSync(`${import.meta.dirname}/styles/windgram-${name}.css`, 'utf8')
      .replace('@layer features {', '').trimEnd().slice(0, -1);
    const host = document.createElement('div');
    host.innerHTML = `<style>${sheet('chart')}${sheet('callout-tile')}</style>${renderWindgramSvg(view)}`;
    document.body.append(host);
    try {
      const t = tile2x2Renderer.bind(host);
      const ink = (name: string) => getComputedStyle(host.querySelector(`[data-${name}]`)!).getPropertyValue('fill');
      for (const [i, band] of CLIMB_BANDS.entries()) {
        t.paint({ reading: { ...reading, estimatedClimbMps: band.minMps + 0.1, speedKt: [1, 5, 13, 20, 30, 50][i]!, gustKt: null,
          precipitationMmHr: 1, temperatureF: 28, relativeHumidityPercent: 96 },
          unitSystem: 'metric', aglText: '', mslText: '', telemetry: { compactTime: '' }, useTol: false });
        expect(ink('tile-climb-fill')).toBe(band.color);
        expect(ink('tile-climb-val')).toBe('#f1f5f9');
        expect(ink('tile-wind-speed')).toBe('#f1f5f9');
        expect(ink('tile-hazard')).toBe('#fca5a5');
      }
    } finally {
      host.remove();
    }
  });

  it.each([null, 5, 90])('separates a humid layer from low cover of %s', low => {
    const fix = fixture([15], 1);
    const frames = merged(fix), frame = frames[0]!;
    noLift(frame);
    set(frame, { 'cloud-cover-low': low, 'cloud-cover-total': 90 });
    add(frame, { 'cloud-cover-high': 90 });
    frame.profile.levels = [level(880, 1700, 10, 9.3, 3, 2), level(850, 2000, 8, 7.3, 4, 2)];
    const scene = dayView(forecastOf(fix.build, point, frames), { heightRange: 'soaring' });
    const svg = renderWindgramSvg(scene), reading = readWindgram(scene, 0, 1800);
    const t = tile();
    t.paint(reading, '300 m AGL', '1,800 m MSL');
    expect(reading.cloudCoverLowPercent).toBe(low);
    if (low === 90) {
      expect(t.text('tile-sky-code')).toBe('OVC 90%');
      expect(svg).toContain('wg-cloud-deck-ovc');
      expect(svg).not.toContain('wg-cloud-moist');
    } else {
      expect(reading.cloudLayers).toEqual([]);
      expect(reading.cloudSpanCount).toBe(0);
      expect(reading.cloudGap).toBeNull();
      expect(readWindgram(scene, 0, 1600).nearestCloudBaseAboveM).toBeNull();
      expect(svg).toContain('wg-cloud-moist');
      expect(svg).not.toContain('wg-cloud-deck-ovc');
      expect(t.text('tile-sky-code')).toMatch(/^RH 9[45]%$/);
      expect(t.text('tile-cloud-text')).toMatch(/–2000 m MSL$/);
      expect(t.cls('tile-cloud-bg')).not.toContain('is-cloud');
    }
    const hour = scene.sourceHours[0]!;
    for (const rh of [93, 94]) {
      for (const total of [69, 70]) {
        const sample = { ...hourSampling(hour), cloudHumidityPercent: [1700, 2000].map(altitudeM => ({ altitudeM, value: rh })) };
        const result = analyzeHourCloudLayers({ ...hour, surface: { ...hour.surface, cloudCoverTotalPercent: total } }, sample);
        expect(result.layers.map(l => l.coverPercent)).toEqual(low === 90 ? [90] : []);
      }
    }
  });

  it.each([[0, 95, 0], [95, 0, 95], [95, 65, 95]])('splits a humid column at both band tops for %i/%i/%i cover', (low, mid, high) => {
    const fix = fixture([15], 1), frames = merged(fix);
    noLift(frames[0]!);
    const hour = dayView(forecastOf(fix.build, point, frames), { heightRange: 'soaring' }).sourceHours[0]!;
    const sample = { ...hourSampling(hour), cloudHumidityPercent: [1000, 7000].map(altitudeM => ({ altitudeM, value: 94 })) };
    const result = analyzeHourCloudLayers({
      ...hour, fineTerrainM: null, modelTerrainM: 0, levels: [],
      surface: { ...hour.surface, cloudCoverLowPercent: low, cloudCoverMidPercent: mid, cloudCoverHighPercent: high },
    }, sample);
    const edges = ({ baseM, topM }: { baseM: number; topM: number }) => [baseM, topM];
    const bands = [[1000, 2000], [2000, 6000], [6000, 7000]], cover = [low, mid, high];
    expect(result.layers.map(edges)).toEqual(bands.filter((_, i) => cover[i]));
    expect(result.layers.map(l => l.coverPercent)).toEqual(cover.filter(Boolean));
    expect(result.moisture.map(edges)).toEqual(bands.filter((_, i) => !cover[i]));
  });

  it('models cloud depth, FEW/SCT/BKN/OVC scatteredness, multi-layer cloud decks, high cirrus vs low OVC, and Clear vs Whiteout/Cu-tower hover states', () => {
    const fix = fixture([15, 17, 19], 3);
    const frames = merged(fix);
    // 15Z: low OVC stratus 1700..1950 m, clear slot at 2250 m, SCT/BKN altocumulus 2650..3050 m, w* = 0.
    noLift(frames[0]);
    set(frames[0], { 'cloud-cover-low': 90, 'cloud-cover-total': 92 });
    frames[0].profile.levels = [
      level(900, 1700, 10, 9.8, 3, 2), // ~99% RH
      level(875, 1950, 8.5, 8.0, 4, 2), // ~97% RH
      level(845, 2250, 7.0, -4.0, 5, 3), // ~45% RH clear window
      level(805, 2650, 2.0, -0.2, 7, 4), // ~85% RH alto deck
      level(765, 3050, -1.0, -3.0, 8, 5), // ~86% RH
    ];
    // 17Z: SCT Cu, base 2200 m, parcel top 3450 m (1,250 m deep), w* 2.8 m/s, low cloud 38%.
    set(frames[1], { 'usable-lift-msl': 2200, 'usable-lift-agl': 700, 'thermal-top-msl': 3450, 'thermal-velocity': 2.8 });
    set(frames[1], { 'cloud-cover-low': 38, 'cloud-cover-total': 38 });
    add(frames[1], { 'surface-lcl-msl': 2200 });
    Object.assign(frames[1].derived, { effectiveCloudLimitM: 2200, cuPotentialM: 1250, cloudCapped: true, overdeveloped: false });
    // 19Z: blue thermals with BL shear (B/S 3) under 95% high cirrus only.
    set(frames[2], { 'usable-lift-msl': 2400, 'usable-lift-agl': 900, 'thermal-top-msl': 2550, 'thermal-velocity': 2.0 });
    set(frames[2], { 'cloud-cover-low': 0, 'cloud-cover-total': 95 });
    add(frames[2], { 'surface-lcl-msl': 3500 });
    Object.assign(frames[2].derived, { effectiveCloudLimitM: 3500, cloudCapped: false, overdeveloped: false, buoyancyShearRatio: 0.28 });

    const site = forecastOf(fix.build, point, frames);
    const scene = dayView(site, { heightRange: 'soaring' });
    const svg = renderWindgramSvg(scene);
    const hooks = ['class="wg-cloud-deck-sct"', 'class="wg-cloud-deck-ovc"', 'data-cumulus="cu"', 'class="wg-sky-high"', '>HI OVC<'];
    for (const hook of hooks) expect(svg).toContain(hook);
    expect(svg).not.toContain('data-cu-tower=');

    const h0 = analyzeHourCloudLayers(site.hours[0], hourSampling(site.hours[0]), scene.topM);
    expect(h0.layers).toHaveLength(2);
    expect(h0.layers.map(layer => layer.saturated)).toEqual([true, false]);

    const t = tile();
    // a) Inside the lower saturated OVC stratus.
    t.paint(readWindgram(scene, 0, 1820), '320 m AGL', '1,820 m MSL');
    expect(t.text('tile-sky-code')).toBe('OVC 90%');
    expect(t.text('tile-cloud-text')).toMatch(/^Deck ↕ \d+ m$/);
    expect(t.cls('tile-cloud-bg')).toContain('is-cloud');
    // b) Clear slot between decks.
    t.paint({ ...readWindgram(scene, 0, 2250), precipitationMmHr: 0 }, '750 m AGL', '2,250 m MSL');
    expect(t.texts('tile-sky-code', 'tile-hazard')).toEqual(['2 LYR', 'Dry · 2 layers']);
    expect(t.text('tile-cloud-text')).toMatch(/^Gap ↕ \d+ m$/);
    expect(t.cls('tile-cloud-bg')).not.toContain('is-cloud');
    // c) Inside the upper non-saturated altocumulus band.
    t.paint(readWindgram(scene, 0, 2850), '1,350 m AGL', '2,850 m MSL');
    expect(t.text('tile-cloud-text')).toMatch(/^Deck ↕ \d+ m$/);
    expect(t.cls('tile-cloud-bg')).toContain('is-cloud');
    // d) Below Cu base, at the TOL Cu base, and inside the Cu tower.
    t.paint(readWindgram(scene, 1, 1850), '350 m AGL', '1,850 m MSL');
    expect(t.texts('tile-sky-code', 'tile-cloud-text')).toEqual(['SCT 38%', 'Clear · Base +350 m']);
    t.paint(readWindgram(scene, 1, 2200), '700 m AGL', '2,200 m MSL', { tol: true });
    expect(t.texts('tile-climb-sub', 'tile-cloud-text', 'tile-hazard')).toEqual(['▲ Cu base', 'Cu ↕ 1,250 m', '⚠ Cloud suck']);
    t.paint(readWindgram(scene, 1, 2650), '1,150 m AGL', '2,650 m MSL');
    expect(t.texts('tile-climb-sub', 'tile-sky-code', 'tile-cloud-text', 'tile-hazard'))
      .toEqual(['☁ In Cu tower', 'SCT Cu', 'Cu ↕ 1,250 m', '⚠ Cloud suck']);
    const reading = readWindgram(scene, 1, 2650);
    const layer = { ...reading.activeCloudLayer!, coverPercent: 72.275390625, coverageCode: 'BKN' as const };
    for (const activeCloudLayer of [layer, null]) {
      t.paint({ ...reading, cloudLayers: [layer], activeCloudLayer, cloudCoverTotalPercent: 72, cloud: activeCloudLayer ? 'humidity' : null }, '', '');
      expect(t.text('tile-sky-code')).toBe('BKN 72%');
    }
    // e) Sheared thermal under high cirrus only; Sheared outranks neutral Warm aloft and gates on climb >= 0.2 m/s.
    const shearedReading = readWindgram(scene, 2, 1900);
    t.paint(shearedReading, '400 m AGL', '1,900 m MSL');
    expect(t.texts('tile-sky-code', 'tile-cloud-text', 'tile-climb-sub', 'tile-hazard'))
      .toEqual(['HI 95%', 'Clear · High cirrus', '▲ Sheared lift', 'Sheared']);
    expect(t.cls('tile-okta="0"')).toContain('is-high');
    t.paint({ ...shearedReading, warmLayerAloft: true }, '400 m AGL', '1,900 m MSL');
    expect(t.text('tile-hazard')).toBe('Sheared');
    t.paint({ ...shearedReading, estimatedClimbMps: 0.15 }, '400 m AGL', '1,900 m MSL');
    expect(t.text('tile-climb-sub')).toBe('▲ Thermal');
    expect(t.text('tile-hazard')).not.toContain('Sheared');
    // Stable wave ascent aloft does not emit B/S Sheared in quadrant 4, and rain suppresses ▲ Sheared lift.
    t.paint({ ...shearedReading, estimatedClimbMps: null, waveVelocityMps: 1.2 }, '1,500 m AGL', '3,000 m MSL');
    expect(t.text('tile-climb-sub')).toBe('△ Model ascent');
    expect(t.text('tile-hazard')).not.toContain('Sheared');
    t.paint({ ...shearedReading, precipitationMmHr: 0.5 }, '400 m AGL', '1,900 m MSL');
    expect(t.text('tile-climb-sub')).toBe('▲ Thermal');
  });

  it('counts touching and overlapping layers once and measures only a sampled gap', () => {
    const s = SCENARIOS.find(s => s.id === 'cu-under-deck')!;
    const view = dateView(scenarioForecast(s), s.date);
    const i = view.hours.findIndex(h => h.label === '16');
    const reading = readWindgram(view, i, 2240);
    expect(reading.cloudLayers).toHaveLength(3);
    expect(reading.cloudSpanCount).toBe(2);
    expect(reading.activeCloudLayer).toBeNull();
    const tileView = tile();
    tileView.paint(reading, '', '');
    expect(tileView.texts('tile-sky-code', 'tile-cloud-text')).toEqual(['2 LYR', 'Gap ↕ 129 m']);
    expect(formatWindgramReading(view, reading, 'height')).toEqual(expect.arrayContaining([
      '2 cloud layers', 'Cloud gap 129 m · 2,179 m–2,308 m MSL',
    ]));
    tileView.paint({ ...reading, cloudGap: { baseM: 2240, topM: 2240.2 } }, '', '');
    expect(tileView.text('tile-cloud-text')).toBe('Gap ↕ <1 m');
    tileView.paint({ ...reading, precipitationMmHr: 1 }, '', '', { unit: 'imperial' });
    expect(tileView.text('tile-cloud-text')).toBe('Gap ↕ 424 ft');
    expect(tileView.text('tile-hazard')).toContain('in/h');

    const analysis = view.cloudAnalyses![i]!;
    const [low, cu, high] = analysis.layers;
    expect(readWindgram(view, i, 1900).activeCloudLayer).toBe(low);
    expect(readWindgram(view, i, 2070).activeCloudLayer).toBe(cu);
    const withCu = (topM: number) => readWindgram({
      ...view, cloudAnalyses: view.cloudAnalyses!.map(a => a === analysis ? {
        ...analysis, layers: [low!, { ...cu!, topM, depthM: topM - cu!.baseM }, high!],
      } : a),
    }, i, 2240);
    expect(withCu(high!.baseM)).toMatchObject({ cloudSpanCount: 1, cloudGap: null });
    expect(withCu(cu!.baseM)).toMatchObject({ cloudSpanCount: 2, nearestCloudTopBelowM: low!.topM });
    const sample = view.sampling[i]!;
    const rh = [...sample.cloudHumidityPercent!, { altitudeM: 2200, value: NaN }].sort((a, b) => a.altitudeM - b.altitudeM);
    const missing = readWindgram({ ...view, sampling: view.sampling.map(m => m === sample ? { ...m, cloudHumidityPercent: rh } : m) }, i, 2240);
    expect(missing.cloudGap).toBeNull();
    expect(missing.nearestCloudBaseAboveM).toBe(high!.baseM);
    tileView.paint({ ...missing, relativeHumidityPercent: null, cloudHumidityPercent: null }, '', '');
    expect(tileView.text('tile-cloud-text')).toContain('RH — · Base');
  });

  it('recovers physical liquid RH and dewpoint on GFS cold clouds without false Icing risk', () => {
    const { build, profile } = fixture([18, 21], 2);
    const [f018, f021] = profile.frames;
    // f018 at 600 hPa: dewpoint from 99.58% GFS RH (~85.41% liquid RH); f021: -19.82 °C with 95.12% GFS RH (~78.29% liquid RH).
    for (const f of [f018, f021]) add(f, { 'cloud-cover-low': 95, 'cloud-cover-mid': 95, 'cloud-cover-total': 95 });
    f018.profile.modelTerrainM = 1200;
    f018.layers['sfc-temp-c']!.value = 2;
    add(f018, { 'sfc-dewpoint-c': -2 });
    f018.profile.levels = [level(850, 1500, -2, dewpointFromTempAndRhC(-2, 70), 6, 0), level(600, 4159, -17.72, dewpointFromGfsV16RhC(-17.72, 99.58), 14, 0)];
    f021.profile.modelTerrainM = 1200;
    f021.profile.levels = [level(850, 1500, -3, dewpointFromTempAndRhC(-3, 70), 6, 0), level(600, 4170, -19.82, dewpointFromGfsV16RhC(-19.82, 95.12), 15, 0)];
    const view = dayView(forecastOf(build, { lat: 47.25, lon: -121.75 }, profile.frames), { heightRange: 'full' });

    const at4159 = readWindgram(view, 0, 4159);
    expect(at4159.relativeHumidityPercent!).toBeCloseTo(85.41, 1);
    expect(at4159.cloudHumidityPercent!).toBeGreaterThanOrEqual(94);
    expect(at4159.dewPointC!).toBeLessThan(-19.5);
    const at4170 = readWindgram(view, 1, 4170);
    expect(at4170.relativeHumidityPercent!).toBeCloseTo(78.4, 0);
    expect(at4170.cloudHumidityPercent!).toBeGreaterThanOrEqual(94);

    const t = tile();
    for (const reading of [at4159, at4170]) {
      t.paint({ ...reading, precipitationMmHr: 0 }, '2,960 m AGL', '4,160 m MSL');
      expect(t.text('tile-cloud-text')).toContain('☁ Cold cloud');
      expect(t.text('tile-hazard')).not.toContain('Icing');
    }
  });
});

describe('sky cover strip', () => {
  const view = { viewHours: [{ x: 10 }], columnWidth: 20, leftBound: 0, rightBound: 20, highCloudOnly: [false] };
  const spans = (total: number | null) => buildSkyCoverSpans({ ...view, sourceHours: [{
    modelTerrainM: 0, fineTerrainM: null, thermalTopM: null, thermalVelocityMps: null, nativeUsableLiftTopM: null,
    effectiveCloudLimitM: null, surfaceLclM: null, mixedLayerLclM: null, cloudCapped: null, overdeveloped: null,
    mapLift: { mslM: null, msl: { status: 'unavailable' } }, surface: { cloudCoverTotalPercent: total, cloudCoverLowPercent: null },
  } as unknown as PublishedForecastHour] });

  it('follows model total cloud even when the humidity is saturated', () => {
    expect(spans(0)).toEqual([]);
    expect(spans(70)[0]).toMatchObject({ tier: 'bkn', coverPercent: 70 });
  });

  it('leaves the strip blank without total cloud', () => {
    expect(spans(null)).toEqual([]);
  });
});
