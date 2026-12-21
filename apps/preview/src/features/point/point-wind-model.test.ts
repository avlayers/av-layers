import { describe, expect, it } from 'vitest';
import { pointCardValues, sampleFrameWindAtMsl, zoneDateKey, type PointCardValues, type PointFrame, type PointSeries, type PointTerrain } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import { fixtureBuild } from '~tests/forecast-fixture';
import {
  buildAmbientHorizonSeries,
  buildPointWindRibbonSeries,
  buildSmoothSegments,
  resolveAmbientPlayhead,
  resolvePointWindRibbonView
} from './point-wind-model';
import { crestWind } from './point-crest';
import { buildWindRungs } from './point-wind-ribbon';
import { HAZARD_SWATCH } from './tier-colours';

function buildPointWindRibbonModel(
  input: Omit<Parameters<typeof buildPointWindRibbonSeries>[0], 'dayKey'> & {
    readonly selectedMs: number;
    readonly selectedFrameId?: string | null;
    readonly activeCard?: PointCardValues | null;
  }
) {
  const dayKey = zoneDateKey(input.selectedMs, input.timeZone);
  const seriesModel = buildPointWindRibbonSeries({ ...input, dayKey });
  return resolvePointWindRibbonView(seriesModel, {
    selectedFrameId: input.selectedFrameId,
    selectedMs: input.selectedMs,
    activeCard: input.activeCard,
    site: input.site,
    units: input.units,
    windHeight: input.windHeight,
    reference: input.reference
  });
}

const terrainOf = (elevationM: number): PointTerrain => ({
  status: 'valid',
  elevationM,
  interpolated: true,
  surfaceId: 'gfs-fine',
  surface: 'DSM',
  verticalDatum: 'EGM2008'
});

const HOURS_UTC = [13, 14, 15, 16, 17, 18, 19, 20];

function hourlyBuild(hoursUtc: readonly number[] = HOURS_UTC, mapFrameCount?: number) {
  const frames = hoursUtc.map((h, i) => ({
    id: `f${String(i).padStart(3, '0')}`,
    validTime: `2026-07-15T${String(h).padStart(2, '0')}:00:00.000Z`,
    intervalStart: `2026-07-15T${String(Math.max(0, h - 1)).padStart(2, '0')}:00:00.000Z`,
    intervalEnd: `2026-07-15T${String(h).padStart(2, '0')}:00:00.000Z`
  }));
  const build = fixtureBuild({
    cycle: '2026-07-15T00:00:00.000Z',
    createdAt: '2026-07-15T00:00:01.000Z',
    expiresAt: '2026-07-17T12:00:01.000Z',
    frames
  });
  if (mapFrameCount !== undefined) build.manifest.mapFrameCount = mapFrameCount;
  return build;
}

function makeFrame(
  id: string,
  validTime: string,
  opts: {
    u10?: number | null;
    v10?: number | null;
    gustMps?: number | null;
    liftMslM?: number | null;
    liftAglM?: number | null;
    omitLift?: boolean;
    lclMslM?: number | null;
    modelTerrainM?: number;
    fineTerrainM?: number;
    intervalHours?: number;
    levels?: readonly { heightM: number; uWindMps: number; vWindMps: number }[];
  } = {}
): PointFrame {
  const modelTerrainM = opts.modelTerrainM ?? 500;
  const fineTerrainM = opts.fineTerrainM ?? modelTerrainM;
  const u10 = opts.u10 === undefined ? 0 : opts.u10;
  const v10 = opts.v10 === undefined ? 5 : opts.v10;
  const gustMps = opts.gustMps === undefined ? 7 : opts.gustMps;
  const liftAglM = opts.liftAglM === undefined ? 1000 : opts.liftAglM;
  const liftMslM = opts.liftMslM === undefined ? (liftAglM !== null && liftAglM > 0 ? fineTerrainM + liftAglM : null) : opts.liftMslM;

  const layers: PointFrame['layers'] = {};
  const put = (layer: LayerId, value: number | null, status: 'valid' | 'no-usable-lift' | 'unavailable' = value === null ? 'unavailable' : 'valid') => {
    layers[layer] = { value, status, support: 0, interpolated: true, surfaceId: 'gfs-native' };
  };
  put('wind-10m-u', u10);
  put('wind-10m-v', v10);
  put('wind-gust-10m', gustMps);
  if (opts.lclMslM !== undefined) put('surface-lcl-msl', opts.lclMslM);
  if (!opts.omitLift) {
    if (liftAglM !== null && liftAglM <= 0) {
      put('usable-lift-agl', null, 'no-usable-lift');
      put('usable-lift-msl', null, 'no-usable-lift');
    } else {
      put('usable-lift-agl', liftAglM);
      put('usable-lift-msl', liftMslM);
    }
  }

  const levels = (opts.levels ?? [
    { heightM: modelTerrainM + 250, uWindMps: 0, vWindMps: 7 },
    { heightM: modelTerrainM + 750, uWindMps: 0, vWindMps: 10 },
    { heightM: modelTerrainM + 2200, uWindMps: 0, vWindMps: 14 }
  ]).map((l, idx) => ({
    pressureHpa: 950 - idx * 60,
    heightM: l.heightM,
    temperatureC: 15 - idx * 5,
    dewPointC: 5 - idx * 4,
    uWindMps: l.uWindMps,
    vWindMps: l.vWindMps,
    omegaPaS: null
  }));

  const endMs = Date.parse(validTime);
  const startIso = opts.intervalHours ? new Date(endMs - opts.intervalHours * 3_600_000).toISOString() : validTime;

  return {
    id,
    validTime,
    intervalStart: startIso,
    intervalEnd: validTime,
    layers,
    profile: {
      status: 'valid',
      modelTerrainM,
      surfacePressureHpa: 960,
      levels
    }
  };
}

describe('buildWindRungs', () => {
  it('keeps any active numeric windHeight without jumping and caps >= 10,000 ft labels to 4 chars', () => {
    const imperial = buildWindRungs(750, 'agl', 'imperial', 400);
    expect(imperial.map(r => [r.shortLabel, r.active])).toEqual([
      ['TOL', false],
      ['2.5k', true],
      ['820', false],
      ['SFC', false]
    ]);

    const highImperial = buildWindRungs(4000, 'msl', 'imperial', 1200);
    expect(highImperial.find(r => r.height === 4000)?.shortLabel).toBe('13k');

    const mslHighGround = buildWindRungs(1500, 'msl', 'metric', 1800);
    const activeMsl = mslHighGround.find(r => r.height === 1500);
    expect(activeMsl?.active).toBe(true);
    expect(activeMsl?.belowTerrain).toBe(true);
  });
});

describe('day-wind ribbon model', () => {
  it.each([
    { gusts: [13, null, 13], segments: 2 },
    { gusts: [null, null, null], segments: 0 },
    { gusts: [null, 13, null], segments: 1 }
  ])('leaves gaps for $gusts without breaking the sustained wind line', ({ gusts, segments }) => {
    const build = hourlyBuild([13, 14, 15]);
    const frames = build.manifest.frames.map((f, i) => makeFrame(f.id, f.validTime, { u10: 0, v10: 2, gustMps: gusts[i]! }));
    const input = { build, series: { layers: [], frames }, dayKey: '2026-07-15', timeZone: 'UTC' };
    const ribbon = buildPointWindRibbonSeries({ ...input, reference: 'agl', windHeight: 'surface', units: 'metric' })!;
    const ambient = buildAmbientHorizonSeries(input)!;
    expect(ribbon.cells.map(cell => cell.gustMps)).toEqual(gusts);
    expect(ribbon.hiSegments).toHaveLength(segments);
    expect(ambient.gustSegments).toHaveLength(segments);
    expect(ribbon.loSegments).toHaveLength(1);
    expect(ambient.sfcSegments).toHaveLength(1);
  });

  it('locks surface wind over surface gusts across all altitudes and suppresses calm (< 2.5 kt) flow arrows', () => {
    const build = hourlyBuild();
    const frames = build.manifest.frames.map((f, idx) =>
      makeFrame(f.id, f.validTime, {
        u10: 0,
        v10: idx === 0 ? -0.5 : idx === 3 ? 6 : -4,
        gustMps: idx === 4 ? 12 : 6,
        levels: [
          { heightM: 750, uWindMps: 0, vWindMps: -6 },
          { heightM: 1250, uWindMps: 0, vWindMps: idx === 4 ? 10 : -8 },
          { heightM: 2700, uWindMps: 0, vWindMps: -12 }
        ]
      })
    );
    const series: PointSeries = { layers: [], frames, siteTerrain: terrainOf(500) };

    const sfcModel = buildPointWindRibbonModel({
      series, build,
      selectedMs: Date.parse(build.manifest.frames[3]!.validTime),
      selectedFrameId: build.manifest.frames[3]!.id,
      timeZone: 'America/Denver',
      point: { lat: 40, lon: -105 },
      windHeight: 'surface',
      reference: 'agl',
      units: 'metric',
      site: { altitude: 500, wind: 2 }
    })!;

    expect(sfcModel.surfaceMode).toBe(true);
    expect(sfcModel.cells[0]!.sfcFlowDeg).toBeNull();
    expect(sfcModel.cells[1]!.sfcFlowDeg).toBeCloseTo(180, 1);
    expect(sfcModel.cells[3]!.sfcFlowDeg).toBeCloseTo(0, 1);
    expect(sfcModel.cells[3]!.sfcHazard).toBe(true);
    expect(sfcModel.cells[3]!.sfcSwatch?.bg).toBe(HAZARD_SWATCH.bg);
    expect(sfcModel.cells[2]!.sfcHazard).toBe(false);
    expect(sfcModel.cells[2]!.gustHazard).toBe(false);
    expect(sfcModel.cells[4]!.gustHazard).toBe(true);

    const skyModel = buildPointWindRibbonModel({
      series, build,
      selectedMs: Date.parse(build.manifest.frames[4]!.validTime),
      selectedFrameId: build.manifest.frames[4]!.id,
      timeZone: 'America/Denver',
      point: { lat: 40, lon: -105 },
      windHeight: 750,
      reference: 'agl',
      units: 'metric',
      site: { altitude: 500, wind: 2 }
    })!;

    expect(skyModel.surfaceMode).toBe(false);
    expect(skyModel.cells.map(c => [c.sfcText, c.gustText])).toEqual(sfcModel.cells.map(c => [c.sfcText, c.gustText]));
    expect(skyModel.cells[4]!.gustHazard).toBe(true);
    expect(skyModel.cells[4]!.skyStatus).toBe('valid');
    expect(skyModel.cells[4]!.skyText).toBe('36');
    expect(skyModel.cells[4]!.skyHazard).toBe(true);
  });

  it('scopes Sky Strip hazard strictly to 750 m lee-rotor flow on sectored launches and syncs activeCard.aloft', () => {
    const build = hourlyBuild();
    const frames = build.manifest.frames.map(f =>
      makeFrame(f.id, f.validTime, {
        u10: 0, v10: -3, gustMps: 4, modelTerrainM: 500,
        levels: [
          { heightM: 750, uWindMps: 0, vWindMps: -4 },
          { heightM: 1250, uWindMps: 0, vWindMps: 11 }, // 750 m AGL from S (lee on N launch; normal speed tier on unsectored point)
          { heightM: 2500, uWindMps: 0, vWindMps: 12 }
        ]
      })
    );
    const series: PointSeries = { layers: [], frames, siteTerrain: terrainOf(500) };

    const sectoredCrest = buildPointWindRibbonModel({
      series, build,
      selectedMs: Date.parse(build.manifest.frames[0]!.validTime),
      selectedFrameId: build.manifest.frames[0]!.id,
      timeZone: 'America/Denver',
      windHeight: 750,
      reference: 'agl',
      units: 'metric',
      site: { altitude: 500, wind: 2 }
    })!;
    expect(sectoredCrest.cells[0]!.skyHazard).toBe(true);
    expect(sectoredCrest.cells[0]!.sfcHazard).toBe(true);

    // Unsectored terrain point at 750 m AGL shows WMO speed tier without false red launch-sector alarm
    const unsectoredCrest = buildPointWindRibbonModel({
      series, build,
      selectedMs: Date.parse(build.manifest.frames[0]!.validTime),
      timeZone: 'America/Denver',
      windHeight: 750,
      reference: 'agl',
      units: 'metric'
    })!;
    expect(unsectoredCrest.cells[0]!.skyHazard).toBe(false);

    // When activeCard carries 4-donor bilinear 750 m aloft on-sector (fromDeg = 0), active cell Sky Strip and sfcHazard sync together
    const synced = buildPointWindRibbonModel({
      series, build,
      selectedMs: Date.parse(build.manifest.frames[0]!.validTime),
      selectedFrameId: build.manifest.frames[0]!.id,
      activeCard: {
        windMps: 3, windFromDeg: 0, gustMps: 4, launchGustKmh: 14.4, gustWindowH: 1,
        aloft: { mps: 5, fromDeg: 0 },
        liftMslM: 1500, liftAglM: 1000, cloudBase: false, noLift: false, climbMps: 2, modelGroundM: 500, stars: null
      },
      timeZone: 'America/Denver',
      windHeight: 750,
      reference: 'agl',
      units: 'metric',
      site: { altitude: 500, wind: 2 }
    })!;
    expect(synced.cells[0]!.skyHazard).toBe(false);
    expect(synced.cells[0]!.sfcHazard).toBe(false);
    expect(synced.cells[0]!.skyText).toBe('18');
    // Wave spline starting Y matches playhead dot Y when activeCard.aloft overrides skyMps
    const waveStartY = Number(/^M [\d.]+ ([\d.]+)/.exec(synced.hiSegments[0]!.linePath)?.[1]);
    expect(waveStartY).toBeCloseTo(synced.playhead!.y!, 1);
  });

  it('updates the spoken lee warning even if strong surface wind keeps the hazard colour', () => {
    const build = hourlyBuild(), first = build.manifest.frames[0]!;
    const frame = makeFrame(first.id, first.validTime, { v10: -16, levels: [{ heightM: 1250, uWindMps: 0, vWindMps: 11 }] });
    const options = {
      series: { layers: [], frames: [frame], siteTerrain: terrainOf(500) }, build, selectedMs: Date.parse(first.validTime),
      timeZone: 'America/Denver', windHeight: 'surface', reference: 'agl', units: 'metric', site: { wind: 2 }
    } as const;
    const activeCard = { ...pointCardValues(frame, build), aloft: { mps: 5, fromDeg: 0 } };
    expect(buildPointWindRibbonModel(options)!.cells[0]?.windAlert).toContain('lee');
    expect(buildPointWindRibbonModel({ ...options, activeCard })!.cells[0]).toMatchObject({ sfcHazard: true, windAlert: '' });
  });

  it('hatches no-usable-lift and missing-sample TOL hours while resolving cloud-capped ridge TOL from usable-lift-msl', () => {
    const build = hourlyBuild();
    const frames = build.manifest.frames.map((f, idx) =>
      makeFrame(f.id, f.validTime, {
        u10: 0,
        v10: -4,
        omitLift: idx === 0, // idx 0: /sample lift page still in flight -> 'loading' (or 'unavailable' when settled)
        liftAglM: idx === 1 ? 0 : 800, // idx 1: forecast no-usable-lift -> hatched 'no-lift'
        liftMslM: idx === 1 ? null : 2100,
        lclMslM: 1100, // cloud base below 1300 m ridge
        modelTerrainM: 1000,
        fineTerrainM: 1300,
        levels: [
          { heightM: 1250, uWindMps: 0, vWindMps: -6 },
          { heightM: 2100, uWindMps: 0, vWindMps: -12 },
          { heightM: 2600, uWindMps: 0, vWindMps: -15 }
        ]
      })
    );
    const series: PointSeries = { layers: [], frames, siteTerrain: terrainOf(1300) };

    const loadingModel = buildPointWindRibbonModel({
      series, build,
      selectedMs: Date.parse(build.manifest.frames[2]!.validTime),
      timeZone: 'America/Denver',
      windHeight: 'lift',
      reference: 'agl',
      units: 'imperial',
      loading: true
    })!;
    expect(loadingModel.cells[0]!.skyStatus).toBe('loading');
    expect(loadingModel.cells[1]!.skyStatus).toBe('no-lift');
    expect(loadingModel.cells[1]!.skyText).toBe('–');
    // Surface wind and gusts remain populated on no-lift hours in the bottom rows
    expect(loadingModel.cells[1]!.sfcText).toBe('9');
    // Cloud-capped ridge hour samples usable-lift-msl (2100 m MSL -> 12 m/s = 27 mph)
    expect(loadingModel.cells[2]!.skyStatus).toBe('valid');
    expect(loadingModel.cells[2]!.skyText).toBe('27');
  });

  it.each([
    [250, 8, 180, true], [750, 3, 0, false], [1250, 9, 180, true]
  ] as const)('keeps the crest and ribbon 750 m above site terrain at %i m', (groundM, skyMps, skyFromDeg, lee) => {
    const build = hourlyBuild([13, 14, 15]);
    const frames = build.manifest.frames.map(f => makeFrame(f.id, f.validTime, {
      modelTerrainM: 750, fineTerrainM: groundM, v10: -3, levels: [
        { heightM: 1000, uWindMps: 0, vWindMps: 8 },
        { heightM: 1500, uWindMps: 0, vWindMps: -3 },
        { heightM: 2000, uWindMps: 0, vWindMps: 9 }
      ]
    }));
    const input = {
      build, series: { layers: [], frames, siteTerrain: terrainOf(groundM) }, site: { wind: 2 },
      timeZone: 'UTC', units: 'metric', selectedMs: Date.parse(frames[1]!.validTime), windHeight: 750, reference: 'agl'
    } as const;
    const card = pointCardValues(frames[1]!, build, { aloft: crestWind(frames[1]!, groundM) });
    expect(card.aloft).toEqual({ mps: skyMps, fromDeg: skyFromDeg });
    const msl = buildPointWindRibbonModel({ ...input, windHeight: groundM + 750, reference: 'msl' })!;
    const agl = buildPointWindRibbonModel(input)!;
    for (const cell of msl.cells) expect(cell).toMatchObject({ skyMps, skyFromDeg, sfcHazard: lee });
    for (const cell of agl.cells) expect(cell).toMatchObject({ skyMps, skyFromDeg, skyHazard: lee, sfcHazard: lee });
    const live = buildPointWindRibbonModel({ ...input, activeCard: { ...card, aloft: { mps: 4, fromDeg: 0 } } })!;
    expect(live.cells.map(c => c.skyMps)).toEqual([skyMps, 4, skyMps]);
    expect(live.cells.map(c => c.sfcHazard)).toEqual([lee, false, lee]);
  });

  it('leaves AGL unavailable below the model wind column', () => {
    const build = hourlyBuild([13]), first = build.manifest.frames[0]!;
    const frame = makeFrame(first.id, first.validTime, { modelTerrainM: 1100, fineTerrainM: 250 });
    const input = { build, series: { layers: [], frames: [frame], siteTerrain: terrainOf(250) },
      timeZone: 'UTC', units: 'metric', dayKey: '2026-07-15', reference: 'agl' } as const;
    const missing = { ...frame, profile: undefined };
    expect(pointCardValues(missing, build, { aloft: crestWind(missing, 250) }).aloft).toBeNull();
    expect(crestWind(frame, 250)).toBeNull();
    expect(buildPointWindRibbonSeries({ ...input, windHeight: 750 })!.cells[0]).toMatchObject({ skyStatus: 'unavailable', skyMps: null });
    const msl = (windHeight: number) => buildPointWindRibbonSeries({ ...input, reference: 'msl', windHeight })!.cells[0]!;
    expect(msl(1000).skyMps).toBe(sampleFrameWindAtMsl(frame, 1000, 250)?.mps);
    expect(msl(1250).skyMps).toBeCloseTo(5 + 2 * (1250 - 1110) / (1350 - 1110));
    expect(buildPointWindRibbonSeries({ ...input, windHeight: 1000 })!.cells[0]!.skyMps).toBe(msl(1250).skyMps);
  });

  it('updates MSL masking, rungs and site AGL when the displayed terrain changes', () => {
    const build = hourlyBuild([13]);
    const first = build.manifest.frames[0]!;
    const frame = makeFrame(first.id, first.validTime, {
      modelTerrainM: 1200, fineTerrainM: 1254, liftAglM: 246, levels: [
        { heightM: 1500, uWindMps: 0, vWindMps: -5 },
        { heightM: 2004, uWindMps: 0, vWindMps: -6 },
        { heightM: 2450, uWindMps: 0, vWindMps: 11 }
      ]
    });
    const series = { layers: [], frames: [frame], siteTerrain: terrainOf(1254) };
    const ribbon = (reference: 'agl' | 'msl', elevationM?: number, windHeight: number | 'lift' = reference === 'msl' ? 1500 : 750) => buildPointWindRibbonSeries({
      build, series, reference, elevationM, site: { wind: 2 }, windHeight,
      dayKey: '2026-07-15', timeZone: 'UTC', units: 'metric'
    })!;
    expect(ribbon('msl').cells[0]).toMatchObject({ skyStatus: 'valid', skyMps: 5 });
    expect(ribbon('msl', 1254, 'lift').cells[0]).toMatchObject({ skyStatus: 'valid', skyMps: 5 });
    expect(ribbon('agl', 1700, 'lift').cells[0]).toMatchObject({ skyStatus: 'below-terrain', skyMps: null });
    expect(ribbon('agl').cells[0]).toMatchObject({ skyStatus: 'valid', skyMps: 6, skyHazard: false });
    const higher = ribbon('msl', 1700);
    expect(higher.groundM).toBe(1700);
    expect(higher.cells[0]).toMatchObject({ skyStatus: 'below-terrain', skyMps: null });
    expect(buildWindRungs(1500, 'msl', 'metric', higher.groundM).find(r => r.active)?.belowTerrain).toBe(true);
    expect(ribbon('agl', 1700).cells[0]).toMatchObject({ skyStatus: 'valid', skyMps: 11, skyHazard: true });
    expect(ribbon('msl', 1254).cells[0]).toMatchObject({ skyStatus: 'valid', skyMps: 5 });
    expect(series.siteTerrain.elevationM).toBe(1254);
  });

  it.each([0, 1])('shares recovered fine terrain when the site terrain request fails and frame %i has no lift', noLiftIndex => {
    const build = hourlyBuild([11, 12, 13]);
    const frames = build.manifest.frames.map(({ id, validTime }, i) => {
      const frame = makeFrame(id, validTime, {
        fineTerrainM: 1500, liftAglM: i === noLiftIndex ? 0 : 500, v10: -3, gustMps: 4,
        levels: [
          { heightM: 1350, uWindMps: 0, vWindMps: -5 },
          { heightM: 2250, uWindMps: 0, vWindMps: 11 }
        ]
      });
      for (const layer of ['usable-lift-msl', 'usable-lift-agl'] as const) {
        frame.layers[layer] = { ...frame.layers[layer]!, surfaceId: 'gfs-fine', interpolated: false };
      }
      return frame;
    });
    const input = { build, series: { layers: [], frames }, site: { altitude: 600, wind: 2 }, dayKey: '2026-07-15', timeZone: 'UTC' };
    const ribbon = buildPointWindRibbonSeries({ ...input, reference: 'msl', windHeight: 750, units: 'metric' })!;
    expect(ribbon.groundM).toBe(1500);
    expect(ribbon.cells.map(c => c.skyStatus)).toEqual(['below-terrain', 'below-terrain', 'below-terrain']);
    expect(ribbon.cells.every(c => c.sfcHazard)).toBe(true);
    expect(buildAmbientHorizonSeries(input)!.sfcStops.map(s => s.color)).toEqual(Array(3).fill('var(--av-hazard)'));
  });

  it('handles protruding peaks, deep valleys (MSL and TOL), below-terrain MSL rungs, and mixed gust windows', () => {
    const build = hourlyBuild();
    build.manifest.descriptors.layers['wind-gust-10m'].timeSupport = 'interval-maximum';

    // Protruding peak: DEM ground = 900 m, donor modelTerrainM = 500 m (750 m AGL above peak = 1650 m MSL)
    const peakFrames = build.manifest.frames.map((f, idx) =>
      makeFrame(f.id, f.validTime, {
        u10: 0, v10: -3, gustMps: 5,
        modelTerrainM: 500, fineTerrainM: 900,
        intervalHours: idx >= 4 ? 3 : 1,
        levels: [
          { heightM: 750, uWindMps: 0, vWindMps: -5 },
          { heightM: 1250, uWindMps: 0, vWindMps: -5 }, // 750 m above donor is on-launch
          { heightM: 1650, uWindMps: 0, vWindMps: 11 }, // 750 m above 900 m peak is 11 m/s from S -> lee!
          { heightM: 2000, uWindMps: 0, vWindMps: 12 }
        ]
      })
    );
    const peakSeries: PointSeries = { layers: [], frames: peakFrames, siteTerrain: terrainOf(900) };

    const crestSample = sampleFrameWindAtMsl(peakFrames[5]!, 900 + 750, 500)!;
    const peakCard = pointCardValues(peakFrames[5]!, build, { aloft: { mps: crestSample.mps, fromDeg: crestSample.fromDeg ?? 0 } });
    const peakCrest = buildPointWindRibbonModel({
      series: peakSeries, build,
      selectedMs: Date.parse(build.manifest.frames[5]!.validTime),
      selectedFrameId: build.manifest.frames[5]!.id,
      activeCard: peakCard,
      timeZone: 'America/Denver', windHeight: 750, reference: 'agl', units: 'metric',
      site: { altitude: 900, wind: 2 }
    })!;
    // Protrusion-adjusted 750 m crest lee check agrees across activeCard, Sky Strip, and Surface row, and 3h column shows '3h max'
    expect(peakCrest.cells[5]!.skyHazard).toBe(true);
    expect(peakCrest.cells[5]!.sfcHazard).toBe(true);
    expect(peakCrest.cells[5]!.skyText).toBe('40');
    expect(peakCrest.metaRestLabel).toContain('3h max');

    const mslBelow = buildPointWindRibbonModel({
      series: peakSeries, build,
      selectedMs: Date.parse(build.manifest.frames[0]!.validTime),
      selectedFrameId: build.manifest.frames[0]!.id,
      timeZone: 'America/Denver', windHeight: 750, reference: 'msl', units: 'metric'
    })!;
    expect(mslBelow.cells[0]!.skyStatus).toBe('below-terrain');
    expect(mslBelow.metaRestLabel).toContain('1h max');

    // Deep valley: DEM ground = 400 m, donor modelTerrainM = 900 m, liftMslM = 1400 m (liftAglM = 1000 m), profile top = 1800 m
    const valleyFrames = build.manifest.frames.map(f =>
      makeFrame(f.id, f.validTime, {
        u10: 0, v10: -4, modelTerrainM: 900, fineTerrainM: 400,
        liftAglM: 1000, liftMslM: 1400,
        levels: [
          { heightM: 1150, uWindMps: 0, vWindMps: -10 },
          { heightM: 1800, uWindMps: 0, vWindMps: -16 }
        ]
      })
    );
    const valleySeries: PointSeries = { layers: [], frames: valleyFrames, siteTerrain: terrainOf(400) };
    const valleyTol = buildPointWindRibbonModel({
      series: valleySeries, build,
      selectedMs: Date.parse(build.manifest.frames[0]!.validTime),
      timeZone: 'America/Denver', windHeight: 'lift', reference: 'agl', units: 'metric'
    })!;
    // Valley TOL samples directly at usable-lift-msl = 1400 m MSL (between 1150 and 1800 m), never overshooting by modelGround - fineGround
    expect(valleyTol.cells[0]!.skyStatus).toBe('valid');
    expect(valleyTol.cells[0]!.skyText).toBe('44');
  });

  it('expands high-latitude daylight contiguously within renderedFrames and thins dense or fractional-timezone hour labels', () => {
    const all24 = Array.from({ length: 24 }, (_, h) => h);
    const build = hourlyBuild(all24, 22);
    const frames = build.manifest.frames.map(f => makeFrame(f.id, f.validTime));
    const series: PointSeries = { layers: [], frames, siteTerrain: terrainOf(200) };

    const arctic = buildPointWindRibbonModel({
      series, build,
      selectedMs: Date.parse(build.manifest.frames[12]!.validTime),
      selectedFrameId: build.manifest.frames[12]!.id,
      timeZone: 'UTC',
      point: { lat: 69.65, lon: 18.96 },
      windHeight: 'surface',
      reference: 'agl',
      units: 'metric'
    })!;
    expect(arctic.cells).toHaveLength(22);
    expect(arctic.thinHours).toBe(true);
    expect(arctic.cells.some(c => !c.showHourLabel)).toBe(true);
    expect(arctic.cells.some(c => c.id === 'f022')).toBe(false);

    const kathmandu = buildPointWindRibbonModel({
      series, build,
      selectedMs: Date.parse(build.manifest.frames[7]!.validTime),
      selectedFrameId: build.manifest.frames[7]!.id,
      timeZone: 'Asia/Kathmandu',
      point: { lat: 27.71, lon: 85.32 },
      windHeight: 'surface',
      reference: 'agl',
      units: 'metric'
    })!;
    const sel = kathmandu.cells[kathmandu.selectedIndex]!;
    expect(sel.showHourLabel).toBe(true);
    expect(sel.hourLabel).toMatch(/^\d{2}:45$/);
  });
});

describe('wind-wave & ambient horizon splines', () => {
  it('uses Fritsch-Carlson monotone Hermite splines without overshooting sharp jumps', () => {
    const segs = buildSmoothSegments([[10, 30], [40, 10], [70, 10], [100, 10]], 38);
    expect(segs).toHaveLength(1);
    const ys = [...segs[0]!.linePath.matchAll(/[\d.]+\s+([\d.]+)/g)].map(m => Number(m[1]));
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(10);
    expect(Math.max(...ys)).toBeLessThanOrEqual(30);
  });

  it('builds PointCard ambient horizon splines independent of playhead and resolves O(1) dot position', () => {
    const build = hourlyBuild();
    const frames = build.manifest.frames.map(f => makeFrame(f.id, f.validTime));
    const series: PointSeries = { layers: [], frames, siteTerrain: terrainOf(500) };
    const ambient = buildAmbientHorizonSeries({
      series, build, dayKey: '2026-07-15', timeZone: 'America/Denver', point: { lat: 40, lon: -105 }
    });
    expect(ambient).not.toBeNull();
    expect(ambient!.sfcSegments).toHaveLength(1);
    const dot2 = resolveAmbientPlayhead(ambient, 'f002', null);
    const dot5 = resolveAmbientPlayhead(ambient, 'f005', null);
    expect(dot2).not.toBeNull();
    expect(dot5!.x).toBeGreaterThan(dot2!.x);
  });
});
