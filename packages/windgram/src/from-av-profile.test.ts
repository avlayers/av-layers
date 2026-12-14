import { pointCardValues, type PinnedBuild, type PointFrame } from '@av/client';
import { describe, expect, it } from 'vitest';
import { fixtureProfileBuild } from '../../../tests/client-point-fixture.ts';
import { createPointForecast } from './from-av-profile.ts';
import { localDateKey } from './internal-meteo.ts';
import { renderMeteogram } from './meteogram.ts';
import { readWindgram } from './windgram-inspector.ts';
import { daylightForDate } from './windgram-time-axis.ts';
import { buildWindgramView } from './windgram-view.ts';

function buildForModel(model: string): PinnedBuild {
  const base = fixtureProfileBuild({ frameHours: [12] });
  return { ...base, manifest: { ...base.manifest, model } };
}

function frameWithCloudLayers(
  id: string,
  validTime: string,
  layers: Record<string, { status: 'valid' | 'unavailable'; value: number | null }>,
): PointFrame {
  return { id, validTime, layers } as unknown as PointFrame;
}

describe('createPointForecast cloud-band wiring', () => {
  it('wires cloudBandTops and mid/high cover for banded models (GFS, ICON, ICON-EU)', () => {
    for (const [model, expectedTops] of [
      ['gfs', { lowTop: 642, midTop: 350 }],
      ['icon', { lowTop: 0.8, midTop: 0.4, ofSurface: true }],
      ['icon-eu', { lowTop: 0.8, midTop: 0.4, ofSurface: true }],
    ] as const) {
      const build = buildForModel(model);
      const [scheduled] = build.manifest.frames;
      const toForecast = createPointForecast(build, { lat: 47.0, lon: 11.0 }, { timeZone: 'UTC' });
      const loaded = new Map([[scheduled!.id, frameWithCloudLayers(scheduled!.id, scheduled!.validTime, {
        'cloud-cover-total': { status: 'valid', value: 80 },
        'cloud-cover-low': { status: 'valid', value: 20 },
        'cloud-cover-mid': { status: 'valid', value: 45 },
        'cloud-cover-high': { status: 'valid', value: 70 },
      })]]);
      const [hour] = toForecast([scheduled!], loaded).hours;
      expect(hour!.cloudBandTops, model).toEqual(expectedTops);
      expect(hour!.surface.cloudCoverLowPercent, model).toBe(20);
      expect(hour!.surface.cloudCoverMidPercent, model).toBe(45);
      expect(hour!.surface.cloudCoverHighPercent, model).toBe(70);
    }
  });

  it('leaves cloudBandTops and mid/high cover null for non-banded models (HRDPS, WRF)', () => {
    for (const model of ['hrdps', 'wrf-bc-2km']) {
      const build = buildForModel(model);
      const [scheduled] = build.manifest.frames;
      const toForecast = createPointForecast(build, { lat: 49.3, lon: -123.1 }, { timeZone: 'UTC' });
      const loaded = new Map([[scheduled!.id, frameWithCloudLayers(scheduled!.id, scheduled!.validTime, {
        'cloud-cover-total': { status: 'valid', value: 65 },
        'cloud-cover-low': { status: 'valid', value: 30 },
      })]]);
      const [hour] = toForecast([scheduled!], loaded).hours;
      expect(hour!.cloudBandTops, model).toBeNull();
      expect(hour!.surface.cloudCoverLowPercent, model).toBe(30);
      expect(hour!.surface.cloudCoverMidPercent, model).toBeNull();
      expect(hour!.surface.cloudCoverHighPercent, model).toBeNull();
    }
  });

  it('returns null mid/high cover on retained builds without cloud-cover-mid or cloud-cover-high', () => {
    const build = buildForModel('gfs');
    const [scheduled] = build.manifest.frames;
    const toForecast = createPointForecast(build, { lat: 47.0, lon: 11.0 }, { timeZone: 'UTC' });
    const loaded = new Map([[scheduled!.id, frameWithCloudLayers(scheduled!.id, scheduled!.validTime, {
      'cloud-cover-total': { status: 'valid', value: 90 },
      'cloud-cover-low': { status: 'valid', value: 40 },
    })]]);
    const [hour] = toForecast([scheduled!], loaded).hours;
    expect(hour!.cloudBandTops).toEqual({ lowTop: 642, midTop: 350 });
    expect(hour!.surface.cloudCoverTotalPercent).toBe(90);
    expect(hour!.surface.cloudCoverLowPercent).toBe(40);
    expect(hour!.surface.cloudCoverMidPercent).toBeNull();
    expect(hour!.surface.cloudCoverHighPercent).toBeNull();
  });

  it('propagates belowGroundBridgeExceeded from /profile derived metadata when present and omits it when absent', () => {
    const build = buildForModel('gfs');
    const [scheduled] = build.manifest.frames;
    const toForecast = createPointForecast(build, { lat: 45.9, lon: 6.8 }, { timeZone: 'UTC' });
    const withFlag = { id: scheduled!.id, validTime: scheduled!.validTime, layers: {}, derived: { belowGroundBridgeExceeded: true } } as unknown as PointFrame;
    const [exceeded] = toForecast([scheduled!], new Map([[scheduled!.id, withFlag]])).hours;
    expect(exceeded!.belowGroundBridgeExceeded).toBe(true);
    const withoutFlag = { id: scheduled!.id, validTime: scheduled!.validTime, layers: {}, derived: {} } as unknown as PointFrame;
    const [retained] = toForecast([scheduled!], new Map([[scheduled!.id, withoutFlag]])).hours;
    expect(retained!.belowGroundBridgeExceeded).toBeUndefined();
  });
});

describe('createPointForecast 10 m surface wind derivation', () => {
  const valid = (value: number) => ({ status: 'valid' as const, value, support: 0, interpolated: true, surfaceId: 'gfs-native' });

  it('agrees across PointCard, Windgram, and Meteogram on an opposing-vector reversal (V = +2.36 m/s vs northerly donor)', () => {
    const build = buildForModel('gfs');
    const [scheduled] = build.manifest.frames;
    const opposingFrame = {
      id: scheduled!.id,
      validTime: scheduled!.validTime,
      intervalStart: scheduled!.validTime,
      intervalEnd: scheduled!.validTime,
      layers: {
        'wind-10m-u': valid(0),
        'wind-10m-v': valid(2.36),
      },
      profile: {
        modelTerrainM: 1000,
        surfacePressureHpa: 900,
        status: 'valid' as const,
        levels: [
          { pressureHpa: 850, heightM: 1500, temperatureC: 10, dewPointC: 2, uWindMps: 0, vWindMps: -8, omegaPaS: null },
          { pressureHpa: 800, heightM: 2000, temperatureC: 6, dewPointC: -2, uWindMps: 0, vWindMps: -8, omegaPaS: null },
        ],
      },
      derived: { wind10mSpeedMps: 4, wind10mDirDeg: 0 },
    } as unknown as PointFrame;

    // PointCard
    const card = pointCardValues(opposingFrame, build);
    expect(card.windFromDeg).toBeCloseTo(180, 6);
    expect(card.windMps).toBeCloseTo(2.36, 6);

    // SiteForecast + Windgram
    const site = createPointForecast(build, { lat: 47.0, lon: 11.0 }, { timeZone: 'UTC' })(
      [scheduled!],
      new Map([[scheduled!.id, opposingFrame]]),
    );
    const [hour] = site.hours;
    expect(hour!.surface.windDirectionDeg).toBeCloseTo(card.windFromDeg!, 6);
    expect(hour!.surface.windSpeedMps).toBeCloseTo(card.windMps!, 6);

    const dayKey = localDateKey(scheduled!.validTime, 'UTC');
    const view = buildWindgramView(site, {
      timeZone: 'UTC',
      unitSystem: 'metric',
      hours: { timeZone: 'UTC', dateKey: dayKey },
      heightRange: 'soaring',
      widthPx: 420,
    });
    const reading = readWindgram(view, 0, 1010);
    expect(reading.surfaceWindDirectionDeg).toBeCloseTo(card.windFromDeg!, 6);
    expect(reading.surfaceWindSpeedMps).toBeCloseTo(card.windMps!, 6);
    const surfaceBarb = view.barbs.find(barb => barb.surface);
    expect(surfaceBarb?.directionDeg).toBeCloseTo(card.windFromDeg!, 6);

    // Meteogram
    const meteogram = renderMeteogram({
      hours: site.hours,
      axis: [scheduled!.validTime],
      days: [{ key: dayKey, daylight: daylightForDate(site, dayKey, 'UTC') }],
      timeZone: 'UTC',
      width: 420,
      height: 320,
      system: 'metric',
      theme: 'paper',
      frame: () => opposingFrame,
      build,
      southernHemisphere: false,
      idPrefix: 't',
    });
    const expectedKmh = Math.round(card.windMps! * 3.6);
    expect(meteogram.readout(scheduled!.validTime)).toContain(`wind S ${expectedKmh} km/h`);
    expect(meteogram.cursor(scheduled!.validTime)).toContain(`>S ${expectedKmh}<`);
  });

  it('falls back to diagnostics when u10/v10 are absent and preserves calm bilinear wind without leaking donor direction', () => {
    const build = buildForModel('gfs');
    const [scheduled] = build.manifest.frames;
    const toForecast = createPointForecast(build, { lat: 47.0, lon: 11.0 }, { timeZone: 'UTC' });

    // Absent u10/v10 -> falls back to diagnostics.
    const donorOnly = {
      id: scheduled!.id,
      validTime: scheduled!.validTime,
      layers: {},
      derived: { wind10mSpeedMps: 4, wind10mDirDeg: 0 },
    } as unknown as PointFrame;
    const [fallbackHour] = toForecast([scheduled!], new Map([[scheduled!.id, donorOnly]])).hours;
    expect(fallbackHour!.surface.windSpeedMps).toBe(4);
    expect(fallbackHour!.surface.windDirectionDeg).toBe(0);

    // Partial pair (missing v10) -> falls back to diagnostics.
    const partialPair = {
      id: scheduled!.id,
      validTime: scheduled!.validTime,
      layers: { 'wind-10m-u': valid(2), 'wind-10m-v': { status: 'unavailable' as const, value: null } },
      derived: { wind10mSpeedMps: 4, wind10mDirDeg: 0 },
    } as unknown as PointFrame;
    const [partialHour] = toForecast([scheduled!], new Map([[scheduled!.id, partialPair]])).hours;
    expect(partialHour!.surface.windSpeedMps).toBe(4);
    expect(partialHour!.surface.windDirectionDeg).toBe(0);

    // Calm bilinear u10=0, v10=0 -> speed 0, null direction (no donor direction leak), matching PointCard.
    const calmBilinear = {
      id: scheduled!.id,
      validTime: scheduled!.validTime,
      layers: { 'wind-10m-u': valid(0), 'wind-10m-v': valid(0) },
      derived: { wind10mSpeedMps: 4, wind10mDirDeg: 0 },
    } as unknown as PointFrame;
    const calmCard = pointCardValues(calmBilinear, build);
    const [calmHour] = toForecast([scheduled!], new Map([[scheduled!.id, calmBilinear]])).hours;
    expect(calmHour!.surface.windSpeedMps).toBe(0);
    expect(calmHour!.surface.windDirectionDeg).toBeNull();
    expect(calmHour!.surface.windSpeedMps).toBe(calmCard.windMps);
    expect(calmHour!.surface.windDirectionDeg).toBe(calmCard.windFromDeg);
  });
});
