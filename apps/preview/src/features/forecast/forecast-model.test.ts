import { describe, expect, it } from 'vitest';
import { renderedFrames } from '@av/contracts/publication';
import type { LayerId } from '@av/contracts/layers';
import { fixtureBuild, rasterFreeBuild } from '../../../../../tests/forecast-fixture';
import { activeLayer, committedFrame, drawable, layerOptions, markFieldless, markFieldMissing, markLiftUnsupported, markNumericUnavailable, resumeModelFor, restoredCustomLayer, validatedCustomLayer } from './forecast-model';

describe('committedFrame', () => {
  it('selects the nearest frame and commits its valid time', () => {
    const build = fixtureBuild();
    const frames = renderedFrames(build.manifest);
    const committed = committedFrame(build, frames[1]!.validTime, Date.now());
    expect(committed.id).toBe(frames[1]!.id);
    expect(committed.validTime).toBe(frames[1]!.validTime);
  });

  it('keeps the committed time when a replacement model has a different grid', () => {
    const first = fixtureBuild();
    const committed = committedFrame(first, '2026-10-30T04:40:00.000Z', Date.now());
    expect(committed.validTime).toBe('2026-10-30T06:00:00.000Z');
    const base = first.manifest.frames[0]!;
    const frames = ['04', '05', '06'].map((hour, index) => {
      const validTime = `2026-10-30T${hour}:00:00.000Z`, end = Date.parse(validTime);
      return { ...base, id: `b${index}`, intervalStart: new Date(end - 3_600_000).toISOString(), intervalEnd: validTime, validTime };
    });
    const second = fixtureBuild({ buildId: `20260101T000000Z-${'b'.repeat(36)}`, frames });
    const again = committedFrame(second, committed.validTime, Date.now());
    expect(again.validTime).toBe('2026-10-30T06:00:00.000Z');
  });

  it('falls back to the latest frame at or before now when no time is requested', () => {
    const build = fixtureBuild();
    const frames = renderedFrames(build.manifest);
    const committed = committedFrame(build, null, Date.parse(frames[0]!.validTime) + 1);
    expect(committed.id).toBe(frames[0]!.id);
  });
});

describe('validatedCustomLayer', () => {
  it('preserves a requested layer while discovery is pending', () => {
    expect(validatedCustomLayer(null, 'usable-lift-agl')).toBe('usable-lift-agl');
  });

  it('keeps a layer the resolved build supports', () => {
    const build = fixtureBuild();
    expect(validatedCustomLayer(build, 'usable-lift-agl')).toBe('usable-lift-agl');
  });

  it('clears a layer the resolved build does not support', () => {
    const build = fixtureBuild();
    expect(validatedCustomLayer(build, 'cloud-cover-total')).toBeNull();
  });
});

describe('numeric layers', () => {
  const climbBuild = (mapData: boolean, layers: LayerId[] = ['usable-lift-msl', 'usable-lift-agl', 'precip-rate', 'thermal-velocity', 'cape-jkg']) => {
    const build = fixtureBuild({ layers });
    if (mapData) build.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 };
    return build;
  };

  it('shows Convergence where a build has no all-motion layer, and that layer where it does', () => {
    const before = climbBuild(true, ['usable-lift-msl', 'usable-lift-agl', 'bl-convergence']), after = climbBuild(true, ['usable-lift-msl', 'usable-lift-agl', 'bl-convergence', 'bl-w']);
    expect(validatedCustomLayer(before, 'bl-w')).toBe('bl-convergence');
    expect(validatedCustomLayer(after, 'bl-w')).toBe('bl-w');
    expect(validatedCustomLayer(climbBuild(true), 'bl-w')).toBeNull();
  });

  it('offers a samples-only layer the build can draw from its scalar field', () => {
    const build = climbBuild(true);
    expect(build.templates['thermal-velocity']).toBeUndefined();
    expect(layerOptions(build)).toEqual([{ id: 'lift', label: 'Lift' }, { id: 'thermal-velocity', label: 'Dry climb' }, { id: 'cape-jkg', label: 'CAPE' }]);
    expect(validatedCustomLayer(build, 'thermal-velocity')).toBe('thermal-velocity');
    expect(activeLayer(build, 'agl', 'thermal-velocity')).toBe('thermal-velocity');
    // A published layer without a scalar record or field encoding stays off the map.
    expect(validatedCustomLayer(build, 'sfc-temp-c')).toBeNull();
  });

  it('needs map-data and the published layer', () => {
    for (const build of [climbBuild(false), climbBuild(true, ['usable-lift-msl', 'usable-lift-agl', 'precip-rate'])]) {
      expect(layerOptions(build).map(option => option.id)).toEqual(['lift']);
      expect(validatedCustomLayer(build, 'thermal-velocity')).toBeNull();
      expect(activeLayer(build, 'agl', 'thermal-velocity')).toBe('usable-lift-agl');
    }
  });

  it('stops offering field layers on a build whose map-data proved to have no fields', () => {
    const build = climbBuild(true);
    build.manifest.buildId = 'fieldless-build';
    expect(markFieldless('fieldless-build')).toBe(true);
    expect(markFieldless('fieldless-build')).toBe(false);
    expect(layerOptions(build).map(option => option.id)).toEqual(['lift']);
    expect(validatedCustomLayer(build, 'thermal-velocity')).toBeNull();
  });

  it('stops offering one field on a build whose map-data fields lack it', () => {
    const build = climbBuild(true);
    build.manifest.buildId = 'before-cape';
    expect(markFieldMissing('before-cape', 'cape-jkg')).toBe(true);
    expect(markFieldMissing('before-cape', 'cape-jkg')).toBe(false);
    expect(layerOptions(build).map(option => option.id)).toEqual(['lift', 'thermal-velocity']);
    expect(validatedCustomLayer(build, 'cape-jkg')).toBeNull();
  });
});

describe('Lift without raster tiles', () => {
  it('offers and selects Lift from map-data on a build with no lift tiles, at either reference', () => {
    const build = rasterFreeBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'precip-rate', 'thermal-velocity'] });
    expect(build.templates).toEqual({});
    expect(layerOptions(build)).toEqual([{ id: 'lift', label: 'Lift' }, { id: 'thermal-velocity', label: 'Dry climb' }]);
    expect(activeLayer(build, 'agl', null)).toBe('usable-lift-agl');
    expect(activeLayer(build, 'msl', null)).toBe('usable-lift-msl');
    expect(drawable(build, 'usable-lift-msl')).toBe(true);
  });

  it('falls back to the published lift layer when the preferred one is missing', () => {
    const build = rasterFreeBuild({ layers: ['usable-lift-msl', 'precip-rate'] });
    expect(activeLayer(build, 'agl', null)).toBe('usable-lift-msl');
  });

  it('does not offer Lift without map-data or once its map-data proved unreadable', () => {
    const bare = rasterFreeBuild();
    delete bare.manifest.mapData;
    expect(layerOptions(bare)).toEqual([]);
    expect(activeLayer(bare, 'agl', null)).toBeNull();
    const unreadable = rasterFreeBuild({ buildId: '20261030T000000Z-00000000-0000-4000-8000-0000000000aa' });
    expect(markLiftUnsupported(unreadable.manifest.buildId)).toBe(true);
    expect(markLiftUnsupported(unreadable.manifest.buildId)).toBe(false);
    expect(layerOptions(unreadable)).toEqual([]);
    expect(activeLayer(unreadable, 'msl', null)).toBeNull();
  });

  it('keeps Lift on raster tiles where the build has them, even when its map-data is unreadable', () => {
    const build = fixtureBuild({ buildId: '20261030T000000Z-00000000-0000-4000-8000-0000000000ab', mapData: { sha256: 'a'.repeat(64), bytes: 1 } });
    markLiftUnsupported(build.manifest.buildId);
    expect(activeLayer(build, 'agl', null)).toBe('usable-lift-agl');
  });
});

describe('resumeModelFor', () => {
  it('resumes the interrupted model', () => {
    expect(resumeModelFor('icon-eu', 'auto')).toBe('icon-eu');
  });

  it('resumes an interrupted Auto discovery', () => {
    expect(resumeModelFor(null, 'auto')).toBe('auto');
  });

  it('does not resume an idle explicit model', () => {
    expect(resumeModelFor(null, 'gfs')).toBeNull();
  });
});


describe('restoredCustomLayer', () => {
  it('preserves a layer while a different model is resolving', () => {
    expect(restoredCustomLayer(fixtureBuild(), 'cloud-cover-total', true)).toBe('cloud-cover-total');
  });

  it('clears an unavailable layer on a same-model restore', () => {
    expect(restoredCustomLayer(fixtureBuild(), 'cloud-cover-total', false)).toBeNull();
  });

  it('keeps a supported layer on a same-model restore', () => {
    expect(restoredCustomLayer(fixtureBuild(), 'usable-lift-agl', false)).toBe('usable-lift-agl');
  });
});

// Last: the device flag is page-wide and never resets.
describe('Lift on a device that cannot draw map-data', () => {
  it('is not offered from map-data alone, and stays offered from raster tiles', () => {
    const build = rasterFreeBuild({ buildId: '20261030T000000Z-00000000-0000-4000-8000-0000000000ac' });
    expect(layerOptions(build)).toEqual([{ id: 'lift', label: 'Lift' }]);
    markNumericUnavailable();
    expect(layerOptions(build)).toEqual([]);
    expect(activeLayer(build, 'agl', null)).toBeNull();
    expect(layerOptions(fixtureBuild()).map(option => option.id)).toContain('lift');
    expect(activeLayer(fixtureBuild(), 'agl', null)).toBe('usable-lift-agl');
  });
});
