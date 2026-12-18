import { describe, expect, it } from 'vitest';
import { pointCardValues, type PointFrame } from '@av/client';
import { SUPPORT_CLOUD_CAPPED, SUPPORT_CUMULUS, SUPPORT_OVERDEVELOPED } from '@av/contracts/layers';
import { cappedPeakNetClimbMps, pilotCeiling } from '@av/contracts/units';
import { loadRealDay, REAL_DAYS } from './fixtures/real.ts';
import { SCENARIOS } from './fixtures/scenarios.ts';
import { scenarioForecast } from './fixtures/sounding.ts';
import type { PublishedForecastHour, SiteForecast } from './internal-meteo.ts';
import { renderSounding } from './sounding.ts';
import { bandField, bandsBetween } from './windgram-geometry.ts';
import { renderWindgramSvg } from './windgram-chart.ts';
import { classifyConvectiveCloudRegime, convectiveCloudBaseM, hourPilotCeiling } from './windgram-clouds.ts';
import { readWindgram } from './windgram-inspector.ts';
import { formatSnappedMapLiftAgl, isAtCuBase, resolveSnappedTolClimb } from './windgram-readout.ts';
import { svgNumber as fmt } from './windgram-format.ts';
import { heightToY } from './windgram-vertical.ts';
import { buildWindgramView } from './windgram-view.ts';

const baseSite = scenarioForecast(SCENARIOS[0]!);
const baseHour = baseSite.hours[14]!;

function withHourOverrides(overrides: Partial<PublishedForecastHour>): PublishedForecastHour {
  return {
    ...baseHour,
    ...overrides,
    surface: { ...baseHour.surface, ...overrides.surface },
    mapLift: overrides.mapLift ?? baseHour.mapLift,
  };
}

function forecastWithAfternoon(hour: PublishedForecastHour): SiteForecast {
  const hours = baseSite.hours.map((h, i) => (i === 14 ? hour : { ...h, thermalVelocityMps: 0, cloudCapped: false, overdeveloped: false }));
  return { ...baseSite, hours };
}

function drawSounding(hours: readonly PublishedForecastHour[], index: number): string {
  return renderSounding({
    hours,
    index,
    width: 360,
    height: 300,
    system: 'metric',
    southern: false,
    theme: 'paper',
    daylight: null,
    label: 'Sat 14:00',
  }).svg;
}

describe('Stacked cloud profiles', () => {
  const day = (id: string, heightRange: 'full' | 'soaring' = 'soaring') => {
    const s = SCENARIOS.find(s => s.id === id)!;
    return buildWindgramView(scenarioForecast(s), { widthPx: 800, unitSystem: 'metric', timeZone: baseSite.site.timeZone, heightRange });
  };

  it('draws the unthinned base and top at each hour below lift and wind marks', () => {
    const view = day('cumulus-streets');
    const svg = renderWindgramSvg(view, { idPrefix: 'streets' });
    const bodies = [...svg.matchAll(/class="wg-stack"[^>]*><title>[^<]+<\/title><path d="([^"]+)"/g)];
    // The 12 h and 19 h caps sit below their taller neighbours' bases.
    expect(bodies).toHaveLength(3);
    const point = (x: number, m: number) => `${fmt(x)} ${fmt(heightToY(view, m))}`;
    for (const { x, cumulus } of view.clouds) {
      expect(bodies.some(([, d]) => d.includes(point(x, cumulus.baseM)) && d.includes(point(x, cumulus.topM)))).toBe(true);
    }
    expect(svg).toContain('url(#streets-cu)');
    expect(svg).not.toContain('wg-cloud-symbol');
    expect(svg.indexOf('wg-stack')).toBeLessThan(svg.indexOf('wg-tol-core'));
    expect(svg.indexOf('wg-stack')).toBeLessThan(svg.indexOf('data-wind-source'));
    expect(renderWindgramSvg(day('spring-thermic'))).toMatch(/wg-cloud-symbol[^>]*><title>Cu ·/);
    expect(renderWindgramSvg(day('blue-day'))).not.toContain('data-cumulus');
  });

  it('breaks at missing samples, clear hours and disjoint heights, and blends a change of regime', () => {
    const scene = day('cumulus-streets');
    const middle = scene.clouds.filter(c => c.cumulus.depthM > 600);
    const count = (view: typeof scene) => renderWindgramSvg(view).match(/data-cloud-body/g)?.length;
    expect(count({ ...scene, clouds: middle })).toBe(1);
    const split = middle[2]!;
    expect(count({ ...scene, clouds: middle.filter(c => c !== split) })).toBe(2);
    expect(count({ ...scene, clouds: middle, sourceHours: scene.sourceHours.map((h, i) =>
      i === split.hourIndex ? { ...h, levels: [] } : h) })).toBe(2);
    const mixed = { ...scene, clouds: middle.map(c => c === split ? { ...c, cumulus: { ...c.cumulus, kind: 'overdeveloped' as const } } : c) };
    expect(count(mixed)).toBe(1);
    // One outline; the shades switch at half way over a short ramp.
    const svg = renderWindgramSvg(mixed, { idPrefix: 'mix' });
    expect(svg.match(/data-cumulus="outline"/g)).toHaveLength(1);
    expect(svg).toMatch(/class="wg-stack" data-cumulus="cu" mask="url\(#mix-mix\d+-\d\)"/);
    expect(svg).toMatch(/class="wg-stack" data-cumulus="od" mask="url\(#mix-mix\d+-\d\)"/);
    // A slight overlap joins one kind; a change of kind needs half the shallower depth.
    const next = middle[middle.indexOf(split) + 1]!;
    const lifted = (kind: 'cumulus' | 'overdeveloped') => ({ ...scene, clouds: middle.slice(0, middle.indexOf(next) + 1).map(c => c !== next ? c : { ...c,
      cumulus: { ...c.cumulus, kind, baseM: split.cumulus.topM - 50, topM: split.cumulus.topM + 400, depthM: 450 } }) });
    expect(count(lifted('cumulus'))).toBe(1);
    expect(count(lifted('overdeveloped'))).toBe(2);
    // No tower (OD, or Cu 1500 m deep) may be over three times as deep as its neighbour: a sudden tower stands alone.
    // Shallow Cu tripling is ordinary growth and stays joined.
    const inside = (kind: 'cumulus' | 'overdeveloped', deepM: number, ratio: number) => ({ ...scene, clouds: middle.slice(0, middle.indexOf(next) + 1).map(c =>
      c === split ? { ...c, cumulus: { ...c.cumulus, topM: c.cumulus.baseM + deepM / ratio, depthM: deepM / ratio } }
        : c === next ? { ...c, cumulus: { ...c.cumulus, kind, baseM: split.cumulus.baseM, topM: split.cumulus.baseM + deepM, depthM: deepM } } : c) });
    expect(count(inside('cumulus', 1800, 2.5))).toBe(1);
    expect(count(inside('cumulus', 1800, 3.2))).toBe(2);
    expect(count(inside('cumulus', 900, 3.2))).toBe(1);
    expect(count(inside('overdeveloped', 900, 3.2))).toBe(2);
  });

  it('keeps a transition to three-hour steps and breaks at an isolated missing hour', () => {
    const h = day('cumulus-streets').sourceHours.find(h => (h.thermalTopM ?? 0) > 3200)!;
    const count = (times: number[]) => {
      const hours = times.map(t => ({ ...h, validAt: new Date(Date.parse(h.validAt) + 3_600_000 * t).toISOString() }));
      const view = buildWindgramView({ ...baseSite, hours }, { hours, widthPx: 800, unitSystem: 'metric', timeZone: 'UTC' });
      return renderWindgramSvg(view).match(/data-cloud-body/g)?.length;
    };
    expect(count([0, 1, 3])).toBe(2);
    expect(count([0, 1, 2, 3, 4, 5, 8, 11])).toBe(1);
    expect(count([0, 5])).toBe(2);
  });

  it('reveals the whole layer above a launch inside cloud, even with a short profile', () => {
    const storm = day('overdevelopment');
    const h = storm.sourceHours[storm.hours.findIndex(h => h.label === '15')]!;
    const hour = { ...h, thermalTopM: 8000, cuPotentialM: 5500, fineTerrainM: 2400, nativeUsableLiftTopM: 2600,
      mapLift: { ...h.mapLift, mslM: null }, levels: h.levels.filter(l => (l.heightM ?? Infinity) < 3000) };
    const site = { ...baseSite, hours: [hour] };
    const plot = (heightRange: 'soaring' | 'full') =>
      buildWindgramView(site, { heightRange, widthPx: 800, unitSystem: 'metric', timeZone: 'UTC' });
    const view = plot('soaring'), full = plot('full');
    expect(view.clouds[0]!.y).toBeGreaterThan(view.bottom);
    expect(renderWindgramSvg(view)).toContain('data-cloud-overflow');
    expect(full.topM).toBeGreaterThan(view.clouds[0]!.cumulus.topM);
    expect(renderWindgramSvg(full)).not.toContain('data-cloud-overflow');
  });

  it('marks each off-chart run of one kind, so a Cu and an OD top each keep their chevron', () => {
    const view = day('overdevelopment');
    const od = view.clouds.filter(c => c.cumulus.topM > view.topM).slice(0, 2);
    expect(od[1]!.hourIndex).toBe(od[0]!.hourIndex + 1);
    const marks = (kinds: ('cumulus' | 'overdeveloped')[]) => renderWindgramSvg({ ...view,
      clouds: od.map((c, i) => ({ ...c, cumulus: { ...c.cumulus, kind: kinds[i]! } })) }).match(/data-cloud-overflow/g)?.length;
    expect(marks(['overdeveloped', 'overdeveloped'])).toBe(1);
    expect(marks(['cumulus', 'overdeveloped'])).toBe(2);
    // Split into two bodies under 12 px apart, the chevrons would blur: one stays, over the OD.
    const near = renderWindgramSvg({ ...view, clouds: od.map((c, i) => ({ ...c, x: 100 + 10 * i, left: 95 + 10 * i, right: 105 + 10 * i,
      gapBefore: i === 1, cumulus: { ...c.cumulus, kind: i ? 'overdeveloped' as const : 'cumulus' as const } })) });
    expect(near.match(/data-cloud-body/g)).toHaveLength(2);
    expect(near.match(/data-cloud-overflow="" d="M[\d.]+ /g)).toEqual(['data-cloud-overflow="" d="M105 ']);
  });

  it('limits the cold rim to cold samples without doubling the clipped-top mark', () => {
    const view = day('overdevelopment');
    const od = view.clouds.filter(c => c.cumulus.topM > view.topM).slice(0, 2);
    const clouds = od.map((c, i) => ({ ...c, cumulus: { ...c.cumulus, glaciated: i === 1 } }));
    const svg = renderWindgramSvg({ ...view, clouds });
    expect(svg).toContain('class="wg-stack" data-cumulus="od"');
    expect(svg).toContain('class="wg-stack wg-cloud-od-glaciated"');
    // The cold rim strokes over the shared outline, not under it.
    expect(svg.indexOf('wg-cloud-od-glaciated')).toBeGreaterThan(svg.indexOf('data-cumulus="outline"'));
    expect(svg.match(/data-cloud-overflow/g)).toHaveLength(1);
  });

  it('keeps an isolated clipped sample inside a narrow day panel', () => {
    const view = day('overdevelopment');
    const c = view.clouds.find(c => c.cumulus.topM > view.topM)!;
    const cloud = { ...c, x: 109, left: 107, right: 111, panelLeft: 52, panelRight: 112 };
    const svg = renderWindgramSvg({ ...view, clouds: [cloud] });
    expect(svg).toContain('data-cloud-overflow="" d="M101 ');
  });

  it('marks each off-scale stretch once and retains the full depth in the SVG', () => {
    const view = day('overdevelopment');
    const svg = renderWindgramSvg(view);
    expect(svg.match(/data-cloud-overflow/g)).toHaveLength(1);
    expect(svg.indexOf('data-cloud-overflow')).toBeGreaterThan(svg.lastIndexOf('data-wind-source'));
    expect(svg).toContain('8,066 m');
    expect(renderWindgramSvg(day('overdevelopment', 'full'))).not.toContain('data-cloud-overflow');
  });
});

describe('convective cloud regime and base alignment', () => {
  it('keeps a dry high-desert column blue when only mixedLayerLclM is below thermalTopM', () => {
    const desertHour = withHourOverrides({
      thermalVelocityMps: 3.4,
      thermalTopM: 6700,
      nativeUsableLiftTopM: 6500,
      mapLift: { ...baseHour.mapLift, mslM: 6500, aglM: 5200 },
      surfaceLclM: 7281,
      effectiveCloudLimitM: 7281,
      mixedLayerLclM: 5412,
      cuPotentialM: -581,
      cloudCapped: false,
      overdeveloped: false,
      surface: { ...baseHour.surface, cloudCoverTotalPercent: 0, cloudCoverLowPercent: 0 },
    });

    expect(classifyConvectiveCloudRegime(desertHour)).toBe('none');
    expect(convectiveCloudBaseM(desertHour)).toBeNull();

    const site = forecastWithAfternoon(desertHour);
    const timeZone = site.site.timeZone;
    const dateKey = desertHour.validAt.slice(0, 10);
    const view = buildWindgramView(site, {
      unitSystem: 'metric',
      timeZone,
      heightRange: 'soaring',
      hours: { timeZone, dateKey },
    });
    expect(view.clouds.some(c => c.cumulus)).toBe(false);

    const windgramSvg = renderWindgramSvg(view);
    expect(windgramSvg).not.toContain('data-cumulus="cu"');
    expect(windgramSvg).not.toContain('data-cumulus="od"');

    const soundingSvg = drawSounding(site.hours, 14);
    expect(soundingSvg).not.toContain('wg-cloud-symbol');
    expect(soundingSvg).not.toContain('Cloud base');
  });

  it('prevents spurious clear-sky Cu above dry thermal tops in the saved Alice Springs snapshot', async () => {
    const aliceDay = REAL_DAYS.find(d => d.id === 'alice-springs')!;
    const forecast = await loadRealDay(aliceDay);
    const timeZone = forecast.site.timeZone;
    const view = buildWindgramView(forecast, {
      unitSystem: 'metric',
      timeZone,
      heightRange: 'soaring',
      hours: { timeZone, dateKey: aliceDay.date },
    });

    // 04:00Z has thermalTopM = 4456, surfaceLclM = 4515, mixedLayerLclM = 4360, cloudCapped = false, overdeveloped = false.
    const dryIdx = view.sourceHours.findIndex(h => h.validAt === '2026-12-10T04:00:00.000Z');
    expect(dryIdx).toBeGreaterThan(-1);
    const dryHour = view.sourceHours[dryIdx]!;
    expect(dryHour.thermalTopM).toBe(4456);
    expect(dryHour.surfaceLclM).toBe(4515);
    expect(dryHour.mixedLayerLclM).toBe(4360);
    expect(classifyConvectiveCloudRegime(dryHour)).toBe('none');
    expect(convectiveCloudBaseM(dryHour)).toBeNull();
    expect(drawSounding(view.sourceHours, dryIdx)).not.toContain('wg-cloud-symbol');

    // No hour in the Alice Springs day draws a fair-weather Cu cloud base above its dry thermal top.
    for (const h of view.sourceHours) {
      const regime = classifyConvectiveCloudRegime(h);
      const baseM = convectiveCloudBaseM(h, regime);
      if (regime === 'cu' && baseM !== null && h.thermalTopM !== null) {
        expect(baseM).toBeLessThanOrEqual(h.thermalTopM + 25);
      }
    }

    // Genuine cloud-capped hours (05:00Z–07:00Z) retain their Cu base at surfaceLclM.
    const cappedHour = view.sourceHours.find(h => h.validAt === '2026-12-10T05:00:00.000Z')!;
    expect(classifyConvectiveCloudRegime(cappedHour)).toBe('cu');
    expect(convectiveCloudBaseM(cappedHour)).toBe(cappedHour.surfaceLclM);
  });

  it('preserves fair-weather Cu at surfaceLclM and OD spreadout at mixedLayerLclM', () => {
    const cuHour = withHourOverrides({
      thermalVelocityMps: 2.2,
      thermalTopM: 2600,
      nativeUsableLiftTopM: 1824,
      mapLift: { ...baseHour.mapLift, mslM: 1824, aglM: 1324 },
      surfaceLclM: 1824,
      effectiveCloudLimitM: 1824,
      mixedLayerLclM: 1740,
      cuPotentialM: 776,
      cloudCapped: true,
      overdeveloped: false,
    });

    expect(classifyConvectiveCloudRegime(cuHour)).toBe('cu');
    expect(convectiveCloudBaseM(cuHour)).toBe(1824);

    const cuSite = forecastWithAfternoon(cuHour);
    const cuView = buildWindgramView(cuSite, {
      unitSystem: 'metric',
      timeZone: cuSite.site.timeZone,
      heightRange: 'soaring',
      hours: { timeZone: cuSite.site.timeZone, dateKey: cuHour.validAt.slice(0, 10) },
    });
    expect(renderWindgramSvg(cuView)).toContain('data-cumulus="cu"');
    const cuSoundingSvg = drawSounding(cuSite.hours, 14);
    expect(cuSoundingSvg).toContain('wg-cloud-cu');
    expect(cuSoundingSvg).toContain('Cloud base');

    const odHour = withHourOverrides({
      thermalVelocityMps: 2.5,
      thermalTopM: 3400,
      nativeUsableLiftTopM: 2450,
      mapLift: { ...baseHour.mapLift, mslM: 2450, aglM: 1950 },
      surfaceLclM: 2900,
      effectiveCloudLimitM: 2900,
      mixedLayerLclM: 2450,
      cloudCapped: true,
      overdeveloped: true,
    });

    expect(classifyConvectiveCloudRegime(odHour)).toBe('od');
    expect(convectiveCloudBaseM(odHour)).toBe(2450);

    // OD still classifies and places at mixedLayerLclM even when surfaceLclM / effectiveCloudLimitM are absent.
    const odMixedOnly = withHourOverrides({
      thermalVelocityMps: 2.5,
      thermalTopM: 3400,
      surfaceLclM: null,
      effectiveCloudLimitM: null,
      mixedLayerLclM: 2450,
      overdeveloped: true,
    });
    expect(classifyConvectiveCloudRegime(odMixedOnly)).toBe('od');
    expect(convectiveCloudBaseM(odMixedOnly)).toBe(2450);

    const odSite = forecastWithAfternoon(odHour);
    const odView = buildWindgramView(odSite, {
      unitSystem: 'metric',
      timeZone: odSite.site.timeZone,
      heightRange: 'soaring',
      hours: { timeZone: odSite.site.timeZone, dateKey: odHour.validAt.slice(0, 10) },
    });
    expect(renderWindgramSvg(odView)).toContain('data-cumulus="od"');
    expect(drawSounding(odSite.hours, 14)).toContain('wg-cloud-od');
  });
});

function pointFrameForHour(hour: PublishedForecastHour): PointFrame {
  const wStar = hour.thermalVelocityMps;
  const cumulus =
    wStar !== null && Number.isFinite(wStar) && wStar > 0 &&
    (hour.cuPotentialM != null && Number.isFinite(hour.cuPotentialM)
      ? hour.cuPotentialM >= 0
      : hour.thermalTopM !== null && hour.surfaceLclM !== null && hour.thermalTopM >= hour.surfaceLclM);
  const support =
    (cumulus ? SUPPORT_CUMULUS : 0) |
    (hour.overdeveloped ? SUPPORT_OVERDEVELOPED : 0) |
    (hour.cloudCapped ? SUPPORT_CLOUD_CAPPED : 0);
  const cell = (value: number | null, s = 0) =>
    value === null
      ? { status: 'no-usable-lift' as const, value: null, support: 0, interpolated: false, surfaceId: 'gfs-fine' }
      : { status: 'valid' as const, value, support: s, interpolated: false, surfaceId: 'gfs-fine' };
  return {
    id: hour.validAt,
    validTime: hour.validAt,
    intervalStart: hour.validAt,
    intervalEnd: hour.validAt,
    layers: {
      'usable-lift-msl': cell(hour.mapLift.mslM),
      'usable-lift-agl': cell(hour.mapLift.aglM),
      'surface-lcl-msl': cell(hour.surfaceLclM),
      'thermal-velocity': cell(hour.thermalVelocityMps, support),
    },
    profile: { status: 'valid', modelTerrainM: hour.modelTerrainM ?? 0, surfacePressureHpa: hour.surfacePressureHpa ?? 1013, levels: [...hour.levels] },
  };
}

describe('cloud-capped pilot ceiling and Cu base alignment (#553)', () => {
  it('caps snapped top of lift and Cu base caption to surfaceLclM on Wanaka 2026-12-10T01:00Z, matching PointCard', async () => {
    const wanakaDay = REAL_DAYS.find(d => d.id === 'wanaka')!;
    const forecast = await loadRealDay(wanakaDay);
    const timeZone = forecast.site.timeZone;
    const view = buildWindgramView(forecast, {
      unitSystem: 'metric',
      timeZone,
      heightRange: 'soaring',
      hours: { timeZone, dateKey: wanakaDay.date },
    });

    const idx = view.sourceHours.findIndex(h => h.validAt === '2026-12-10T01:00:00.000Z');
    expect(idx).toBeGreaterThan(-1);
    const source = view.sourceHours[idx]!;
    expect(source.mapLift.mslM).toBe(2437);
    expect(source.surfaceLclM).toBe(1727);
    expect(source.cloudCapped).toBe(true);

    // PointCard and Windgram share pilotCeiling -> 1,727 m MSL (not dry 2,437 m MSL).
    const card = pointCardValues(pointFrameForHour(source));
    expect(card.cloudBase).toBe(true);
    expect(card.liftMslM).toBe(1727);
    expect(card.dryTopMslM).toBe(2437);
    expect(view.hours[idx]!.usableLiftTopM).toBe(card.liftMslM);

    // Dry lift top remains plotted as a separately labelled trace in the SVG.
    const drySeries = view.series.find(s => s.key === 'dryLiftTopM');
    expect(drySeries?.label).toBe('Dry lift top');
    expect(drySeries?.path).toBeTruthy();
    const svg = renderWindgramSvg(view);
    expect(svg).toContain('data-height-series="dryLiftTopM"');
    expect(svg).toContain('<title>Dry lift top</title>');

    // Snapped reading at the pilot ceiling (1,727 m) captions ▲ Cu base and agrees with PointCard's AGL and peak net climb.
    const snapped = readWindgram(view, idx, view.hours[idx]!.usableLiftTopM!);
    expect(snapped.heightM).toBe(1727);
    expect(isAtCuBase(snapped)).toBe(true);
    expect(formatSnappedMapLiftAgl(source.mapLift, snapped, 'metric')).toBe(`${Math.round(card.liftAglM!).toLocaleString('en-US')} m AGL`);
    expect(snapped.peakClimbMps).toBeCloseTo(card.climbMps!, 2);
    const snappedClimb = resolveSnappedTolClimb(snapped);
    expect(snappedClimb?.tileCaption).toBe('▲ Cu base');
    expect(snappedClimb?.climbMps).toBeGreaterThan(0);

    // Inspecting at the dry lift top (2,437 m, 710 m above LCL) never claims ▲ Cu base.
    const atDryTop = readWindgram(view, idx, source.mapLift.mslM!);
    expect(isAtCuBase(atDryTop)).toBe(false);
    expect(resolveSnappedTolClimb(atDryTop)?.tileCaption).not.toBe('▲ Cu base');
  });

  it('agrees with PointCard on snapped ceiling, Cu base altitude, and net climb across all cloud-capped fixture hours', async () => {
    let checkedCloudCapped = 0;
    let checkedBelowLcl = 0;

    for (const day of REAL_DAYS) {
      const forecast = await loadRealDay(day);
      const timeZone = forecast.site.timeZone;
      const view = buildWindgramView(forecast, {
        unitSystem: 'metric',
        timeZone,
        heightRange: 'soaring',
        hours: { timeZone, dateKey: day.date },
      });

      for (let i = 0; i < view.sourceHours.length; i++) {
        const hour = view.sourceHours[i]!;
        if (hour.mapLift.mslM === null) continue;
        const card = pointCardValues(pointFrameForHour(hour));
        const ceiling = hourPilotCeiling(hour);

        // Snapped usableLiftTopM agrees with PointCard's pilotCeiling on every lift hour.
        expect(view.hours[i]!.usableLiftTopM).toBe(card.liftMslM);
        expect(ceiling?.m ?? null).toBe(card.liftMslM);

        if (card.cloudBase) {
          checkedCloudCapped++;
          expect(view.hours[i]!.usableLiftTopM).toBe(hour.surfaceLclM);
          const snapped = readWindgram(view, i, view.hours[i]!.usableLiftTopM!);
          expect(snapped.heightM).toBe(hour.surfaceLclM);
          expect(isAtCuBase(snapped)).toBe(true);
          const choice = resolveSnappedTolClimb(snapped);
          expect(choice?.tileCaption).toBe('▲ Cu base');
          expect(snapped.peakClimbMps).toBeCloseTo(card.climbMps!, 2);
        } else if (hour.cloudCapped === true && hour.surfaceLclM !== null && hour.mapLift.mslM < hour.surfaceLclM - 2) {
          // Column-wide cloudCapped diagnostic where fine map lift ends below surfaceLclM: never caption ▲ Cu base.
          checkedBelowLcl++;
          const snapped = readWindgram(view, i, view.hours[i]!.usableLiftTopM!);
          expect(snapped.heightM).toBe(hour.mapLift.mslM);
          expect(isAtCuBase(snapped)).toBe(false);
          expect(resolveSnappedTolClimb(snapped)?.tileCaption).not.toBe('▲ Cu base');
        }
      }
    }

    expect(checkedCloudCapped).toBeGreaterThanOrEqual(20);
    expect(checkedBelowLcl).toBeGreaterThanOrEqual(2);
  });

  it('matches cappedPeakNetClimbMps on a shallow cloud-capped column where LCL sits below 0.422 z_i', () => {
    const shallowHour = withHourOverrides({
      fineTerrainM: 500,
      modelTerrainM: 500,
      thermalVelocityMps: 2.5,
      thermalTopM: 2800,
      mapLift: { ...baseHour.mapLift, mslM: 2500, aglM: 2000, terrainM: 500 },
      surfaceLclM: 1000,
      effectiveCloudLimitM: 1000,
      cloudCapped: true,
      overdeveloped: false,
    });
    const site = forecastWithAfternoon(shallowHour);
    const view = buildWindgramView(site, {
      unitSystem: 'metric',
      timeZone: site.site.timeZone,
      heightRange: 'soaring',
      hours: { timeZone: site.site.timeZone, dateKey: shallowHour.validAt.slice(0, 10) },
    });
    const idx = view.sourceHours.findIndex(h => h.validAt === shallowHour.validAt);
    expect(view.hours[idx]!.usableLiftTopM).toBe(1000);
    const expectedCeiling = pilotCeiling(2500, 1000);
    expect(expectedCeiling).toEqual({ m: 1000, cloudBase: true });
    const expectedPeak = cappedPeakNetClimbMps(2.5, 2500, 2000, 1000);
    const snapped = readWindgram(view, idx, view.hours[idx]!.usableLiftTopM!);
    expect(snapped.peakClimbMps).toBeCloseTo(expectedPeak!, 4);
    expect(resolveSnappedTolClimb(snapped)?.tileCaption).toBe('▲ Cu base');
  });

  it('keeps snapped cloudBaseM aligned with surfaceLclM on OD hours where mixedLayerLclM < surfaceLclM', () => {
    const odHour = withHourOverrides({
      fineTerrainM: 1000,
      modelTerrainM: 1000,
      thermalVelocityMps: 2.4,
      thermalTopM: 3800,
      mapLift: { ...baseHour.mapLift, mslM: 3000, aglM: 2000, terrainM: 1000 },
      surfaceLclM: 2600,
      effectiveCloudLimitM: 2600,
      mixedLayerLclM: 2300,
      cuPotentialM: 1200,
      cloudCapped: true,
      overdeveloped: true,
    });
    const site = forecastWithAfternoon(odHour);
    const view = buildWindgramView(site, {
      unitSystem: 'metric',
      timeZone: site.site.timeZone,
      heightRange: 'soaring',
      hours: { timeZone: site.site.timeZone, dateKey: odHour.validAt.slice(0, 10) },
    });
    const idx = view.sourceHours.findIndex(h => h.validAt === odHour.validAt);
    const card = pointCardValues(pointFrameForHour(odHour));
    expect(card.cloudBase).toBe(true);
    expect(card.liftMslM).toBe(2600);
    expect(view.hours[idx]!.usableLiftTopM).toBe(2600);

    const snapped = readWindgram(view, idx, view.hours[idx]!.usableLiftTopM!);
    expect(snapped.heightM).toBe(2600);
    expect(snapped.cloudBaseM).toBe(2600);
    expect(isAtCuBase(snapped)).toBe(true);
    expect(resolveSnappedTolClimb(snapped)?.tileCaption).toBe('▲ Cu base');
  });

  it('does not cap a blue native column when fine-DEM terrain elevates mapLift.mslM above surfaceLclM', () => {
    const blueElevated = withHourOverrides({
      fineTerrainM: 1200,
      modelTerrainM: 800,
      thermalVelocityMps: 2.0,
      thermalTopM: 2100,
      mapLift: { ...baseHour.mapLift, mslM: 2450, aglM: 1250, terrainM: 1200 },
      surfaceLclM: 2300,
      effectiveCloudLimitM: 2300,
      mixedLayerLclM: 2400,
      cuPotentialM: -200,
      cloudCapped: false,
      overdeveloped: false,
    });
    const site = forecastWithAfternoon(blueElevated);
    const view = buildWindgramView(site, {
      unitSystem: 'metric',
      timeZone: site.site.timeZone,
      heightRange: 'soaring',
      hours: { timeZone: site.site.timeZone, dateKey: blueElevated.validAt.slice(0, 10) },
    });
    const idx = view.sourceHours.findIndex(h => h.validAt === blueElevated.validAt);
    const card = pointCardValues(pointFrameForHour(blueElevated));
    expect(card.cloudBase).toBe(false);
    expect(card.liftMslM).toBe(2450);

    expect(view.hours[idx]!.usableLiftTopM).toBe(2450);
    expect(view.series.find(s => s.key === 'dryLiftTopM')?.path).toBe('');
    const snapped = readWindgram(view, idx, view.hours[idx]!.usableLiftTopM!);
    expect(isAtCuBase(snapped)).toBe(false);
    expect(resolveSnappedTolClimb(snapped)?.tileCaption).not.toBe('▲ Cu base');
  });
});

describe('Cloud bands between hours', () => {
  const sct = (lo: number, hi: number, value = 1) => ({ lo, hi, value });

  it('slides a paired band base to base and top to top, and ends a band with no partner at full depth half way', () => {
    expect(bandsBetween([sct(10, 50)], [sct(30, 90, 3)], 0.5)).toEqual([sct(20, 70, 2)]);
    // A band clear of every band next hour keeps its depth (no lens a pilot could read as a lenticular) up to half way.
    expect(bandsBetween([sct(10, 50)], [sct(100, 120)], 0.49)).toEqual([sct(10, 50)]);
    expect(bandsBetween([sct(10, 50)], [sct(100, 120)], 0.5)).toEqual([]);
    expect(bandsBetween([sct(10, 50)], [sct(100, 120)], 0.51)).toEqual([sct(100, 120)]);
    expect(bandsBetween([sct(10, 50)], [], 0.75)).toEqual([]);
  });

  it('pairs one to one by most overlap without crossing, and holds a band beside a missing hour to half way', () => {
    // The upper band of the earlier hour overlaps the later band most; the lower one has no partner left.
    const mid = bandsBetween([sct(0, 20), sct(40, 80)], [sct(10, 70)], 0.5)!;
    expect(mid).toContainEqual(sct(25, 75));
    expect(mid).toHaveLength(1);
    expect(bandsBetween([sct(0, 20)], null, 0.5)).toEqual([sct(0, 20)]);
    expect(bandsBetween([sct(0, 20)], null, 0.51)).toBeNull();
  });

  it('signs the field at the band edges, and a value short of the threshold reads outside', () => {
    expect(bandField([sct(10, 50, 2)], 30, 1.5)).toBe(12);
    expect(bandField([sct(10, 50, 2)], 5, 1.5)).toBe(-5);
    expect(bandField([sct(10, 50, 1)], 30, 1.5)).toBeLessThan(0);
    expect(bandField([], 30, 0.5)).toBeLessThan(0);
    expect(bandField(null, 30, 0.5)).toBeNull();
  });
});
