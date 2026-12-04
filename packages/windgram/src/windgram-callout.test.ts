import { describe, expect, it } from 'vitest';
import { dewpointFromGfsV16RhC, dewpointFromTempAndRhC } from '@av/thermodynamics';
import { classifyParagliderWind } from '@av/contracts/units';
import { mountWindgram } from './dom.ts';
import { readWindgram } from './model.ts';
import type { PublishedForecastHour } from './internal-meteo.ts';
import { renderWindgramSvg } from './svg.ts';
import { analyzeHourCloudLayers, buildSkyCoverSpans, skyCoverageCode } from './windgram-clouds.ts';
import { cloudOktasSegments } from './windgram-callout-tile-cells.ts';
import { mpsToKnots } from './windgram-format.ts';
import { hourSampling } from './windgram-sampling.ts';
import { FakeElement, fixture, point } from './windgram-test-fixture.ts';
import { add, dayView, forecastOf, level, merged, noLift, set, tile } from '../../../tests/windgram-harness.ts';

describe('Windgram callout', () => {
  it('renders Option B 2x2 Instrument Tile by default with WMO 2.5+5n kt wind tiers, surface-only gusts, METAR sky code + Clear vs Whiteout disambiguation, dewpoint, dual-halo crosshairs, and pluggable variant swapping', () => {
    // m/s: <2.5 kt calm circle, 2.5–12.5 kt green, 12.5–17.5 kt white, 17.5–27.5 kt yellow, 27.5–47.5 kt coral, >=47.5 kt pennant.
    expect([null, 1.0, 5.5, 7.5, 13.0, 16.0, 26.0].map(classifyParagliderWind)).toEqual(['missing', 'calm', 'ok', 'moderate', 'caution', 'danger', 'pennant']);
    expect([0, 4, 15, 35, 75, 95].map(cloudOktasSegments)).toEqual([0, 0, 1, 2, 4, 5]);
    expect([0, 5, 18, 40, 72, 95].map(skyCoverageCode)).toEqual(['CLR', 'CLR', 'FEW', 'SCT', 'BKN', 'OVC']);

    const { sample, profile, view } = fixture([20, 21]);
    const frames = merged({ sample, profile });
    add(frames[0], { 'cloud-cover-total': 35 });
    const scene = view(frames);

    const defaultSvg = renderWindgramSvg(scene);
    for (const hook of ['windgram-hybrid', 'data-callout-variant="tile-2x2"', 'data-cursor-vertical-halo=""', 'data-cursor-horizontal-halo=""',
      'data-cursor-point-halo=""', 'data-tile-wind-arrow=""', 'data-tile-climb-fill=""', 'data-tile-okta="4"', 'data-tile-sky-code=""',
      'data-tile-dewpoint=""', 'data-tile-rain-icon=""']) expect(defaultSvg).toContain(hook);
    const classicSvg = renderWindgramSvg(scene, { calloutVariant: 'classic' });
    expect(classicSvg).toContain('data-callout-variant="classic"');
    expect(classicSvg).toContain('data-cursor-soar=""');
    expect(classicSvg).not.toContain('data-tile-wind-arrow=""');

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
    expect(t.cls('tile-wind-speed')).toContain('is-ok');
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
      .toEqual(['ALT', 'WNW · Gnd G44', 'OVC', '☁ In cloud · RH 96%', '❄ -2°C', 'Td -2°', '0.8 mm/h · ❄ Icing risk']);
    for (const name of ['cursor-back', 'tile-wind-bg']) expect(t.cls(name)).toContain('is-caution');
    expect(t.text('tile-wind-dir')).not.toMatch(/Caution|Strong/i);
    expect(t.cls('tile-cloud-bg')).toContain('is-cloud');
    expect(t.cls('tile-temp')).toContain('is-freeze');
    expect(t.el('tile-rain-icon').getAttribute('visibility')).toBe('visible');

    // 3) Live runtime variant swap via setCalloutVariant.
    const host = new FakeElement('div');
    const mounted = mountWindgram(host as unknown as HTMLElement, {
      view: scene, idPrefix: 'swap-callout', selectedValidAt: scene.hours[0].validAt, inspectionMode: 'magnetic',
    });
    expect(host.innerHTML).toContain('data-callout-variant="tile-2x2"');
    for (const variant of ['classic', 'tile-2x2'] as const) {
      mounted.setCalloutVariant(variant);
      expect(host.innerHTML).toContain(`data-callout-variant="${variant}"`);
    }
    mounted.dispose();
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
    expect(t.text('tile-sky-code')).toBe('OVC 100%');
    expect(t.text('tile-cloud-text')).toMatch(/^☁ In cloud · \d+ m$/);
    expect(t.cls('tile-cloud-bg')).toContain('is-cloud');
    // b) Clear slot between decks.
    t.paint({ ...readWindgram(scene, 0, 2250), precipitationMmHr: 0 }, '750 m AGL', '2,250 m MSL');
    expect(t.texts('tile-sky-code', 'tile-hazard')).toEqual(['2 LYR', 'Dry · 2 layers']);
    expect(t.text('tile-cloud-text')).toMatch(/^Clear · Base \+\d+ m$/);
    expect(t.cls('tile-cloud-bg')).not.toContain('is-cloud');
    // c) Inside the upper non-saturated altocumulus band.
    t.paint(readWindgram(scene, 0, 2850), '1,350 m AGL', '2,850 m MSL');
    expect(t.text('tile-cloud-text')).toMatch(/^☁ (SCT|BKN) deck · \d+ m$/);
    expect(t.cls('tile-cloud-bg')).toContain('is-cloud');
    // d) Below Cu base, at the TOL Cu base, and inside the Cu tower.
    t.paint(readWindgram(scene, 1, 1850), '350 m AGL', '1,850 m MSL');
    expect(t.texts('tile-sky-code', 'tile-cloud-text')).toEqual(['SCT 38%', 'Clear · Base +350 m']);
    t.paint(readWindgram(scene, 1, 2200), '700 m AGL', '2,200 m MSL', { tol: true });
    expect(t.texts('tile-climb-sub', 'tile-cloud-text', 'tile-hazard')).toEqual(['▲ Cu base', 'Cu base · 1,250 m deep', '⚠ Cloud suck']);
    t.paint(readWindgram(scene, 1, 2650), '1,150 m AGL', '2,650 m MSL');
    expect(t.texts('tile-climb-sub', 'tile-sky-code', 'tile-cloud-text', 'tile-hazard'))
      .toEqual(['☁ In Cu tower', 'SCT Cu', '☁ In Cu · 1,250 m deep', '⚠ Cloud suck']);
    // e) Sheared thermal under high cirrus only.
    t.paint(readWindgram(scene, 2, 1900), '400 m AGL', '1,900 m MSL');
    expect(t.texts('tile-sky-code', 'tile-cloud-text', 'tile-climb-sub', 'tile-hazard'))
      .toEqual(['HI 95%', 'Clear · High cirrus', '▲ Sheared lift', 'B/S 3 · Sheared']);
    expect(t.cls('tile-okta="0"')).toContain('is-high');
  });

  it('recovers physical liquid RH and dewpoint on GFS cold clouds without false Icing risk', () => {
    const { build, profile } = fixture([18, 21], 2);
    const [f018, f021] = profile.frames;
    // f018 at 600 hPa: dewpoint from 99.58% GFS RH (~85.41% liquid RH); f021: -19.82 °C with 95.12% GFS RH (~78.29% liquid RH).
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
  const view = { viewHours: [{ x: 10 }], columnWidth: 20, leftBound: 0, rightBound: 20, topM: 4000 };
  const sampling = [{ cloudHumidityPercent: [{ altitudeM: 3800, value: 99 }, { altitudeM: 4000, value: 99 }] }] as unknown as
    Parameters<typeof buildSkyCoverSpans>[0]['sampling'];
  const spans = (total: number | null) => buildSkyCoverSpans({ ...view, sampling, sourceHours: [{
    modelTerrainM: 0, fineTerrainM: null, thermalTopM: null, thermalVelocityMps: null, nativeUsableLiftTopM: null,
    effectiveCloudLimitM: null, surfaceLclM: null, mixedLayerLclM: null, cloudCapped: null, overdeveloped: null,
    mapLift: { mslM: null, msl: { status: 'unavailable' } }, surface: { cloudCoverTotalPercent: total, cloudCoverLowPercent: null },
  } as unknown as PublishedForecastHour] });

  it('follows model total cloud even when the humidity is saturated', () => {
    expect(spans(0)).toEqual([]);
    expect(spans(70)[0]).toMatchObject({ tier: 'bkn', coverPercent: 70 });
  });

  it('infers cover from humidity only when total cloud is missing', () => {
    expect(spans(null)[0]).toMatchObject({ tier: 'ovc', coverPercent: 95 });
  });
});
