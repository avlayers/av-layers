import { describe, expect, it } from 'vitest';
import { dewPointFromSpecificHumidityC, dewpointFromTempAndRhC } from '@av/thermodynamics';
import { createPointForecast, readWindgram, resolveCivilTimeZone, type SiteForecast } from './model.ts';
import { sceneData } from './scene-store.ts';
import { renderWindgramSvg } from './svg.ts';
import { formatWindgramReading } from './windgram-readout.ts';
import { placeWindgramCallout } from './windgram-callout-placement.ts';
import { mpsToKnots } from './windgram-format.ts';
import { fixture, point } from './windgram-test-fixture.ts';
import { add, dayView, forecastOf, level, merged, set, siteTerrain, stitchedView, tile } from '../../../tests/windgram-harness.ts';

describe('Windgram review findings', () => {
  it('Finding 1: converts liquid-vapor-pressure builds and preserves 2 m and positive-control clouds', () => {
    const { build: normBuild, profile: normProfile } = fixture([18, 20], 2);
    normBuild.manifest.tool.profileDewpointReference = 'liquid-vapor-pressure';
    // Hour 0: Cascades SPFH liquid dewpoints (q = 2.3565e-4 @ 450 hPa, q = 1.0778e-4 @ 400 hPa -> 71.53% / 66.79% mixed-phase RH, no cloud)
    normProfile.frames[0]!.profile.levels = [
      level(850, 1500, 2, -8, 5, 0),
      level(450, 6200, -34.406195, dewPointFromSpecificHumidityC(0.0002356488985, 450), 14, 0),
      level(400, 7050, -41.870703, dewPointFromSpecificHumidityC(0.0001077765628, 400), 16, 0),
    ];
    // Hour 1: Positive control (38.75°N, 78.25°W @ 400 hPa: T = -27.19 °C, q = 0.00078861 kg/kg -> 76.45% liquid RH -> ~100% ice cloud)
    normProfile.frames[1]!.profile.levels = [
      level(820, 1800, 4, -6, 5, 0),
      level(400, 7200, -27.19, dewPointFromSpecificHumidityC(0.00078861, 400), 18, 0),
    ];
    const normSite = forecastOf(normBuild, { lat: 38.75, lon: -78.25 }, normProfile.frames);
    expect(normSite.hours[0]!.upperAirDewpointReference).toBe('liquid-vapor-pressure');
    const normScene = dayView(normSite, { heightRange: 'full' });
    expect(readWindgram(normScene, 0, 6200).cloud).toBeNull();
    expect(readWindgram(normScene, 0, 6200).cloudHumidityPercent).toBeCloseTo(71.53, 0);
    expect(readWindgram(normScene, 0, 7050).cloudHumidityPercent).toBeCloseTo(66.79, 0);
    const posControl = readWindgram(normScene, 1, 7200);
    expect(posControl.relativeHumidityPercent).toBeCloseTo(76.45, 0);
    expect(posControl.cloudHumidityPercent!).toBeGreaterThan(99);
    expect(posControl.cloud).toBe('humidity');
  });

  it('Finding 2: resolves Mount Ara fine DSM site clearance on interpolated hours, keeps native fallback lift invariant to fine terrain, and labels model AGL when fine terrain is absent', () => {
    const ara = { lat: 40.4186, lon: 44.4547 };
    const { build, sample, profile } = fixture([9, 12, 36], 2);
    build.manifest.model = 'icon-eu';
    const frames = merged({ sample, profile });
    for (const f of frames) f.profile.modelTerrainM = 1794;
    // Hour 0 (mapped, interpolated: true -> pointMapLift.terrainM === null)
    frames[0]!.layers['usable-lift-msl'] = { ...frames[0]!.layers['usable-lift-msl']!, value: 2427.4957, interpolated: true };
    frames[0]!.layers['usable-lift-agl'] = { ...frames[0]!.layers['usable-lift-agl']!, value: 130.2237, interpolated: true };
    // Hour 1 (mapped, no-usable-lift)
    frames[1]!.layers['usable-lift-msl'] = { ...frames[1]!.layers['usable-lift-msl']!, value: null, status: 'no-usable-lift', interpolated: true };
    frames[1]!.layers['usable-lift-agl'] = { ...frames[1]!.layers['usable-lift-agl']!, value: 0, status: 'no-usable-lift', interpolated: true };

    const loadedMap = new Map(frames.map(f => [f.id, f]));
    const araTerrain = siteTerrain(2297.272);
    const siteWithDsm = createPointForecast(build, ara, { siteTerrain: araTerrain })(build.manifest.frames, loadedMap);
    const dayScene = dayView(siteWithDsm, { heightRange: 'soaring', hours: siteWithDsm.hours.slice(0, 2) });
    const dateKeys = [...new Set(siteWithDsm.hours.map(h => h.validAt.slice(0, 10)))];
    const stitchedScene = stitchedView(siteWithDsm, { compact: true, heightRange: 'soaring', dateKeys });
    for (const scene of [dayScene, stitchedScene]) {
      const freeAtTol = readWindgram(scene, 0, 2427.4957);
      expect(freeAtTol.heightAglM).toBeCloseTo(130.2237, 2);
      expect(freeAtTol.heightAglReference).toBe('terrain');
      expect(freeAtTol.terrainDeltaM).toBeCloseTo(503.272, 2);
    }
    for (const hour of [1, 2]) expect(siteWithDsm.hours[hour]!.fineTerrainM).toBeCloseTo(2297.272, 3);

    // Retained build lacking fine terrain labels free cursor explicitly as 'model AGL'
    const siteNoFine = createPointForecast(build, ara)(build.manifest.frames, loadedMap, null);
    const noFineScene = dayView(siteNoFine, { heightRange: 'soaring', hours: [siteNoFine.hours[0]!] });
    const modelRefReading = readWindgram(noFineScene, 0, 2427.4957);
    expect(modelRefReading.heightAglM).toBeCloseTo(633.4957, 2);
    expect(modelRefReading.heightAglReference).toBe('model');

    // Native usable lift top stays fixed at ~1,521.35 m MSL before and after loading a 1,450 m site DEM
    const { build: tailBuild, profile: tailProfile } = fixture([14, 30], 1);
    const tailFrame = tailProfile.frames[1]!;
    tailFrame.profile.modelTerrainM = 1000;
    tailFrame.layers['thermal-top-msl']!.value = 2000;
    tailFrame.layers['thermal-velocity']!.value = 0.639445;
    tailFrame.derived.effectiveCloudLimitM = 4000;
    tailFrame.derived.usableLiftTopV2M = null;
    const toTailForecast = createPointForecast(tailBuild, point);
    const tailLoaded = new Map([[tailProfile.frames[0]!.id, tailProfile.frames[0]!], [tailFrame.id, tailFrame]]);
    const beforeDem = toTailForecast(tailBuild.manifest.frames, tailLoaded, null);
    expect(beforeDem.hours[1]!.nativeUsableLiftTopM).toBeCloseTo(1521.35, 1);
    const afterDem = toTailForecast(tailBuild.manifest.frames, tailLoaded, siteTerrain(1450, { interpolated: false }));
    expect(afterDem.hours[1]!.nativeUsableLiftTopM).toBeCloseTo(1521.35, 1);
    const afterDemScene = dayView(afterDem, { heightRange: 'soaring', hours: [afterDem.hours[1]!] });
    expect(readWindgram(afterDemScene, 0, afterDem.hours[1]!.nativeUsableLiftTopM!).heightAglM).toBeCloseTo(71.35, 1);
  });

  it('Finding 3: preserves endpoint surface-to-layer-top shear while reporting maximum wind difference from surface within layer separately', () => {
    const { build, profile } = fixture([18], 1);
    const frame = profile.frames[0]!;
    frame.profile.modelTerrainM = 1000;
    add(frame, { 'wind-10m-u': 5, 'wind-10m-v': 0 });
    frame.layers['thermal-top-msl']!.value = 2200;
    frame.layers['thermal-velocity']!.value = 2.0;
    frame.derived.blWindShearMps = 0;
    frame.profile.levels = [level(850, 1600, 10, 0, 17, 0), level(780, 2200, 4, -4, 5, 0)];
    const scene = dayView(forecastOf(build, point, [frame]), { heightRange: 'soaring' });
    const reading = readWindgram(scene, 0, 1600);
    expect(reading.publishedLayerWind?.surfaceToTopShearMps).toBe(0);
    expect(reading.publishedLayerWind?.maxDepartureFromSurfaceMps).toBeCloseTo(12, 5);
    const lines = formatWindgramReading(sceneData(scene), reading, 'surface').join(' · ');
    expect(lines).toContain('Surface-to-layer-top shear 0.0 km/h');
    expect(lines).toContain('Maximum wind difference from surface within layer 43.2 km/h');
  });

  it('Finding 4: separates ice cloud from liquid icing and visibility, preserves missing sub-ground T and total precip, gates launch gusts by site AGL, uses neutral descent and OD cold-top wording, and renders Rain+CAPE+Shear', () => {
    const { build, sample, profile } = fixture([15, 16, 17], 3);
    build.manifest.tool.profileDewpointReference = 'liquid-vapor-pressure';
    const frames = merged({ sample, profile });
    const od = { cloudCapped: true, overdeveloped: true };

    // Hour 0: ice-saturated (-18 °C, 80% liquid RH -> 94.66% mixed-phase RH) plus sub-ground warm-nose precip; fine terrain 1000 m.
    frames[0]!.profile.modelTerrainM = 1500;
    set(frames[0]!, { 'usable-lift-msl': 1900, 'usable-lift-agl': 900, 'sfc-temp-c': -3 });
    add(frames[0]!, { 'precip-rate': 0.6, 'wind-10m-u': 5, 'wind-10m-v': 0 });
    const tdIce80 = dewpointFromTempAndRhC(-18, 80);
    frames[0]!.profile.levels = [level(840, 1600, 1.1, 0.5, 6, 0), level(540, 5000, -18, tdIce80, 14, 0), level(520, 5300, -18, tdIce80, 15, 0)];

    // Hour 1: dry valley wind turn (5 m/s E -> 10 m/s W, >29 kt vector change) with a 25 kt 10 m gust; unresolved OD top 5500 m above the 3600 m top level.
    frames[1]!.profile.modelTerrainM = 1200;
    set(frames[1]!, { 'usable-lift-msl': 2100, 'usable-lift-agl': 1100 });
    add(frames[1]!, { 'wind-10m-u': -10, 'wind-10m-v': 0 });
    set(frames[1]!, { 'wind-gust-10m': 25 / mpsToKnots(1) });
    add(frames[1]!, { 'surface-lcl-msl': 2100 });
    set(frames[1]!, { 'thermal-top-msl': 5500, 'thermal-velocity': 2.4 });
    Object.assign(frames[1]!.derived, { effectiveCloudLimitM: 2100, cuPotentialM: 3400, ...od });
    frames[1]!.profile.levels = [level(820, 1800, 12, 4, -10, 0), level(650, 3600, -4, -10, -12, 0)];

    // Hour 2: resolved cold OD top (-24 °C at 5400 m) + rain + CAPE + shear.
    frames[2]!.profile.modelTerrainM = 1200;
    set(frames[2]!, { 'usable-lift-msl': 2300, 'usable-lift-agl': 1300 });
    add(frames[2]!, { 'surface-lcl-msl': 2300 });
    set(frames[2]!, { 'thermal-top-msl': 5400, 'thermal-velocity': 2.8 });
    add(frames[2]!, { 'cape-jkg': 1200, 'precip-rate': 1.4 });
    Object.assign(frames[2]!.derived, { effectiveCloudLimitM: 2300, cuPotentialM: 3100, ...od });
    frames[2]!.profile.levels = [level(820, 1800, 14, 8, 4, 0), level(760, 2400, 8, 7, 12, 0), level(520, 5400, -24, -25, 18, 0)];

    const scene = dayView(forecastOf(build, point, frames, { siteTerrain: siteTerrain(1000) }), { heightRange: 'full' });
    const fullSvg = renderWindgramSvg(scene);
    for (const hook of ['class="wg-barb-rim"', 'wg-cloud-od-glaciated']) expect(fullSvg).toContain(hook);
    for (const text of ['data-cu-tower=', 'IMC whiteout', 'Deep glaciated OD anvil']) expect(fullSvg).not.toContain(text);
    const t = tile();

    // 1) -18 °C with 80% liquid RH (94.66% mixed-phase RH): inferred cold cloud, zero icing risk, zero IMC/Whiteout
    const iceCloudReading = { ...readWindgram(scene, 0, 5150), precipitationMmHr: 0 };
    expect(iceCloudReading.relativeHumidityPercent).toBeCloseTo(80, 0);
    expect(iceCloudReading.cloudHumidityPercent).toBeCloseTo(94.66, 0);
    t.paint(iceCloudReading, '4,150 m AGL', '5,150 m MSL');
    expect(t.text('tile-sky-code')).not.toBe('IMC');
    expect(t.text('tile-cloud-text')).toContain('☁ Cold cloud');
    expect(t.text('tile-cloud-text')).not.toContain('Whiteout');
    expect(t.text('tile-hazard')).not.toContain('Icing');

    // 2) Sub-ground 1,200 m cursor below 1,500 m model ground with surface -3 °C, +1.1 °C at 1,600 m, and 0.6 mm/h total precip
    const subGroundReading = readWindgram(scene, 0, 1200);
    expect(subGroundReading.temperatureF).toBeNull();
    expect(subGroundReading.warmLayerAloft).toBe(true);
    t.paint(subGroundReading, '200 m AGL', '1,200 m MSL');
    expect(t.text('tile-temp')).toBe('—');
    expect(t.text('tile-hazard')).toBe('0.6 mm/h · Warm aloft');
    expect(t.text('tile-hazard')).not.toContain('Frz rain');

    // 3) Cursor at 1,260 m MSL (260 m above 1,000 m site ground, 60 m above 1,200 m model ground): NOT nearSurface!
    const aloft260Reading = readWindgram(scene, 1, 1260);
    expect(aloft260Reading.heightAglM).toBe(260);
    expect(aloft260Reading.surfaceWindShift).not.toBeNull();
    t.paint({ ...aloft260Reading, speedKt: 10, directionDeg: 90, overdeveloped: false }, '260 m AGL', '1,260 m MSL');
    expect(t.text('tile-wind-dir')).toBe('E · Gnd G46');
    expect(t.cls('cursor-back')).not.toContain('is-caution');
    expect(t.text('tile-hazard')).not.toContain('Gust front');
    expect(t.text('tile-hazard')).not.toBe('Wind shift');
    // Near site surface (80 m AGL): shows 'Wind shift' and surface gust 'E · G46'
    t.paint({ ...aloft260Reading, heightM: 1080, heightAglM: 80, speedKt: 10, directionDeg: 90, overdeveloped: false }, '80 m AGL', '1,080 m MSL');
    expect(t.text('tile-wind-dir')).toBe('E · G46');
    expect(t.text('tile-hazard')).toBe('Wind shift');
    const shiftSurfaceText = formatWindgramReading(sceneData(scene), aloft260Reading, 'surface').join(' · ');
    expect(shiftSurfaceText).toContain('1h surface wind shift');

    // 4) Unresolved OD top (5,500 m above 3,600 m highest resolved T) keeps topTempC null and shows 'OD spreadout', while resolved -24 °C top shows 'OD · Cold top'
    expect(aloft260Reading.cloudLayers?.[0]?.topTempC).toBeNull();
    t.paint(aloft260Reading, '260 m AGL', '1,260 m MSL');
    expect(t.text('tile-hazard')).toBe('OD spreadout');

    const resolvedColdOd = { ...readWindgram(scene, 2, 1600), precipitationMmHr: 0, capeJkg: 200, windShear: null };
    expect(resolvedColdOd.cloudLayers?.[0]?.topTempC).toBeLessThanOrEqual(-20);
    t.paint(resolvedColdOd, '600 m AGL', '1,600 m MSL');
    expect(t.text('tile-hazard')).toBe('OD · Cold top');

    // 5) Flat-terrain strong wind + dry modeled descent (-1.4 m/s) shows '▼ Model descent'
    const descent = { heightAglM: 120, speedKt: 22, estimatedClimbMps: null, waveVelocityMps: -1.4, overdeveloped: false };
    t.paint({ ...resolvedColdOd, ...descent }, '120 m AGL', '1,120 m MSL');
    expect(t.text('tile-climb-sub')).toBe('▼ Model descent');

    // 6) Compound untyped precip + CAPE + Shear preserves rate and phase uncertainty ('1.4 mm/h · CAPE 1,200 · Shr') alongside preserved touch clearance
    const rainCapeShear = readWindgram(scene, 2, 2000);
    t.paint({ ...rainCapeShear, peakClimbMps: 1.0 }, '1,000 m AGL', '2,000 m MSL');
    expect(t.text('tile-hazard')).toBe('1.4 mm/h · CAPE 1,200 · Shr');

    const touchPlaced = placeWindgramCallout({
      cursorX: 220, cursorY: 220, width: 204, height: 74, bounds: { left: 40, top: 20, right: 400, bottom: 300 }, ceilingSamples: [], touchMode: true,
    });
    expect(touchPlaced.y + 74).toBeLessThanOrEqual(220 - 44);
  });

  it('Finding 5: preserves signed model vertical motion across directional turns and saturated air, keeps missing omega unavailable, and avoids quadratic scans', async () => {
    const mod = await import('./index.ts');
    expect('hasWaveCriticalLevelBelow' in mod).toBe(false);

    const { build, profile } = fixture([14, 15, 16, 17], 4);
    // Hour 0: (5, 10) -> (5, -10) directional change; Hour 1: (-1, 10) -> (1, 10); Hour 2: saturated 98% RH ascent; Hour 3: missing omega
    const columns = [
      [level(850, 1800, 6, -4, 5, 10, -12), level(750, 2800, 2, -8, 5, -10, -14)],
      [level(850, 1800, 6, -4, -1, 10, -12), level(750, 2800, 2, -8, 1, 10, -14)],
      [level(850, 1800, 6, 5.8, 12, 0, -14), level(750, 2800, 2, 1.8, 14, 0, -15)],
      [level(850, 1800, 6, -4, 12, 0, null), level(750, 2800, 2, -8, 14, 0, null)],
    ];
    profile.frames.forEach((frame, i) => {
      frame.layers['thermal-velocity']!.value = 0;
      frame.profile.levels = columns[i]!;
    });
    const site = forecastOf(build, point, profile.frames);
    const scene = dayView(site, { compact: true, heightRange: 'soaring' });
    expect(scene.topM).toBeGreaterThanOrEqual(2800);
    expect(readWindgram(scene, 0, 2800).waveVelocityMps).toBeGreaterThan(1.0);
    expect(readWindgram(scene, 1, 2800).waveVelocityMps).toBeGreaterThan(1.0);
    expect(readWindgram(scene, 2, 2400).waveVelocityMps).toBeGreaterThan(1.0);
    expect(readWindgram(scene, 2, 2400).cloud).toBe('humidity');
    const missingOmega = readWindgram(scene, 3, 2400);
    expect(missingOmega.verticalVelocityPaS).toBeNull();
    expect(missingOmega.waveVelocityMps).toBeNull();

    // Structural & timing check on 72-hour x 40-level dry missing-omega forecast
    let omegaReads = 0;
    const dryHours = Array.from({ length: 72 }, (_, h) => {
      const base = site.hours[3]!;
      const levels = Array.from({ length: 40 }, (_, k) => {
        const lvl = { pressureHpa: 1000 - k * 20, heightM: 500 + k * 250, temperatureC: 15 - k * 1.2, dewPointC: -20 - k };
        Object.assign(lvl, { uWindMps: k % 2 === 0 ? 10 : -10, vWindMps: 5 });
        Object.defineProperty(lvl, 'omegaPaS', { enumerable: true, get() { omegaReads++; return null; } });
        return lvl as PublishedLevel;
      });
      return { ...base, validAt: new Date(Date.UTC(2026, 10, 1, h)).toISOString(), levels };
    });
    type PublishedLevel = (typeof site.hours)[number]['levels'][number];
    const syntheticSite = { ...site, hours: dryHours };
    const { buildWindgramVerticalScale } = await import('./windgram-scale.ts');
    omegaReads = 0;
    const t0 = performance.now();
    buildWindgramVerticalScale(syntheticSite, dryHours, { compact: true, heightRange: 'soaring', top: 44, bottom: 280, plotHeight: 236 });
    const elapsedMs = performance.now() - t0;
    // Linear single-pass scan touches each of the 72 * 40 = 2,880 levels exactly once!
    expect(omegaReads).toBe(72 * 40);
    expect(elapsedMs).toBeLessThan(20);
  });

  it('Finding 6: resolves geographic civil zones, per-frame DST transitions, half-hour offsets, and labeled UTC fallback across day and stitched views', async () => {
    const zones = [
      [40.179, 44.499, 'Asia/Yerevan'], [38.8473, -78.4121, 'America/New_York'], [40.4168, -3.7038, 'Europe/Madrid'],
      [38.7223, -9.1393, 'Europe/Lisbon'], [43.615, -116.202, 'America/Boise'], [33.45, -112.07, 'America/Phoenix'],
      [47.56, -52.71, 'America/St_Johns'], [27.7172, 85.324, 'Asia/Kathmandu'], [-31.676, 128.885, 'Australia/Eucla'],
      [-32.8895, -68.8458, 'America/Argentina/Mendoza'], [30.0, -40.0, 'UTC'],
    ] as const;
    expect(zones.map(([lat, lon]) => resolveCivilTimeZone(lat, lon))).toEqual(zones.map(zone => zone[2]));

    const { buildWindgramTelemetry } = await import('./windgram-readout.ts');
    const { build, profile } = fixture([1, 2, 3, 4], 4);

    // US Nov 1, 2026 fall-back at New York (05Z -> 01:00 EDT, 06Z -> 01:00 EST)
    const dstFrames = ['2026-11-01T05', '2026-11-01T06', '2026-11-01T15', '2026-11-02T15'].map((hour, i) => {
      const end = Date.parse(`${hour}:00:00.000Z`), iso = (ms: number) => new Date(ms).toISOString();
      return { id: `f00${i + 1}`, validTime: iso(end), intervalStart: iso(end - 3_600_000), intervalEnd: iso(end) };
    });
    build.manifest.frames = dstFrames;
    const mappedFrames = profile.frames.map((f, i) => ({ ...f, ...dstFrames[i]! }));
    const nySite = createPointForecast(build, { lat: 40.7128, lon: -74.006 })(dstFrames, new Map(mappedFrames.map(f => [f.id, f])));
    const nyFullDay = dayView(nySite, { compact: true, hours: nySite.hours.slice(0, 3) });
    const tel = (hour: number) => buildWindgramTelemetry(sceneData(nyFullDay), readWindgram(nyFullDay, hour, 1800), nySite.hours[hour]!.mapLift, false, false);
    const [tel05Z, tel06Z] = [tel(0), tel(1)];
    expect([tel05Z.timeChip, tel06Z.timeChip, tel05Z.compactTime, tel06Z.compactTime]).toEqual(['01:00 EDT', '01:00 EST', '1a EDT', '1a EST']);

    // Offshore (30°N, 40°W) labeled UTC fallback in both 1-day and stitched views
    const offshoreSite = createPointForecast(build, { lat: 30.0, lon: -40.0 })(dstFrames, new Map(mappedFrames.map(f => [f.id, f])));
    expect(offshoreSite.site.isUtcFallback).toBe(true);
    const offshoreDay = dayView(offshoreSite, { compact: true, hours: offshoreSite.hours.slice(2, 3) });
    const offshoreStitched = stitchedView(offshoreSite, { compact: true, dateKeys: ['2026-11-01', '2026-11-02'] });
    const offshoreTel = buildWindgramTelemetry(sceneData(offshoreDay), readWindgram(offshoreDay, 0, 1800), offshoreSite.hours[2]!.mapLift, false, false);
    expect([offshoreTel.timeChip, offshoreTel.compactTime]).toEqual(['15:00 UTC', '3p UTC']);
    for (const view of [offshoreDay, offshoreStitched]) expect(renderWindgramSvg(view)).toContain('time UTC (fallback)');
  });

  it('prevents a weather donor from becoming site ground across mixed contributors, absence, outside-domain, loading-order reversal, and SVG footer', async () => {
    const { buildWindgramTelemetry } = await import('./windgram-readout.ts');
    const ara = { lat: 40.4186, lon: 44.4547 };
    const { build, sample, profile } = fixture([12, 13], 2);
    build.manifest.model = 'icon-eu';
    const frames = merged({ sample, profile });
    for (const f of frames) f.profile.modelTerrainM = 1794;

    // Hour 0: 1 weather contributor missing -> nearest weather donor (2,470.101 m terrain, 2,770.101 m MSL, 300 m donor AGL, interpolated: false)
    frames[0]!.layers['usable-lift-msl'] = { ...frames[0]!.layers['usable-lift-msl']!, value: 2770.101, interpolated: false };
    frames[0]!.layers['usable-lift-agl'] = { ...frames[0]!.layers['usable-lift-agl']!, value: 300, interpolated: false };
    // Hour 1: all 4 weather contributors valid -> 2,597.272 m MSL, 300 m site AGL, interpolated: true
    frames[1]!.layers['usable-lift-msl'] = { ...frames[1]!.layers['usable-lift-msl']!, value: 2597.272, interpolated: true };
    frames[1]!.layers['usable-lift-agl'] = { ...frames[1]!.layers['usable-lift-agl']!, value: 300, interpolated: true };

    const loaded = new Map(frames.map(f => [f.id, f]));
    const araTerrain = siteTerrain(2297.272);
    const soaring = (site: SiteForecast) => dayView(site, { heightRange: 'soaring' });

    // 1) Mixed contributor with valid siteTerrain: snapped preserves 300 m labeled 'donor AGL', free reads 473 m site AGL
    const withSite = createPointForecast(build, ara, { siteTerrain: araTerrain })(build.manifest.frames, loaded);
    const viewWithSite = soaring(withSite);
    const mixedFree = readWindgram(viewWithSite, 0, 2770.101);
    expect(mixedFree.heightAglM!).toBeCloseTo(472.829, 2);
    expect(mixedFree.heightAglReference).toBe('terrain');
    const snappedTel = buildWindgramTelemetry(sceneData(viewWithSite), mixedFree, withSite.hours[0]!.mapLift, true, true);
    for (const text of ['300 m donor AGL', '473 m site AGL']) expect(snappedTel.altChip).toContain(text);
    const freeTel = buildWindgramTelemetry(sceneData(viewWithSite), mixedFree, withSite.hours[0]!.mapLift, false, true);
    expect(freeTel.altChip).toContain('473 m AGL');

    // 2) Site terrain unavailable: donor never carries into Hour 1 (never turns 300 m into 127 m), free cursor uses 'model AGL', SVG footer never prints donor as 'Ground'
    const toForecast = createPointForecast(build, ara);
    const noSite = toForecast(build.manifest.frames, loaded, null);
    for (const hour of noSite.hours.slice(0, 2)) expect(hour.fineTerrainM).toBeNull();
    const viewNoSite = soaring(noSite);
    const h1Reading = readWindgram(viewNoSite, 1, 2597.272);
    expect(h1Reading.heightAglReference).toBe('model');
    expect(h1Reading.heightAglM!).toBeCloseTo(2597.272 - 1794, 2);
    const h1SnappedTel = buildWindgramTelemetry(sceneData(viewNoSite), h1Reading, noSite.hours[1]!.mapLift, true, true);
    expect(h1SnappedTel.altChip).toBe('▲ TOL 300 m AGL');
    const h1FreeTel = buildWindgramTelemetry(sceneData(viewNoSite), h1Reading, noSite.hours[1]!.mapLift, false, true);
    expect(h1FreeTel.altChip).toContain('803 m model AGL');
    const noSiteSvg = renderWindgramSvg(viewNoSite);
    expect(noSiteSvg).toContain('Model ground 1,794 m MSL');
    expect(noSiteSvg).not.toContain('Ground 2,470');

    // 3) Loading-order reversal: siteTerrain arrives after weather and recovers 300 m AGL on Hour 1
    const recovered = toForecast(build.manifest.frames, loaded, araTerrain);
    const viewRecovered = soaring(recovered);
    expect(readWindgram(viewRecovered, 1, 2597.272).heightAglM!).toBeCloseTo(300, 2);
    expect(renderWindgramSvg(viewRecovered)).toContain('Ground 2,297 m MSL');

    // 4) Explicit outside-domain terrain is never overridden by current-frame weather donor
    const outsideSite = createPointForecast(build, ara, {
      siteTerrain: { ...araTerrain, elevationM: null, status: 'outside-domain', interpolated: false },
    })(build.manifest.frames, loaded);
    expect(outsideSite.hours[0]!.fineTerrainM).toBeNull();
  });
});
