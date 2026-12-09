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

it('reads the exact settled centre in the background and reuses only that point', async () => {
  const t = setup();
  t.stars.settled(); t.stars.settled();
  await vi.advanceTimersByTimeAsync(600);
  expect(t.fieldSeries).toHaveBeenCalledTimes(1);
  expect(t.fieldSeries.mock.calls[0]![1]).toMatchObject({ lat: 46.512, lon: 7.988, layers: ['star-rating'], frames: ['h1', 'h2'], priority: 'background' });
  expect(last(t.apply)).toMatchObject({ state: 'ready' });
  expect([...last(t.apply)!.stars]).toEqual([['h1', 3], ['h2', 'hazard']]);
  // Exact point: served from the cache.
  t.state.centre = { lat: 46.512, lon: 7.988 };
  t.stars.settled();
  await vi.advanceTimersByTimeAsync(600);
  expect(t.fieldSeries).toHaveBeenCalledTimes(1);
});

it('clears old ratings as soon as the centre moves and keeps equal palettes stable', async () => {
  const t = setup();
  t.stars.settled();
  await vi.advanceTimersByTimeAsync(600);
  const calls = t.apply.mock.calls.length;
  t.stars.refresh();
  expect(t.apply).toHaveBeenCalledTimes(calls);
  t.state.centre = { lat: 47.2, lon: 8 };
  t.stars.moved(); t.stars.moved(); t.stars.moved();
  expect(t.apply).toHaveBeenCalledTimes(calls + 1);
  expect(last(t.apply)).toMatchObject({ state: 'loading' });
  expect(last(t.apply)!.stars.size).toBe(0);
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
  expect(last(t.apply)).toMatchObject({ state: 'ready' });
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


it('samples adjacent points inside the former rounded cell independently', async () => {
  const t = setup();
  t.stars.settled(); await vi.advanceTimersByTimeAsync(600);
  t.state.centre = { lat: 46.513, lon: 7.988 };
  t.stars.moved(); t.stars.settled();
  await vi.advanceTimersByTimeAsync(600);
  expect(t.fieldSeries).toHaveBeenCalledTimes(2);
  expect(t.fieldSeries.mock.lastCall![1]).toMatchObject(t.state.centre);
});

it('drops a delayed old-build response and clears the rail while a point loads or a request fails', async () => {
  const t = setup();
  let finish!: (value: typeof payload) => void;
  t.fieldSeries.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  t.stars.settled(); await vi.advanceTimersByTimeAsync(600);
  t.state.build = { ...build(), manifest: { ...build().manifest, buildId: 'b2' } };
  t.stars.refresh();
  finish(payload); await vi.advanceTimersByTimeAsync(0);
  expect(last(t.apply)!.stars.size).toBe(0);
  t.state.hours = [];
  t.stars.refresh();
  expect(last(t.apply)).toMatchObject({ state: 'loading' });
  t.state.hours = null;
  t.fieldSeries.mockRejectedValueOnce(new Error('offline'));
  t.stars.refresh(); await vi.advanceTimersByTimeAsync(600);
  expect(last(t.apply)).toMatchObject({ state: 'unavailable' });
  expect(last(t.apply)!.stars.size).toBe(0);
});

it('reads the outlook frames past the map too, and nothing extra for an open point on the day horizon', async () => {
  const outlook = { manifest: { buildId: 'b2', layers: ['star-rating'], mapFrameCount: 1, frames: [{ id: 'h1' }, { id: 'h2' }, { id: 't1' }] } } as unknown as PinnedBuild;
  const t = setup({ build: outlook });
  t.stars.settled();
  await vi.advanceTimersByTimeAsync(600);
  expect(t.fieldSeries.mock.calls[0]![1]).toMatchObject({ frames: ['h1', 'h2', 't1'] });
  // A point on 'day' loaded only its day's hours: the outlook lanes stay empty and nothing else is asked for.
  t.state.hours = [{ id: 'h1', validMs: 0, stars: 2 }];
  t.stars.refresh(); t.stars.settled();
  await vi.advanceTimersByTimeAsync(600);
  expect(t.fieldSeries).toHaveBeenCalledTimes(1);
  expect([...last(t.apply)!.stars]).toEqual([['h1', 2]]);
});
