import type { PinnedBuild, PointFrame } from '@av/client';
import { describe, expect, it } from 'vitest';
import { fixtureProfileBuild } from '../../../tests/client-point-fixture.ts';
import { createPointForecast } from './from-av-profile.ts';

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
