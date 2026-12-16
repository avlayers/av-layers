import { describe, expect, it } from 'vitest';
import { getBit, setBit, coverageIndices, isCovered, isTileCovered, expectedTiles, paletteColor, paletteBinIndex, paletteBinLabel, isPaletteId, normalizeLon, computeFreshness, validateArtifactRecordsV5, modelPointerSchema, PALETTES, STATUS_NO_LIFT, STATUS_VALID, STATUS_UNAVAILABLE, STATUS_OUTSIDE, SUPPORT_MASK, sampleStatusName, sampleStatusSchema, type CoverageMask, type LayerId } from './index.js';
import { latlon } from '../../../tests/science-fixtures.js';
import { fixtureManifestV5 } from '../../../tests/forecast-fixture.js';
import { methodDescriptorSchema } from './method-schemas.js';
import { NATIVE_METHODS_BY_VERTICAL_COORDINATE } from './methods.js';

describe('contracts', () => {
  it('names a convergence layer\'s no-lift code not-evaluated, and only that', () => {
    expect([[STATUS_NO_LIFT, 'bl-convergence'], [STATUS_NO_LIFT, 'bl-wind-convergence'], [STATUS_NO_LIFT, 'usable-lift-agl'], [STATUS_VALID, 'bl-convergence'],
      [STATUS_UNAVAILABLE, 'bl-convergence'], [STATUS_OUTSIDE, 'bl-convergence']]
      .map(([status, layer]) => sampleStatusName(status as number, layer as LayerId)))
      .toEqual(['not-evaluated', 'not-evaluated', 'no-usable-lift', 'valid', 'unavailable', 'outside-domain']);
    expect(sampleStatusSchema.parse('not-evaluated')).toBe('not-evaluated');
  });

  it('names the star rating\'s no-lift code hazard, and only on the rating', () => {
    expect([sampleStatusName(STATUS_NO_LIFT, 'star-rating'), sampleStatusName(STATUS_NO_LIFT, 'star-rating-reason'),
      sampleStatusName(STATUS_VALID, 'star-rating')]).toEqual(['hazard', 'no-usable-lift', 'valid']);
    expect(sampleStatusSchema.parse('hazard')).toBe('hazard');
  });

  it('parses the star rating method for both vertical coordinates', () => {
    for (const coordinate of ['isobaric', 'model-levels'] as const) {
      const method = methodDescriptorSchema.parse(NATIVE_METHODS_BY_VERTICAL_COORDINATE[coordinate]['star-rating']);
      expect(method.outputs).toEqual(['star-rating', 'star-rating-reason']);
      expect(method.parameters.climb5Score).toBe(5);
    }
  });

  it('uses LSB-first bitsets and output, not halo, for coverage with sampler-matched half-cell tie-breaking', () => {
    const bits = new Uint8Array(2); setBit(bits, 0); setBit(bits, 9);
    expect([...bits]).toEqual([1, 2]); expect(getBit(bits, 9)).toBe(true); setBit(bits, 9, false); expect(getBit(bits, 9)).toBe(false); expect(() => setBit(bits, 16)).toThrow();
    const mask: CoverageMask = { grid: { kind: 'regular-latlon', earthRadiusM: 6371229, width: 2, height: 2, lon0: -180, lat0: 0, dx: 180, dy: -1, wrapLongitude: true }, output: Uint8Array.of(1), halo: Uint8Array.of(2), tiles: Uint8Array.of(5), maxZoom: 1 };
    expect([[0, 180], [0, 0], [66, -180], [0, -90], [-0.5, -180]].map(([lat, lon]) => isCovered(mask, lat!, lon!))).toEqual([true, false, false, true, true]);
    const haloLeft: CoverageMask = { ...mask, output: Uint8Array.of(2), halo: Uint8Array.of(1) };
    expect(isCovered(haloLeft, 0, -90)).toBe(false);
    expect(isTileCovered(mask, 0, 0, 0)).toBe(true); expect(isTileCovered(mask, 1, 1, 0)).toBe(true); expect(expectedTiles(mask, 1)).toEqual([{ z: 1, x: 1, y: 0 }]);
    const unionMask: CoverageMask = { grid: latlon({ width: 33, height: 2, lat0: 1 }), output: new Uint8Array(9), halo: new Uint8Array(9),
      tiles: new Uint8Array(1), maxZoom: 0 };
    for (const index of [0, 31, 32, 65]) setBit(unionMask.output, index);
    for (const index of [1, 31, 64, 71]) setBit(unionMask.halo, index);
    const indices = coverageIndices(unionMask);
    expect([...indices.output]).toEqual([0, 31, 32, 65]);
    expect([...indices.active]).toEqual([0, 1, 31, 32, 64, 65]);
  });
  it('returns specified palette endpoints, no-lift, samples-only rejection, and own-property palette checks', () => {
    expect(paletteColor('usable-lift-msl', null, 1)).toBeNull(); expect(paletteColor('usable-lift-msl', 300, 0)).toBe('#b93b88');
    expect(paletteColor('usable-lift-agl', 7000, 0)).toBe('#003333'); expect(() => paletteColor('precip-rate', 50, 0)).toThrow('no raster palette');
    expect(paletteBinIndex('usable-lift-msl', 7000, STATUS_VALID, 2)).toBe(1);
    expect([paletteBinLabel([0, 300, 600], 2, 0), paletteBinLabel([0, 300, 600], 2, 1), paletteBinLabel([0.1, 0.5], 2, 1)])
      .toEqual(['0–300', '300–600+', '≥ 0.5']);
    expect(['lift', 'rain', 'cloud', 'constructor', 'toString'].map(id => isPaletteId(id))).toEqual([true, true, true, false, false]);
  });
  it('makes no usable lift transparent for both layers regardless of stored terrain and support bits', () => {
    expect(PALETTES.lift.noLiftColor).toBe('#00000000');
    for (const layer of ['usable-lift-msl', 'usable-lift-agl'] as const) {
      for (const support of [0, 4, 8, 16, SUPPORT_MASK]) {
        for (const value of [null, 0, -20, 5500]) expect(paletteColor(layer, value, STATUS_NO_LIFT | support)).toBeNull();
      }
    }
  });
  it('hides zero usable depth without confusing valid zero or negative absolute MSL altitude with no lift', () => {
    expect(([['usable-lift-agl', 0], ['usable-lift-agl', -1], ['usable-lift-agl', 0.01], ['usable-lift-msl', 0], ['usable-lift-msl', -20]] as const)
      .map(([layer, value]) => paletteColor(layer, value, STATUS_VALID))).toEqual([null, null, '#55184d', '#55184d', '#55184d']);
  });
  it('keeps missing and excluded values transparent and independent from physical no lift', () => {
    for (const layer of ['usable-lift-msl', 'usable-lift-agl'] as const) {
      for (const status of [STATUS_UNAVAILABLE, STATUS_OUTSIDE]) expect(paletteColor(layer, 1200, status | SUPPORT_MASK)).toBeNull();
    }
  });
  it('normalizes wrapped map longitudes into [-180, 180]', () => {
    expect([190, -190, 540, -180, 180, 0].map(lon => normalizeLon(lon))).toEqual([-170, 170, 180, -180, 180, 0]);
  });
  it('separates forecast horizon freshness from retention expiry', () => {
    const freshness = computeFreshness({ createdAt: '2026-10-30T06:00:00.000Z', cycle: '2026-10-30T00:00:00.000Z', expiresAt: '2026-11-06T06:00:00.000Z',
      frames: [
        { id: 'f003', validTime: '2026-10-30T03:00:00.000Z', intervalStart: '2026-10-30T00:00:00.000Z', intervalEnd: '2026-10-30T03:00:00.000Z' },
        { id: 'f024', validTime: '2026-10-31T00:00:00.000Z', intervalStart: '2026-10-30T21:00:00.000Z', intervalEnd: '2026-10-31T00:00:00.000Z' }
      ] }, Date.parse('2026-10-31T03:00:00.000Z'));
    expect([freshness.horizonExhausted, freshness.horizonRemainingSeconds, freshness.latestValidTime]).toEqual([true, 0, '2026-10-31T00:00:00.000Z']);
  });
  it('reports the map prefix as the public horizon while retaining later native frames', () => {
    const cycle = '2026-11-06T00:00:00.000Z';
    const frames = [1, 24, 72, 384].map(hour => ({ id: `f${hour}`, validTime: new Date(Date.parse(cycle) + hour * 3600000).toISOString(),
      intervalStart: new Date(Date.parse(cycle) + (hour - 1) * 3600000).toISOString(), intervalEnd: new Date(Date.parse(cycle) + hour * 3600000).toISOString() }));
    const build = { cycle, createdAt: cycle, expiresAt: '2026-11-13T00:00:00.000Z', frames };
    const now = Date.parse(cycle) + 25 * 3600000;
    expect(computeFreshness({ ...build, mapFrameCount: 2 }, now)).toMatchObject({
      latestValidTime: frames[1]!.validTime, horizonRemainingSeconds: 0, horizonExhausted: true
    });
    expect(computeFreshness(build, now)).toMatchObject({ latestValidTime: frames[3]!.validTime, horizonExhausted: false });
  });
  it('validates artifact records dynamically against declared frames × layers', () => {
    const twoFrameManifest = fixtureManifestV5({ layers: ['usable-lift-msl'], frames: [
      { id: 'f003', validTime: '2026-10-30T03:00:00Z', intervalStart: '2026-10-30T00:00:00Z', intervalEnd: '2026-10-30T03:00:00Z' },
      { id: 'f006', validTime: '2026-10-30T06:00:00Z', intervalStart: '2026-10-30T03:00:00Z', intervalEnd: '2026-10-30T06:00:00Z' }
    ] });
    expect(() => validateArtifactRecordsV5(twoFrameManifest)).not.toThrow();
    twoFrameManifest.method.id = 'unrelated-method-v1';
    expect(() => validateArtifactRecordsV5(twoFrameManifest)).toThrow('published descriptor snapshots');
    twoFrameManifest.method.id = 'retained-terrain-column-v0';
    const stored = twoFrameManifest.descriptors.methods[twoFrameManifest.descriptors.layers['usable-lift-msl']!.methodId]!;
    delete twoFrameManifest.descriptors.methods[stored.id];
    stored.id = twoFrameManifest.method.id;
    twoFrameManifest.descriptors.methods[stored.id] = stored;
    for (const layer of ['usable-lift-msl', 'usable-lift-agl'] as const) twoFrameManifest.descriptors.layers[layer].methodId = stored.id;
    expect(() => validateArtifactRecordsV5(twoFrameManifest)).not.toThrow();
  });
  it('requires latest membership and caps retained builds', () => {
    const item = { buildId: 'one', manifestKey: 'key', cycle: '2026-10-30T00:00:00Z', expiresAt: '2026-11-06T00:00:00Z' };
    expect([['one', [item]], ['other', [item]], ['one', Array(257).fill(item)]]
      .map(([latestBuildId, retained]) => modelPointerSchema.safeParse({ version: 1, model: 'gfs', latestBuildId, retained }).success))
      .toEqual([true, false, false]);
  });
});
