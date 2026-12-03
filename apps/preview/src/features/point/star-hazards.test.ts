import { afterEach, expect, it, vi } from 'vitest';
import { STAR_FLAG_STORM, STAR_FLAG_WET, type PinnedBuild } from '@av/client';
import { hazardGlyphs, StarHazards } from './star-hazards';

afterEach(() => { vi.useRealTimers(); });

it('gives each hazard its glyph and adds a storm or rain only the hazard does not already show', () => {
  expect(hazardGlyphs('wind-aloft', STAR_FLAG_STORM | STAR_FLAG_WET)).toEqual(['wind-aloft', 'storm']);
  expect(hazardGlyphs('gusts', STAR_FLAG_WET)).toEqual(['gust', 'rain']);
  expect(hazardGlyphs('showers', STAR_FLAG_STORM | STAR_FLAG_WET)).toEqual(['rain']);
  expect(hazardGlyphs('storm-nearby', STAR_FLAG_STORM)).toEqual(['storm']);
  expect(hazardGlyphs(null, 0)).toEqual(['warn']);
  // A rated cell under a coarse hatch names only its flags.
  expect(hazardGlyphs('no-thermals', STAR_FLAG_STORM, false)).toEqual(['storm']);
  expect(hazardGlyphs('no-thermals', 0, false)).toEqual([]);
});

it('asks once the pointer rests on a cell, then answers from the cache', async () => {
  vi.useFakeTimers();
  // Reason code: factor 6 (wind-aloft) with the storm flag above bit 5.
  const samples = vi.fn(async () => ({ points: [{ index: 0, sample: { frames: [{ id: 'f003', layers: {
    'star-rating': { status: 'hazard', value: null }, 'star-rating-reason': { status: 'valid', value: 6 + (STAR_FLAG_STORM << 5) }
  } }] } }] }));
  const changed = vi.fn(), hazards = new StarHazards({ samples } as never, changed);
  const build = { manifest: { buildId: 'b1', layers: ['star-rating', 'star-rating-reason'] } } as unknown as PinnedBuild;
  const cell = (key: string) => ({ build, frame: 'f003', hazardCell: { key, lat: -44, lon: 169 } });
  // A sweep across cells sends nothing.
  expect(hazards.glyphs(cell('1,1'))).toBeNull();
  await vi.advanceTimersByTimeAsync(50);
  expect(hazards.glyphs(cell('2,1'))).toBeNull();
  await vi.advanceTimersByTimeAsync(200);
  expect(samples).toHaveBeenCalledTimes(1);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(hazards.glyphs(cell('2,1'))).toEqual(['wind-aloft', 'storm']);
  expect(samples).toHaveBeenCalledTimes(1);
  expect(hazards.glyphs({ build, frame: 'f003' })).toBeNull();
});
