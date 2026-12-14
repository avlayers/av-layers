import { afterEach, expect, it, vi } from 'vitest';
import { assessHour, type PinnedBuild, type StarFactor } from '@av/client';
import { STAR_FLAG_STORM, STAR_FLAG_WET } from '@av/soaring';
import { starHour } from '../../../../../tests/hour-fixture';
import { hazardGlyphs } from './hazard-items';
import { StarHazards } from './star-hazards';

afterEach(() => { vi.useRealTimers(); });

it('gives each hazard its glyph and adds a storm or rain only the hazard does not already show', () => {
  const glyphs = (factor: StarFactor | null, flags: number, hazard = true) => hazardGlyphs(assessHour(starHour(hazard ? 'hazard' : 1, factor, flags), null));
  expect(glyphs('wind-aloft', STAR_FLAG_STORM | STAR_FLAG_WET)).toEqual(['wind-aloft', 'storm']);
  expect(glyphs('gusts', STAR_FLAG_WET)).toEqual(['gust', 'rain']);
  expect(glyphs('showers', STAR_FLAG_STORM | STAR_FLAG_WET)).toEqual(['rain']);
  expect(glyphs('storm-nearby', STAR_FLAG_STORM)).toEqual(['storm']);
  expect(glyphs(null, 0)).toEqual(['warn']);
  // A rated cell under a coarse hatch names only its flags.
  expect(glyphs('no-thermals', STAR_FLAG_STORM, false)).toEqual(['storm']);
  expect(glyphs('no-thermals', 0, false)).toEqual([]);
});

it('asks once the pointer rests on a cell, then answers from the cache', async () => {
  vi.useFakeTimers();
  // Reason code: factor 6 (wind-aloft) with the storm flag above bit 5.
  const samples = vi.fn(async () => ({ points: [{ index: 0, sample: { frames: [{ id: 'f003', layers: {
    'star-rating': { status: 'hazard', value: null }, 'star-rating-reason': { status: 'valid', value: 6 + (STAR_FLAG_STORM << 5) }
  } }] } }] }));
  const changed = vi.fn(), hazards = new StarHazards({ samples } as never, changed, new AbortController().signal);
  const build = { manifest: { buildId: 'b1', descriptors: { layers: {} }, layers: ['star-rating', 'star-rating-reason'] } } as unknown as PinnedBuild;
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

it('asks for the storm level where the build publishes it', async () => {
  vi.useFakeTimers();
  const samples = vi.fn(async () => ({ points: [{ index: 0, sample: { frames: [{ id: 'f003', layers: {
    'star-rating': { status: 'hazard', value: null }, 'star-rating-reason': { status: 'valid', value: 6 + (STAR_FLAG_STORM << 5) }, 'storm-level': { status: 'valid', value: 3 }
  } }] } }] }));
  const hazards = new StarHazards({ samples } as never, () => undefined, new AbortController().signal);
  const build = { manifest: { buildId: 'b2', descriptors: { layers: {} }, layers: ['star-rating', 'star-rating-reason', 'storm-level'] } } as unknown as PinnedBuild;
  const cell = { build, frame: 'f003', hazardCell: { key: '1,1', lat: 28, lon: -81 } };
  hazards.glyphs(cell);
  await vi.advanceTimersByTimeAsync(200);
  expect(samples).toHaveBeenCalledWith(build, expect.objectContaining({ layers: ['star-rating', 'star-rating-reason', 'storm-level'] }));
  expect(hazards.glyphs(cell)).toEqual(['wind-aloft', 'storm']);
});

it('adds the muted unchecked glyph where the storm level is undecided', async () => {
  vi.useFakeTimers();
  const samples = vi.fn(async () => ({ points: [{ index: 0, sample: { frames: [{ id: 'f003', layers: {
    'star-rating': { status: 'hazard', value: null }, 'star-rating-reason': { status: 'valid', value: 6 }, 'storm-level': { status: 'unavailable', value: null }
  } }] } }] }));
  const hazards = new StarHazards({ samples } as never, () => undefined, new AbortController().signal);
  const build = { manifest: { buildId: 'b3', descriptors: { layers: {} }, layers: ['star-rating', 'star-rating-reason', 'storm-level'] } } as unknown as PinnedBuild;
  const cell = { build, frame: 'f003', hazardCell: { key: '1,1', lat: 28, lon: -81 } };
  hazards.glyphs(cell);
  await vi.advanceTimersByTimeAsync(200);
  expect(hazards.glyphs(cell)).toEqual(['wind-aloft', 'unchecked']);
});

it('drops the wait when the pointer leaves the hatch, asks again after a failure and stops on abort', async () => {
  vi.useFakeTimers();
  const samples = vi.fn(async () => { throw new Error('offline'); });
  const changed = vi.fn(), lifecycle = new AbortController(), hazards = new StarHazards({ samples } as never, changed, lifecycle.signal);
  const build = { manifest: { buildId: 'b1', descriptors: { layers: {} }, layers: ['star-rating', 'star-rating-reason'] } } as unknown as PinnedBuild;
  const cell = { build, frame: 'f003', hazardCell: { key: '1,1', lat: -44, lon: 169 } };
  // Across the hatch and off it within the dwell sends nothing.
  hazards.glyphs(cell);
  hazards.glyphs({ build, frame: 'f003' });
  await vi.advanceTimersByTimeAsync(500);
  expect(samples).not.toHaveBeenCalled();
  // A failure is not remembered: the next rest asks again.
  hazards.glyphs(cell);
  await vi.advanceTimersByTimeAsync(500);
  expect(hazards.glyphs(cell)).toBeNull();
  await vi.advanceTimersByTimeAsync(500);
  expect(samples).toHaveBeenCalledTimes(2);
  expect(changed).not.toHaveBeenCalled();
  lifecycle.abort();
  hazards.glyphs(cell);
  await vi.advanceTimersByTimeAsync(500);
  expect(samples).toHaveBeenCalledTimes(2);
});
