// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { fixtureProfileBuild } from '../../../tests/client-point-fixture.ts';
import { mountWindgram } from './windgram-dom.ts';
import { disposePointWindgram, renderPointWindgram } from './point-windgram.ts';
import { createPointForecast } from './from-av-profile.ts';
import { readWindgram } from './windgram-inspector.ts';
import { localDateKey, type SiteForecast } from './internal-meteo.ts';
import { findBestSoaringDayKey, resolveStitchedDayWindow } from './point-view-mode.ts';
import { renderWindgramSvg } from './windgram-chart.ts';
import { fixture, point } from './windgram-test-fixture.ts';
import { add, dateView, dayView, forecastOf, level, merged, set, siteTerrain, stitchedView, tile } from '../../../tests/windgram-harness.ts';
import { heightToY } from './windgram-vertical.ts';

describe('Stitched windgram', () => {
  it('ends cloud bodies within the visible edges of each folded day', () => {
    const { forecast, sample, profile } = fixture([14, 15, 16, 38, 39, 40, 62, 63, 64]);
    const frames = merged({ sample, profile });
    for (const f of frames) {
      add(f, { 'surface-lcl-msl': 2000, 'thermal-top-msl': 2900, 'thermal-velocity': 2 });
    }
    const site = forecast(frames);
    const dateKeys = [...new Set(site.hours.map(h => localDateKey(h.validAt, site.site.timeZone)))];
    const view = stitchedView(site, { dateKeys, widthPx: 320 });
    const host = document.createElement('div');
    host.innerHTML = renderWindgramSvg(view);
    const stacks = host.querySelectorAll('.wg-stack');
    expect(stacks).toHaveLength(3);
    stacks.forEach((body, i) => {
      const p = view.dayPanels![i]!;
      const outline = body.querySelector('path')!.getAttribute('d')!;
      expect(outline).not.toContain('C');
      for (const [, x] of outline.matchAll(/(?:[MLQ]| )(-?[\d.]+) -?[\d.]+/g)) {
        expect(Number(x)).toBeGreaterThanOrEqual(p.left - 0.01);
        expect(Number(x)).toBeLessThanOrEqual(p.left + p.width + 0.01);
      }
    });
  });

  it('stitches 3 daylight panels with zero plotHeight/plotWidth shrinkage, midnight isolation, interact-only hover, and chip-free bar controls', () => {
    // 4 days of daylight hours in New York (14..21 UTC).
    const { build, sample, profile, forecast } = fixture([14, 16, 18, 20, 38, 40, 42, 44, 62, 64, 66, 68, 86, 88, 90], 15);
    const frames = merged({ sample, profile });
    // Day 2 is the best soaring day; Day 3 is stronger but blown out by 12.5 m/s surface wind.
    for (const i of [4, 5, 6, 7]) set(frames[i], { 'usable-lift-msl': 2650, 'usable-lift-agl': 1150, 'thermal-velocity': 2.8 });
    for (const i of [8, 9, 10, 11]) set(frames[i], { 'usable-lift-msl': 2750, 'usable-lift-agl': 1250, 'thermal-velocity': 2.9 });
    const site = forecast(frames);
    const allDays = [...new Set(site.hours.map(h => h.validAt.slice(0, 10)))];
    expect(allDays.length).toBeGreaterThanOrEqual(3);
    const win3 = resolveStitchedDayWindow(allDays, { focusDayKey: allDays[0] });
    expect(win3.windowDays).toHaveLength(3);

    const hoursByDay = new Map(allDays.map(d => [d, site.hours.filter(h => h.validAt.startsWith(d)).map(h => ({ validAt: h.validAt }))]));
    const fhMap = new Map(site.hours.map(h => [h.validAt, {
      usableLiftTopM: h.mapLift.mslM, terrainM: h.mapLift.terrainM, thermalVelocityMps: h.thermalVelocityMps,
      surfaceWindMps: h.validAt.startsWith(allDays[2]) ? 12.5 : h.surface.windSpeedMps,
    }]));
    expect(findBestSoaringDayKey(allDays.slice(0, 3), hoursByDay, fhMap)).toBe(allDays[1]);

    const size = { widthPx: 620, heightPx: 320 };
    const oneDay = dateView(site, allDays[0], size);
    const threeDay = stitchedView(site, { ...size, heightRange: 'soaring', dateKeys: win3.windowDays, selectedDateKey: allDays[0], bestDateKey: allDays[1] });
    const internal = threeDay;
    // The stitched view keeps the 1-day plot geometry.
    expect([threeDay.plotHeight, threeDay.plotWidth, threeDay.top, threeDay.bottom]).toEqual([oneDay.plotHeight, oneDay.plotWidth, oneDay.top, oneDay.bottom]);
    expect(internal.dayPanels).toHaveLength(3);

    const svg = renderWindgramSvg(threeDay);
    expect(svg).toContain('windgram-stitched');
    expect(svg.match(/data-night-seam/g)).toHaveLength(2);
    expect(svg.match(/data-windgram-day=/g)).toHaveLength(3);
    // Each day panel places its own isotherm label pills.
    const labelRects = [...svg.matchAll(/class="wg-temperature-label"[^>]*><rect x="([^"]+)"/g)].map(m => Number(m[1]));
    for (const panel of internal.dayPanels!) expect(labelRects.some(x => x >= panel.left && x <= panel.left + panel.width)).toBe(true);
    // Usable lift path has one M subpath per day.
    expect(internal.series.find(s => s.key === 'usableLiftTopM')?.path.match(/M/g)).toHaveLength(3);

    // 3-Day default, first-day window even with Day 4 selected, a bar of Models and key only, hidden resting cursor, 1d <-> 3d from the host, stable SVG within the window.
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ maxHeight: '300px' } as CSSStyleDeclaration);
    const root = document.createElement('div');
    const onViewModeChange = vi.fn(), onVisibleDaysChange = vi.fn();
    const options = (viewMode?: '1d' | '3d') => ({ point, frameId: frames[12].id, unitSystem: 'metric' as const, onFrame: vi.fn(), onViewModeChange, onVisibleDaysChange, viewMode });
    const update = renderPointWindgram(root, { frames }, build, options());
    const bar = root.querySelector('.av-windgram-bar')!;
    expect(bar.getAttribute('data-day-views')).toBe('');
    expect([...bar.children].map(el => el.className)).toEqual(['wg-chip is-alt', 'wg-views', 'wg-models-btn', 'av-windgram-key-pop']);
    const host = root.querySelector('.av-windgram-host')!;
    expect(host.innerHTML).toContain('windgram-stitched');
    expect(onVisibleDaysChange).toHaveBeenLastCalledWith(win3.windowDays);
    expect(host.innerHTML).toContain('data-windgram-cursor="" visibility="hidden"');

    // The host picks the day view; 1-Day publishes its one day so the timeline can frame it.
    renderPointWindgram(root, { frames }, build, options('1d'));
    expect(host.innerHTML).not.toContain('windgram-stitched');
    expect(onVisibleDaysChange).toHaveBeenLastCalledWith([localDateKey(frames[12].validTime, 'America/New_York')]);
    // A launch's elevation ticks the height axis; without one there is no tick.
    renderPointWindgram(root, { frames }, build, { ...options('1d'), launchM: (oneDay.floorM + oneDay.topM) / 2 });
    expect(host.innerHTML).toContain('class="wg-launch"');
    renderPointWindgram(root, { frames }, build, options('1d'));
    expect(host.innerHTML).not.toContain('wg-launch');
    renderPointWindgram(root, { frames }, build, options('3d'));
    expect(host.innerHTML).toContain('windgram-stitched');
    expect(onViewModeChange).not.toHaveBeenCalled();

    // Back on Day 1, selecting Day 2 inside the same window does not rebuild the SVG.
    update(frames[0].id);
    expect(onVisibleDaysChange).toHaveBeenLastCalledWith(win3.windowDays);
    const htmlSpy = vi.spyOn(host, 'innerHTML', 'set');
    update(frames[5].id);
    expect(htmlSpy).not.toHaveBeenCalled();
    disposePointWindgram(root);
    expect(onVisibleDaysChange).toHaveBeenLastCalledWith(null);
  });

  it('preserves missing-height gaps in modeled ascent contours, truthful precip/cloud labels, DST accessible clock, RRFS isolated omega wording, and stitched run-switch ticks', () => {
    // 1) A missing native level height breaks the modeled ascent contour across 2,500 m.
    const { build, sample, profile } = fixture([18], 1);
    const gapFrame = profile.frames[0];
    gapFrame.profile.modelTerrainM = 400;
    gapFrame.layers['thermal-velocity']!.value = 0;
    gapFrame.profile.levels = [level(880, 1000, 8, -5, 14, 0, -18), level(750, null, 2, -8, 15, 0, -18), level(620, 4000, -8, -18, 18, 0, -18)];
    const gapView = dayView(forecastOf(build, point, [gapFrame]), { heightRange: 'full' });
    expect(readWindgram(gapView, 0, 2500).waveVelocityMps).toBeNull();
    const y2500 = heightToY(gapView, 2500);
    for (const field of gapView.fields.filter(f => f.className.startsWith('wg-wave-'))) {
      for (const ring of field.path.split('Z').filter(Boolean)) {
        const ys = [...ring.matchAll(/[ML][-\d.]+\s+([-\d.]+)/g)].map(m => Number(m[1]));
        if (ys.length) expect(y2500 > Math.min(...ys) + 1 && y2500 < Math.max(...ys) - 1).toBe(false);
      }
    }

    // 2) Untyped 1 mm/h + CAPE 1200 + shear, 100% sky with unknown RH and precip, and a dry inversion without Warm aloft.
    const t = tile();
    const base = readWindgram(gapView, 0, 1000);
    const shear = { lowerM: 800, upperM: 1200, vectorChangeMps: 4, perKmMps: 10 };
    t.paint({ ...base, precipitationMmHr: 1.0, capeJkg: 1200, windShear: shear }, '600 m AGL', '1,000 m MSL');
    expect(t.text('tile-hazard')).toBe('1.0 mm/h · CAPE 1,200 · Shr');
    // ICON mixed-layer CAPE (capeFactor = 1.5): 700 * 1.5 = 1050 >= 1000 triggers instability warning; unscaled 700 does not.
    const iconBuild = structuredClone(build);
    iconBuild.manifest.descriptors.layers['cape-jkg'] = {
      ...iconBuild.manifest.descriptors.layers['cape-jkg']!,
      definition: { version: 1, id: 'dwd-icon-cape-ml-v1', kind: 'cape', parcel: 'mixed-layer', sourceParameter: 'CAPE_ML', sourceLevel: 'mixed-layer', instantaneous: true },
    };
    const iconFrame = structuredClone(gapFrame);
    add(iconFrame, { 'precip-rate': 0, 'cape-jkg': 700 });
    const iconReading = readWindgram(dayView(forecastOf(iconBuild, point, [iconFrame])), 0, 1000);
    expect(iconReading.capeFactor).toBe(1.5);
    t.paint({ ...iconReading, windShear: null, cloud: null, activeCloudLayer: null, cloudLayers: [] }, '600 m AGL', '1,000 m MSL');
    expect(t.text('tile-hazard')).toBe('CAPE 700');
    t.paint({ ...iconReading, capeFactor: 1, windShear: null, cloud: null, activeCloudLayer: null, cloudLayers: [] }, '600 m AGL', '1,000 m MSL');
    expect(t.text('tile-hazard')).not.toContain('CAPE');
    t.paint({
      ...base, cloud: null, cloudLayers: [], activeCloudLayer: null, relativeHumidityPercent: null, cloudHumidityPercent: null,
      cloudCoverTotalPercent: 100, precipitationMmHr: null, capeJkg: 0, windShear: null,
    }, '600 m AGL', '1,000 m MSL');
    expect(t.texts('tile-sky-code', 'tile-cloud-text', 'tile-hazard')).toEqual(['SKY 100%', 'Local RH — · Sky 100%', 'Precip —']);

    const dryInv = structuredClone(gapFrame);
    dryInv.layers['sfc-temp-c']!.value = 8;
    add(dryInv, { 'precip-rate': 0 });
    dryInv.profile.levels = [level(840, 1600, -4, -16, 8, 0), level(790, 2100, 1.2, -15, 10, 0)];
    expect(readWindgram(dayView(forecastOf(build, point, [dryInv])), 0, 1800).warmLayerAloft).toBe(false);

    // 3) Accessible timestamp at the America/New_York DST transition (Nov 1 06Z -> 01:00 EST).
    const dstFrames = [5, 6].map((h, i) => ({
      id: `f00${i + 1}`, validTime: `2026-11-01T0${h}:00:00.000Z`, intervalStart: `2026-11-01T0${h - 1}:00:00.000Z`, intervalEnd: `2026-11-01T0${h}:00:00.000Z`,
    }));
    const dstBuild = fixtureProfileBuild({ frameHours: [1, 2], mapFrameCount: 2 });
    dstBuild.manifest.frames = dstFrames;
    const dstLayers = { ...profile.frames[0].layers, ...sample.frames[0].layers };
    const dstLoaded = new Map(dstFrames.map(df => [df.id, { ...profile.frames[0], ...df, layers: dstLayers }]));
    const nySite = createPointForecast(dstBuild, { lat: 40.7128, lon: -74.006 })(dstFrames, dstLoaded);
    const srEl = document.createElement('p');
    const dstChart = mountWindgram(document.createElement('div'), {
      view: dayView(nySite), idPrefix: 'dst', readout: srEl, selectedValidAt: '2026-11-01T06:00:00.000Z',
    });
    expect(srEl.textContent).toContain('01:00 EST (06:00 UTC)');
    dstChart.dispose();

    // 4) RRFS f018 missing omega reads the same in isolation and beside f021.
    const rrfs = fixture([18, 21], 2);
    rrfs.build.manifest.model = 'rrfs';
    rrfs.profile.frames[0].profile.levels = rrfs.profile.frames[0].profile.levels.map(l => ({ ...l, omegaPaS: null }));
    rrfs.profile.frames[1].profile.levels = rrfs.profile.frames[1].profile.levels.map(l => ({ ...l, omegaPaS: -1.5 }));
    const rrfsFrames = merged(rrfs);
    const omegaReason = (site: SiteForecast) => readWindgram(dayView(site), 0, 1800).verticalVelocityUnavailableReason;
    const isolatedReason = omegaReason(createPointForecast(rrfs.build, point)([rrfs.build.manifest.frames[0]], new Map([[rrfsFrames[0].id, rrfsFrames[0]]])));
    expect(omegaReason(forecastOf(rrfs.build, point, rrfsFrames))).toBe(isolatedReason);

    // 5) Stitched empty-panel ticks match whether a shifted-alignment run opens after an earlier run or fresh.
    const runTicks = (cycleIso: string, hours: readonly number[], at = { lat: 38.0, lon: -81.5 }) => {
      const cycleMs = Date.parse(cycleIso);
      const runBuild = fixtureProfileBuild({ frameHours: hours, mapFrameCount: 2 });
      const iso = (h: number) => new Date(cycleMs + h * 3_600_000).toISOString();
      runBuild.manifest.cycle = cycleIso;
      runBuild.manifest.frames = hours.map(h => ({ id: `f${String(h).padStart(3, '0')}`, validTime: iso(h), intervalStart: iso(h - 3), intervalEnd: iso(h) }));
      const site = forecastOf(runBuild, at, runBuild.manifest.frames.map(fr => ({ ...profile.frames[0], ...fr })));
      const scene = stitchedView(site, { widthPx: 420, heightPx: 280, dateKeys: ['2026-11-23', '2026-11-24', '2026-11-25'] });
      return scene.dayPanels![0].visibleAxisIndices.map(i => scene.timeAxis[i].label);
    };
    expect(runTicks('2026-11-24T06:00:00.000Z', [2, 5, 8, 11, 14, 17])).toEqual(['9', '12', '15']); // aligned to 08Z
    const ticksBAfterA = runTicks('2026-11-24T12:00:00.000Z', [1, 4, 7, 10, 13, 16]);
    expect(ticksBAfterA).toEqual(['8', '11', '14']); // aligned to 13Z
    expect(ticksBAfterA).toEqual(runTicks('2026-11-24T12:00:00.000Z', [1, 4, 7, 10, 13, 16], { lat: 38.0001, lon: -81.5 }));
  });

  it('keeps 1-Day cropped to solar daylight on nocturnal frameIds, anchors chart floor at site ground without sub-model hatching, and omits vertical tower bars', () => {
    // Armenia (Asia/Yerevan, UTC+4) across 01Z..19Z (05..23 local).
    const armPoint = { lat: 40.0096, lon: 44.6283 };
    const hours = Array.from({ length: 19 }, (_, i) => i + 1);
    const fix = fixture(hours, hours.length);
    const frames = merged(fix);
    for (const f of frames) {
      f.profile.modelTerrainM = 1495;
      f.layers['usable-lift-msl']!.value = 2400;
      f.layers['usable-lift-agl']!.value = 920;
    }
    const container = document.createElement('div');
    renderPointWindgram(container, { frames, siteTerrain: siteTerrain(1480) }, fix.build, {
      point: armPoint, frameId: 'f001' /* 05:00 local, pre-sunrise */, unitSystem: 'imperial', viewMode: '1d', onFrame: vi.fn(),
    });
    const host = container.querySelector('.av-windgram-host')!;
    for (const hidden of ['>5a<', '>11p<', 'class="windgram-missing"']) expect(host.innerHTML).not.toContain(hidden);
    expect(host.innerHTML).toContain('data-height-series="modelTerrainM"');
    disposePointWindgram(container);

    // Ridge (ground 1,450 m above model 1,248 m): floorM anchors at 1,450 m.
    for (const f of frames) f.profile.modelTerrainM = 1248;
    const ridgeSite = forecastOf(fix.build, armPoint, frames, { siteTerrain: siteTerrain(1450) });
    expect(dateView(ridgeSite, ridgeSite.hours[0].validAt.slice(0, 10)).floorM).toBe(1450);
  });
});
