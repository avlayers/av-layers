import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GeoPoint, PinnedBuild } from '@av/client';
import type { PointHour } from '../features/point/point-session';
import type { StarPaint } from '../features/timeline/timeline-controller';
import { createRailStars } from './rail-stars';

const build = (layers = ['star-rating']) => ({ manifest: { buildId: 'b1', layers, frames: [{ id: 'h1' }, { id: 'h2' }] } }) as unknown as PinnedBuild;
const payload = { frames: [{ id: 'h1', layers: { 'star-rating': { status: 'valid', value: 3 } } }, { id: 'h2', layers: { 'star-rating': { status: 'hazard', value: null } } }] };

function setup(start: { build?: PinnedBuild | null; hours?: readonly PointHour[] | null } = {}) {
  const state = { build: start.build === undefined ? build() : start.build, centre: { lat: 46.512, lon: 7.988 } as GeoPoint | null, hours: start.hours ?? null };
  const fieldSeries = vi.fn(async (_build: PinnedBuild, _request: object) => payload), apply = vi.fn<(paint: StarPaint | null) => void>(), controller = new AbortController();
  const stars = createRailStars({
    api: { fieldSeries } as never, build: () => state.build, centre: () => state.centre, pointHours: () => state.hours,
    // A new array each call, as bandSwatches makes.
    palette: () => ({ colors: ['a', 'b'], hatch: 'h' }), apply, signal: controller.signal
  });
  return { state, fieldSeries, apply, stars, controller };
}
const last = (apply: ReturnType<typeof setup>['apply']) => apply.mock.calls.at(-1)?.[0];

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('reads the settled centre once per 0.05° cell, in the background, and colours from it', async () => {
  const t = setup();
  t.stars.settled(); t.stars.settled();
  await vi.advanceTimersByTimeAsync(600);
  expect(t.fieldSeries).toHaveBeenCalledTimes(1);
  expect(t.fieldSeries.mock.calls[0]![1]).toMatchObject({ lat: 46.5, lon: 8, layers: ['star-rating'], frames: ['h1', 'h2'], priority: 'background' });
  expect(last(t.apply)).toMatchObject({ stale: false });
  expect([...last(t.apply)!.stars]).toEqual([['h1', 3], ['h2', 'hazard']]);
  // Same cell: served from the cache.
  t.state.centre = { lat: 46.49, lon: 8.01 };
  t.stars.settled();
  await vi.advanceTimersByTimeAsync(600);
  expect(t.fieldSeries).toHaveBeenCalledTimes(1);
});

it('fades once when the centre leaves the cell and does not repaint for a rebuilt palette', async () => {
  const t = setup();
  t.stars.settled();
  await vi.advanceTimersByTimeAsync(600);
  const calls = t.apply.mock.calls.length;
  t.stars.refresh();
  expect(t.apply).toHaveBeenCalledTimes(calls);
  t.state.centre = { lat: 47.2, lon: 8 };
  t.stars.moved(); t.stars.moved(); t.stars.moved();
  expect(t.apply).toHaveBeenCalledTimes(calls + 1);
  expect(last(t.apply)).toMatchObject({ stale: true });
});

it('uses the open point instead of the centre, and reads the centre when the point closes', async () => {
  const hours: PointHour[] = [{ id: 'h1', validMs: 0, stars: 1 }];
  const t = setup({ hours });
  t.stars.refresh();
  t.stars.settled();
  await vi.advanceTimersByTimeAsync(600);
  expect(t.fieldSeries).not.toHaveBeenCalled();
  expect([...last(t.apply)!.stars]).toEqual([['h1', 1]]);
  t.state.hours = null;
  t.stars.refresh();
  await vi.advanceTimersByTimeAsync(600);
  expect(t.fieldSeries).toHaveBeenCalledTimes(1);
  expect(last(t.apply)).toMatchObject({ stale: false });
});

it('clears the colours for a build without star ratings', async () => {
  const t = setup();
  t.stars.settled();
  await vi.advanceTimersByTimeAsync(600);
  t.state.build = build(['wstar']);
  t.stars.refresh();
  expect(last(t.apply)).toBeNull();
});

it('asks for nothing more during a long pan, and once when it settles', async () => {
  const t = setup();
  t.stars.settled();
  await vi.advanceTimersByTimeAsync(600);
  t.stars.settled();
  for (let step = 0; step < 50; step++) {
    t.state.centre = { lat: 47 + step * 0.1, lon: 8 };
    t.stars.moved();
    t.stars.refresh();
    await vi.advanceTimersByTimeAsync(100);
  }
  expect(t.fieldSeries).toHaveBeenCalledTimes(1);
  t.stars.settled();
  await vi.advanceTimersByTimeAsync(600);
  expect(t.fieldSeries).toHaveBeenCalledTimes(2);
});
