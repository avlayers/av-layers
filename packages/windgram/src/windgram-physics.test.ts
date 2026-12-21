// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { createPointForecast } from './from-av-profile.ts';
import { readWindgram } from './windgram-inspector.ts';
import { renderWindgramKey } from './windgram-key.ts';
import { renderWindgramSvg } from './windgram-chart.ts';
import { omegaToVerticalVelocityMps } from './windgram-atmosphere.ts';
import { classifyConvectiveCloudRegime } from './windgram-clouds.ts';
import { windBarbSpeedColor } from '@av/contracts/units';
import { heightToY } from './windgram-vertical.ts';
import { add, dateView, dayView, fixture, forecastOf, level, merged, noLift, point, set, stitchedView, tile } from '~tests/windgram-harness.ts';

describe('Windgram physics', () => {
  it('renders the climb chart: Lenschow climb dome bounded by TOL, inversion lids, contoured RH cloud decks, OVC ceiling strip, active Cu only at LCL, and no root SVG title tooltip', () => {
    const day1 = [14, 16, 18, 20];
    const day2 = [38, 40, 42, 44];
    const fix = fixture([...day1, ...day2], 8);
    const frames = merged(fix);

    // Day 1: morning surface inversion at 14Z (7a/9a), strong Cu-capped afternoon thermal at 18Z (thermalTop=2850 >= LCL=2800), and 100% high overcast at 18Z-20Z.
    noLift(frames[0]!);
    // Create a true morning temperature inversion (+2°C warmer at 1800m than 2m surface)
    frames[0]!.layers['sfc-temp-c']!.value = 8;
    frames[0]!.profile.levels[0]!.temperatureC = 11;

    // Peak afternoon hour (index 2): strong w* = 2.4 m/s reaching effectiveCloudLimitM (2800m) + 100% total sky cover
    set(frames[2]!, { 'usable-lift-msl': 2800, 'usable-lift-agl': 1300, 'thermal-top-msl': 2850, 'thermal-velocity': 2.4, 'cloud-cover-total': 100 });
    add(frames[2]!, { 'surface-lcl-msl': 2800 });
    set(frames[3]!, { 'cloud-cover-total': 95 });

    // Day 2: completely dead overcast day (w* = 0, no usable lift, saturated RH >= 95% cloud layer, and an elevated unstable lapse layer aloft that must NOT paint a false thermal blob!)
    for (const i of [4, 5, 6, 7]) {
      noLift(frames[i]!);
      set(frames[i]!, { 'cloud-cover-total': 100, 'cloud-cover-low': 100 });
      // Saturated overcast cloud layer at 2400..3000m (T === Td)
      frames[i]!.profile.levels[1]!.dewPointC = frames[i]!.profile.levels[1]!.temperatureC;
      frames[i]!.profile.levels[2]!.dewPointC = frames[i]!.profile.levels[2]!.temperatureC;
    }

    const site = fix.forecast(frames);
    const allDays = [...new Set(site.hours.map(h => h.validAt.slice(0, 10)))];

    // 1) Stitched 2-day scene
    const stitched = stitchedView(site, { unitSystem: 'imperial', heightRange: 'soaring', widthPx: 620, heightPx: 320, dateKeys: allDays });
    const internal = stitched;

    // Day 1 has climb dome paths & morning inversion; Day 2 (dead overcast) has ZERO climb paths inside its x-span!
    const climbFields = internal.fields.filter(f => f.className.startsWith('wg-climb-'));
    expect(climbFields.length).toBeGreaterThanOrEqual(3);
    const day2Left = internal.dayPanels![1]!.left;
    for (const cf of climbFields) {
      const xs = [...cf.path.matchAll(/[ML](-?\d+(?:\.\d+)?)/g)].map(m => Number(m[1]));
      expect(xs.every(x => x < day2Left)).toBe(true);
    }
    expect([
      internal.fields.some(f => f.className.startsWith('wg-inversion-')),
      internal.cloudDeckFields?.some(f => f.className === 'wg-cloud-deck-ovc'),
      internal.skyCoverSpans?.some(s => s.tier === 'ovc'),
    ]).toEqual([true, true, true]);

    const svg = renderWindgramSvg(stitched);
    // Root SVG uses aria-label + aria-describedby with NO root <title> tooltip before <desc>.
    expect(svg).toContain('aria-label="Wind, temperature and clouds by hour and altitude"');
    expect(svg).not.toMatch(/<svg[^>]*><title/);
    // High-contrast haloed TOL curve, top OVC sky-cover strip, contoured cloud deck, and active Cu only where lift reaches LCL.
    for (const hook of ['class="wg-tol-halo"', 'class="wg-tol-core"', 'data-sky-cover="ovc"', '>OVC<', 'class="wg-cloud-deck-ovc"', 'data-cumulus="cu"']) {
      expect(svg).toContain(hook);
    }
    expect(renderWindgramKey('imperial', { usesDsm: true })).toContain('Net climb (ft/min)');
  });

  it('models multi-regime soaring days faithfully: native-tail continuity past mapFrameCount, OD cumulus with zero fake lightning, Scorer-gated mountain wave w(ω), WMO 2.5+5n kt wind barbs, and -20..0°C SLW icing', () => {
    // 1) Exact hydrostatic vertical velocity conversion & WMO 2.5+5n knot wind barb speed coding
    // At 750 hPa, 0°C (273.15 K), ω = -10 Pa/s -> w = (10 * 287.05 * 273.15) / (75000 * 9.80665) ≈ +1.066 m/s (+210 fpm)
    const wWave = omegaToVerticalVelocityMps(-10, 0, 750, 2500);
    expect(wWave).toBeCloseTo(1.066, 2);
    expect(omegaToVerticalVelocityMps(8, 0, 750, 2500)).toBeLessThan(-0.8);
    expect([1.5, 8.5, 11.5, 15, 24, 26, 32, 52].map(windBarbSpeedColor)).toEqual([
      '#78ff78', '#78ff78', '#78ff78', '#ffffff', '#fde047', '#fde047', '#fca5a5', '#e879f9',
    ]);

    // 2) Multi-day forecast where mapFrameCount covers ONLY Day 1 (4 frames), Day 2 is native-tail ('unavailable' fine surface),
    // and Day 3 is a 0-fpm winter mountain-wave day with strong resolved ascent aloft in statically stable air.
    const day1 = [14, 16, 18, 20];
    const day2 = [38, 40, 42, 44];
    const day3 = [62, 64, 66, 68];
    const { build, sample, profile } = fixture([...day1, ...day2, ...day3], 4);
    const frames = merged({ sample, profile });

    // Day 1 afternoon: Frame 2 has OD spreadout (overdeveloped = true, CAPE = 400), Frame 3 has high instability (CAPE = 1450 J/kg) + 30 kt & 52 kt upper winds (no fake lightning!)
    for (const [i, msl, agl, top, lcl, w, cape] of [[2, 2500, 1000, 2600, 2450, 2.2, 400], [3, 2550, 1050, 2700, 2500, 2.6, 1450]]) {
      set(frames[i]!, { 'usable-lift-msl': msl, 'usable-lift-agl': agl, 'thermal-top-msl': top, 'thermal-velocity': w });
      add(frames[i]!, { 'surface-lcl-msl': lcl, 'cape-jkg': cape });
      Object.assign(frames[i]!.derived, { overdeveloped: true, cloudCapped: true });
    }

    // Day 2 (indices 4..7): beyond mapFrameCount -> fine usable-lift-msl is 'unavailable', but native w* = 2.3 m/s & thermal-top-msl = 2750 m!
    for (const i of [5, 6]) {
      frames[i]!.layers['thermal-velocity']!.value = 2.3;
      frames[i]!.layers['thermal-top-msl']!.value = 2750;
      frames[i]!.derived.effectiveCloudLimitM = 2900;
    }
    frames[4]!.layers['thermal-velocity']!.value = 0;
    frames[7]!.layers['thermal-velocity']!.value = 0;

    // Day 3 (indices 8..11): 0 fpm winter mountain wave day (w* = 0) with strong 29 kt..52.5 kt upper wind & resolved wave ascent (omegaPaS = -14..-16 Pa/s at 2400..3000m)
    for (const i of [8, 9, 10, 11]) {
      frames[i]!.layers['thermal-velocity']!.value = 0;
      frames[i]!.layers['thermal-top-msl']!.value = 1500;
      frames[i]!.profile.levels[1]!.omegaPaS = -14;
      frames[i]!.profile.levels[1]!.uWindMps = 15; // 29.2 kt (#fca5a5 coral)
      frames[i]!.profile.levels[1]!.vWindMps = 0;
      frames[i]!.profile.levels[2]!.omegaPaS = -16;
      frames[i]!.profile.levels[2]!.uWindMps = 27; // 52.5 kt WMO pennant (#e879f9 magenta)
      frames[i]!.profile.levels[2]!.vWindMps = 0;
    }

    const site = forecastOf(build, point, frames);
    const allDays = [...new Set(site.hours.map(h => h.validAt.slice(0, 10)))];

    // Verify native-tail Day 2 keeps usableLiftTopM === null while populating nativeUsableLiftTopM, and high CAPE never synthesizes fake 'cb' lightning!
    expect(site.hours[5]!.mapLift.mslM).toBeNull();
    expect(site.hours[5]!.nativeUsableLiftTopM).toBeGreaterThan(2400);
    expect([2, 3].map(i => classifyConvectiveCloudRegime(site.hours[i]!))).toEqual(['od', 'od']);

    // Pure native-tail 1-day view on Day 2 scales to soaring ceiling (not 15 km full atmosphere!) and renders climb dome + dashed native ceiling
    const day2Scene = dateView(site, allDays[1]!);
    expect(day2Scene.topM).toBeLessThan(5000);
    const day2Svg = renderWindgramSvg(day2Scene);
    expect(day2Svg).toContain('class="wg-climb-');
    expect(day2Svg).toContain('data-native-lift-ceiling=""');
    const day2MidReading = readWindgram(day2Scene, 1, 2000);
    expect(day2MidReading.estimatedClimbMps).toBeGreaterThan(1.0);

    // Pure winter wave 1-day view on Day 3 scales to encompass wave lift at 3000 m and renders cyan wave contours without false thermal climb
    const day3Scene = dateView(site, allDays[2]!);
    expect(day3Scene.topM).toBeGreaterThan(3000);
    const day3Svg = renderWindgramSvg(day3Scene);
    expect(day3Svg).toContain('class="wg-wave-lift"');
    expect(day3Svg).toContain('class="wg-wave-strong"');
    expect(day3Svg).not.toContain('class="wg-climb-');
    const waveReading = readWindgram(day3Scene, 1, 2400);
    expect(waveReading.estimatedClimbMps).toBeNull();
    expect(waveReading.waveVelocityMps).toBeGreaterThan(1.2);
    expect(waveReading.lapseCPer1000Ft).toBeGreaterThan(-2.45);

    // Adversarial Scorer check: a dry-adiabatic convective chimney (-3.05 °C/1kft) must NOT emit laminar wave contours!
    const chimney = [[1800, 18, -4, 14, -15], [2400, 12, -6, 15, -16], [3000, 6, -8, 15, -16], [3600, 0, -10, 15, -14]] as const;
    const adiabaticFrames = frames.slice(8, 12).map(frame => ({
      ...frame,
      profile: {
        ...frame.profile,
        levels: chimney.map(([heightM, temperatureC, dewPointC, uWindMps, omegaPaS], k) =>
          ({ ...frame.profile.levels[k]!, heightM, temperatureC, dewPointC, uWindMps, vWindMps: 0, omegaPaS })),
      },
    }));
    const adiabaticSite = createPointForecast(build, point)(build.manifest.frames.slice(8, 12), new Map(adiabaticFrames.map(f => [f.id, f])));
    const adiabaticScene = dayView(adiabaticSite, { heightRange: 'soaring' });
    expect(renderWindgramSvg(adiabaticScene)).not.toContain('class="wg-wave-lift"');

    // Stitched 3-day SVG renders OD cloud (zero fake lightning bolts), coral 30kt & magenta 50kt+ wind barbs, dashed native Day 2 ceiling, and Day 3 wave band
    const stitched = stitchedView(site, {
      unitSystem: 'imperial', heightRange: 'soaring', widthPx: 640, heightPx: 340, dateKeys: allDays.slice(0, 3),
    });
    const stitchedSvg = renderWindgramSvg(stitched);
    for (const hook of ['data-cumulus="od"', 'wg-barb-danger', 'wg-barb-pennant',
      'data-native-lift-ceiling=""', 'class="wg-wave-lift"']) expect(stitchedSvg).toContain(hook);
    for (const hook of ['data-cumulus="cb"', 'wg-cloud-cb-bolt', 'style="color:']) expect(stitchedSvg).not.toContain(hook);

    // Tile callout across Cu-base TOL, wave vs ascent, -20..0 °C SLW icing vs -35 °C cirrus, plain CAPE, inversion and unit-aware shear.
    const t = tile();
    const imperial = { unit: 'imperial' } as const;
    // a) Cu-capped TOL + OD spreadout
    expect(stitched.hours[2]!.usableLiftTopM).toBe(2450);
    t.paint(readWindgram(stitched, 2, stitched.hours[2]!.usableLiftTopM!), '3,120 ft AGL', '8,040 ft MSL', { ...imperial, tol: true });
    expect(t.texts('tile-climb-sub', 'tile-hazard')).toEqual(['▲ Cu base', 'OD spreadout']);

    // b) High CAPE: plain CAPE text, no lightning bolt.
    t.paint(readWindgram(stitched, 3, 2200), '2,300 ft AGL', '7,200 ft MSL', imperial);
    expect(t.text('tile-hazard')).toBe('CAPE 1,450');
    expect(t.text('tile-hazard')).not.toContain('⚡');

    // c) Neutral model vertical motion ('△ Model ascent' / '▽ Subsidence').
    const wave = (over: Partial<typeof waveReading>, unit: 'imperial' | 'metric' = 'imperial', agl = '2,950 ft AGL', msl = '7,870 ft MSL') =>
      t.paint({ ...waveReading, ...over }, agl, msl, { unit });
    wave({});
    expect(t.text('tile-climb-sub')).toBe('△ Model ascent');
    expect(t.cls('tile-climb-fill')).toContain('is-wave');
    wave({ lapseCPer1000Ft: -2.9 });
    expect(t.text('tile-climb-sub')).toBe('△ Model ascent');
    wave({ waveVelocityMps: -1.4 });
    expect(t.text('tile-climb-val')).toMatch(/^-\d+ ft\/min$/);
    expect(t.text('tile-climb-sub')).toBe('▽ Subsidence');
    wave({ waveVelocityMps: -0.5 }, 'metric', '900 m AGL', '2,400 m MSL');
    expect(t.texts('tile-climb-val', 'tile-climb-sub')).toEqual(['-0.5 m/s', '▽ Subsidence']);

    // d) Supercooled liquid icing (-4 °C, liquid RH >= 94%) vs -35 °C glaciated cirrus.
    const slw = { waveVelocityMps: 0, temperatureF: 24.8, relativeHumidityPercent: 96, cloud: 'humidity' as const, precipitationMmHr: 0 };
    wave(slw, 'metric', '4,000 ft AGL', '8,900 ft MSL');
    expect(t.texts('tile-temp', 'tile-hazard', 'tile-climb-sub')).toEqual(['❄ -4°C', '❄ Icing risk', 'No thermal']);
    const cirrus = { temperatureF: -31, cloud: 'humidity' as const, precipitationMmHr: 0, capeJkg: 0, windShear: null, overdeveloped: false };
    wave(cirrus, 'metric', '28,000 ft AGL', '33,000 ft MSL');
    expect(t.texts('tile-temp', 'tile-hazard')).toEqual(['❄ -35°C', 'Dry']);

    // e) Inversion lid and unit-aware vertical wind shear.
    const dry = { waveVelocityMps: 0, cloud: null, capeJkg: 0, overdeveloped: false };
    wave({ ...dry, lapseCPer1000Ft: 1.2, relativeHumidityPercent: 42, windShear: null }, 'imperial', '1,200 ft AGL', '6,100 ft MSL');
    expect(t.texts('tile-climb-sub', 'tile-hazard')).toEqual(['Inversion lid', 'Inversion']);
    const shear = { ...dry, lapseCPer1000Ft: -1.5, relativeHumidityPercent: 45, windShear: { lowerM: 1800, upperM: 2400, vectorChangeMps: 4.5, perKmMps: 7.5 } };
    wave(shear, 'metric', '610 m AGL', '2,100 m MSL');
    expect(t.text('tile-hazard')).toBe('Shear 7.5 m/s per km');
    wave(shear, 'imperial', '2,000 ft AGL', '6,900 ft MSL');
    expect(t.text('tile-hazard')).toBe('Shear 5.1 mph/kft');
    const wet = { ...shear, precipitationMmHr: 1.1, precipWindowH: 1 };
    wave(wet, 'metric');
    expect(t.text('tile-hazard')).toBe('1.1 mm/h · Shear 7.5 m/s per km');
    wave(wet, 'imperial');
    expect(t.text('tile-hazard')).toBe('0.04 in/h · Shear 5.1 mph/kft');
    wave({ ...wet, precipWindowH: 3, outlook: true }, 'metric');
    expect(t.text('tile-hazard')).toBe('1.1 mm/h (3h outlook) · Shear');
    const narrow = { ...waveReading, ...wet };
    t.paint(narrow, '', '', { maxWidth: 235 });
    expect(t.text('tile-hazard')).toBe('1.1 mm/h · Shear');
    const outlook = { ...narrow, precipWindowH: 3, outlook: true };
    t.paint(outlook, '', '', { maxWidth: 235 });
    expect(t.text('tile-hazard')).toBe('1.1 mm/h (3h) · Shear');
    t.paint({ ...outlook, capeJkg: 3500 }, '', '', { maxWidth: 235 });
    expect(t.text('tile-hazard')).toBe('1.1 mm/h (3h) · CAPE+Shr');
    expect(t.cls('tile-hazard')).toContain('is-danger');
    expect(t.el('tile-rain-icon').getAttribute('visibility')).toBe('hidden');
    t.paint({ ...outlook, capeJkg: 3500 }, '', '');
    expect(t.text('tile-hazard')).toBe('1.1 mm/h (3h) · CAPE 3,500 · Shr');
    t.paint({ ...outlook, ...slw, precipitationMmHr: 1.1 }, '', '', { maxWidth: 235 });
    expect(t.text('tile-hazard')).toBe('1.1 mm/h (3h) · Icing');
    expect(t.el('tile-rain-icon').getAttribute('visibility')).toBe('visible');
    t.paint({ ...outlook, windShear: null }, '', '', { maxWidth: 235, unit: 'imperial' });
    expect(t.text('tile-hazard')).toBe('0.04 in/h · 0.13 in/3h');
  });

  it('preserves native-column convective depth on high-ridge fallback hours and distinguishes unpublished model omega', async () => {
    const { resolveConvectiveEnvelope, estimateThermalClimbAtHeight } = await import('./windgram-climb.ts');
    // Ridge DEM 1,450 m over 1,000 m model ground with 1,521.35 m native usable ceiling (thermal top 2,000 m, w* = 0.639445 m/s)
    const wStar = 0.639445;
    const fallback = { modelTerrainM: 1000, isNativeFallback: true };
    const env = resolveConvectiveEnvelope(1450, 1521.35, 2000, 4000, wStar, fallback);
    expect(env).not.toBeNull();
    expect(env!.groundM).toBe(1000);
    expect(env!.floorM).toBe(1450);
    expect(env!.convectiveDepthM).toBeCloseTo(1000, 0);
    // Below the 1,450 m ridge is underground (0 climb); at 1,480 m MSL inside [1450, 1521.35] it follows the true 1,000 m native profile
    expect(estimateThermalClimbAtHeight(1400, 1450, 1521.35, 2000, 4000, wStar, fallback).estimatedClimbMps).toBe(0);
    const aloftClimb = estimateThermalClimbAtHeight(1480, 1450, 1521.35, 2000, 4000, wStar, fallback).estimatedClimbMps!;
    expect(aloftClimb).toBeGreaterThan(0);
    expect(aloftClimb).toBeLessThan(0.12);

    // Subcloud LCL cap parity with PointCard/Compare/Route (#486): 3.83 m AGL clips to null, 1,009 m AGL preserves +2.44 m/s.
    const { cappedPeakNetClimbMps, thermalVelocityForNetClimb } = await import('@av/contracts/units');
    const strongW = thermalVelocityForNetClimb(2.44), groundM = 500;
    expect(resolveConvectiveEnvelope(groundM, groundM + 3.83, groundM + 2400, groundM + 3.83, strongW)).toBeNull();
    expect(cappedPeakNetClimbMps(strongW, groundM + 2400, 2400, groundM + 3.83)).toBeNull();
    expect(resolveConvectiveEnvelope(groundM, groundM + 1009, groundM + 2400, groundM + 1009, strongW)?.peakClimbMps).toBeCloseTo(2.44, 6);
    expect(cappedPeakNetClimbMps(strongW, groundM + 2400, 2400, groundM + 1009)).toBeCloseTo(2.44, 6);

    // No omega in the hour vs omega missing at this height
    const { build, profile } = fixture([1, 2], 2);
    const noOmegaFrames = profile.frames.map(f => ({
      ...f,
      profile: f.profile ? { ...f.profile, levels: f.profile.levels.map(l => ({ ...l, omegaPaS: null })) } : f.profile,
    }));
    const reason = (frames: readonly { id: string }[], hour: number) =>
      readWindgram(dayView(forecastOf(build, { lat: 38.85, lon: -78.41 }, frames)), hour, 1800).verticalVelocityUnavailableReason;
    expect(reason(noOmegaFrames, 0)).toBe('Vertical motion unavailable');
    const partialOmegaFrames = noOmegaFrames.map((f, idx) => idx === 1 && f.profile
      ? { ...f, profile: { ...f.profile, levels: f.profile.levels.map((l, j) => (j === 1 ? { ...l, omegaPaS: -0.9 } : l)) } }
      : f);
    expect(reason(partialOmegaFrames, 0)).toBe('Vertical motion unavailable');
    expect(reason(partialOmegaFrames, 1)).toBe('Vertical motion unavailable at this height');
  });

  it('contours stable-air subsidence strictly above the convective BL only, preserves stitched z-order, and labels it Subsidence (never Lee sink)', () => {
    const { build, profile } = fixture([12, 13, 14, 36, 37, 38], 6);
    const point = { lat: 46.5, lon: 10.5 };
    // thermalTopM (2,300 m) > usable-lift-msl (1,800 m): convective BL top is 2,300 m.
    // Strong subsidence inside BL (1,800 m) must be gated out with zero interpolation bleed below 2,300 m.
    const stableSubsidence = profile.frames.map((f, idx) => ({
      ...f,
      layers: {
        ...f.layers,
        'usable-lift-msl': { value: 1800, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'fine' },
        'usable-lift-agl': { value: 800, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'fine' },
        'thermal-top-msl': { value: 2300, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'fine' },
        'thermal-velocity': { value: 2.0, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'fine' },
        'precip-rate': { value: 0, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'fine' },
      },
      profile: {
        ...f.profile!,
        modelTerrainM: 1000,
        levels: [
          level(880, 1200, 18, 6, 3, 0, 5.0),
          level(820, 1800, 12.2, 1, 3, 0, 6.0), // inside convective BL -> gated out
          level(760, 2450, 11.0, -2, 3, 0, 4.5), // stable above thermalTopM (2,300 m) -> light
          level(710, 2900, 11.5, -5, 10, 0, idx >= 3 ? -8.5 : 7.2), // inversion + medium subsidence (day 1) or wave ascent (day 2)
          level(640, 3600, 8.0, -9, 10, 0, idx >= 3 ? -8.5 : 3.8),
        ],
      },
    }));
    const day1 = forecastOf(build, point, stableSubsidence.slice(0, 3));
    const scene = dayView(day1, { heightRange: 'full' });
    const svg = renderWindgramSvg(scene);
    expect(svg).toContain('class="wg-subsidence-light"');
    expect(svg).toContain('class="wg-subsidence-medium"');
    expect(svg).toContain('<title>Subsidence</title>');
    expect(svg).not.toMatch(/lee sink/i);

    // Every subsidence path vertex must stay strictly above convectiveBlTopM (2,300 m -> smaller SVG y).
    const blTopY = heightToY(scene, 2300);
    for (const field of scene.fields.filter(f => f.className.startsWith('wg-subsidence-'))) {
      const ys = [...field.path.matchAll(/[ML]([\d.]+)\s+([\d.]+)/g)].map(m => Number(m[2]));
      expect(ys.length).toBeGreaterThan(0);
      expect(Math.max(...ys)).toBeLessThanOrEqual(blTopY + 0.5);
    }

    // Stitched multi-day z-order: inversions -> subsidence -> wave lift -> thermal climb domes.
    const stitchedSite = forecastOf(build, point, stableSubsidence);
    const stitched = stitchedView(stitchedSite, { heightRange: 'full', dateKeys: [...new Set(stitchedSite.hours.map(h => h.validAt.slice(0, 10)))] });
    const firstIndex = (prefix: string) => stitched.fields.findIndex(f => f.className.startsWith(prefix));
    expect(firstIndex('wg-inversion-')).toBeGreaterThanOrEqual(0);
    expect(firstIndex('wg-subsidence-')).toBeGreaterThan(firstIndex('wg-inversion-'));
    expect(firstIndex('wg-wave-')).toBeGreaterThan(firstIndex('wg-subsidence-'));
    expect(firstIndex('wg-climb-')).toBeGreaterThan(firstIndex('wg-wave-'));

    // Inside convective BL (no omega above BL) produces zero subsidence contours.
    const blOnly = stableSubsidence.slice(0, 3).map(f => ({
      ...f,
      profile: {
        ...f.profile,
        levels: f.profile.levels.map(l => (l.heightM !== null && l.heightM > 2300 ? { ...l, omegaPaS: 0 } : l)),
      },
    }));
    const blOnlySvg = renderWindgramSvg(dayView(forecastOf(build, point, blOnly), { heightRange: 'full' }));
    expect(blOnlySvg).not.toContain('wg-subsidence-');

    // Near-adiabatic (unstable) air above BL gates out subsidence contours.
    const unstableAloft = stableSubsidence.slice(0, 3).map(f => ({
      ...f,
      profile: {
        ...f.profile,
        levels: [
          level(880, 1200, 22, 6, 3, 0, 0),
          level(820, 1800, 16.5, 1, 3, 0, 0),
          level(760, 2450, 10.2, -2, 3, 0, 6.0),
          level(710, 2900, 5.9, -5, 4, 0, 7.2),
          level(640, 3600, -0.9, -9, 4, 0, 6.0),
        ],
      },
    }));
    const unstableSvg = renderWindgramSvg(dayView(forecastOf(build, point, unstableAloft), { heightRange: 'full' }));
    expect(unstableSvg).not.toContain('wg-subsidence-');

    // Key labels Subsidence with theme variable and never Lee sink.
    const key = renderWindgramKey('metric');
    expect(key).toContain('>Subsidence</span>');
    expect(key).toContain('class="wg-subsidence-light"/><rect x="11" width="11" height="12" class="wg-subsidence-medium"/>');
    expect(key).not.toMatch(/lee sink/i);
  });
});
