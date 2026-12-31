import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GeoPoint, PinnedBuild } from '@av/client';
import type { PointHour } from '../features/point/point-session';
import type { StarPaint } from '../features/timeline/timeline-types';
import { Window } from 'happy-dom';
import { createClock } from '../shell/clock';
import { signal } from '@preact/signals';
import { createClockStars, followClockStars } from './clock-stars';

const prior = vi.hoisted(() => ({ get: vi.fn(), cancel: vi.fn(), create: vi.fn() }));
vi.mock('./previous-stars', () => ({ createPreviousStars: (options: unknown) => { prior.create(options); return prior; } }));

const build = (layers = ['star-rating']) => ({ manifest: { buildId: 'b1', layers, frames: [{ id: 'h1' }, { id: 'h2' }] } }) as unknown as PinnedBuild;
const payload = { frames: [{ id: 'h1', layers: { 'star-rating': { status: 'valid', value: 3 } } }, { id: 'h2', layers: { 'star-rating': { status: 'hazard', value: null } } }] };

function setup(start: { build?: PinnedBuild; hours?: readonly PointHour[] | null; point?: GeoPoint } = {}) {
  const state = { resolving: false, pendingModel: null, build: start.build ?? build(), centre: { lat: 46.512, lon: 7.988 } as GeoPoint | null, hours: start.hours ?? null };
  const fieldSeries = vi.fn(async (_build: PinnedBuild, _request: object) => payload), apply = vi.fn<(paint: StarPaint | null) => void>(), controller = new AbortController();
  const stars = createClockStars({
    api: { fieldSeries } as never, forecast: () => state, centre: () => state.centre, pointHours: () => state.hours, point: () => start.point,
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

it.each(['auto', 'gfs'])('settles an empty Clock after %s fails and waits again on retry', model => {
  const host = new Window().document.createElement('div') as unknown as HTMLElement;
  const clock = createClock(host, { onSelect: vi.fn() });
  const controller = new AbortController();
  const pending = { build: null, resolving: model === 'auto', pendingModel: model === 'auto' ? null : 'gfs' as const };
  const forecast = signal(pending);
  const stars = createClockStars({
    api: undefined, forecast: () => forecast.value, centre: () => null, pointHours: () => null,
    palette: () => ({ colors: [], hatch: null }), apply: clock.setStars, signal: controller.signal
  });
  const stop = followClockStars({ forecast, intent: signal({ theme: 'dark' }), point: signal({ open: false }) }, stars);
  const slider = host.querySelector('[role=slider]')!;
  expect(slider.getAttribute('aria-busy')).toBe('true');
  forecast.value = { build: null, resolving: false, pendingModel: null };
  expect(slider.getAttribute('aria-busy')).toBe('false');
  expect(slider.getAttribute('aria-disabled')).toBe('true');
  expect(slider.getAttribute('aria-valuetext')).toBe('No forecast time');
  forecast.value = pending;
  expect(slider.getAttribute('aria-busy')).toBe('true');
  stop();
  controller.abort();
  clock.destroy();
});

it('reads no centre for a build without stars', () => {
  const t = setup({ build: build([]) }), centre = vi.fn(() => ({ lat: 47.2, lon: 8 }));
  Object.defineProperty(t.state, 'centre', { get: centre });
  t.stars.moved(); t.stars.settled();
  expect(centre).not.toHaveBeenCalled();
  expect(last(t.apply)).toBeNull();
});

it('reads the centre once per pan while the lanes wait: later frames cost no layout', async () => {
  const t = setup(), centre = vi.fn(() => ({ lat: 47.2, lon: 8 }));
  Object.defineProperty(t.state, 'centre', { get: centre });
  t.stars.moved();
  const reads = centre.mock.calls.length;
  t.stars.moved(); t.stars.moved();
  expect(centre).toHaveBeenCalledTimes(reads);
  t.stars.settled();
  await vi.advanceTimersByTimeAsync(600);
  expect(last(t.apply)).toMatchObject({ state: 'ready' });
  const settled = centre.mock.calls.length;
  t.stars.moved();
  expect(centre.mock.calls.length).toBeGreaterThan(settled);
});

it('keeps unchecked scores visible', () => {
  const t = setup({ hours: [
    { id: 'h1', validMs: 0, stars: 4, unchecked: true },
    { id: 'h2', validMs: 10_800_000, stars: 3, stepMs: 10_800_000 },
    { id: 'h3', validMs: 21_600_000, stars: 'hazard' }
  ] });
  t.stars.refresh();
  expect(last(t.apply)?.stars.get('h1')).toBe(4);
  t.controller.abort();
});

it('passes the open point\'s storm-risk and wind/gust caution hours on, and reads centre cautions in one bounded request (#1022)', async () => {
  const t = setup({ hours: [{ id: 'h1', validMs: 0, stars: 0.5, storm: true, caution: 'wind-aloft' }, { id: 'h2', validMs: 3_600_000, stars: 3 }] });
  t.stars.refresh();
  expect([...last(t.apply)!.storms!]).toEqual(['h1']);
  expect([...last(t.apply)!.cautions!]).toEqual([['h1', 'wind-aloft']]);
  t.state.hours = [{ id: 'h1', validMs: 0, stars: 2 }];
  t.stars.refresh();
  expect(last(t.apply)?.storms?.size).toBe(0);
  expect(last(t.apply)?.cautions).toBeUndefined();
  t.controller.abort();

  const rrfs = {
    manifest: {
      buildId: 'r1', layers: ['star-rating', 'star-rating-reason'], frames: [{ id: 'h1' }, { id: 'h2' }],
      descriptors: { maxSampleValues: 256, layers: { 'star-rating': { methodId: 'native-star-rating-model-levels-v19' } } }
    }
  } as unknown as PinnedBuild;
  const centre = setup({ build: rrfs });
  centre.fieldSeries.mockResolvedValueOnce({
    frames: [
      { id: 'h1', layers: { 'star-rating': { status: 'valid', value: 0.5 }, 'star-rating-reason': { status: 'valid', value: 6 + (4 << 8) } } },
      { id: 'h2', layers: { 'star-rating': { status: 'valid', value: 3 }, 'star-rating-reason': { status: 'valid', value: 3 } } }
    ]
  } as never);
  centre.stars.settled();
  await vi.advanceTimersByTimeAsync(600);
  expect(centre.fieldSeries).toHaveBeenCalledTimes(1);
  expect(centre.fieldSeries.mock.calls[0]![1]).toMatchObject({ layers: ['star-rating', 'star-rating-reason'] });
  expect([...last(centre.apply)!.cautions!]).toEqual([['h1', 'wind-aloft']]);
  centre.controller.abort();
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

it('drops a delayed old-build response and clears the Clock stars while a point loads or a request fails', async () => {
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

it('asks again on retry only after a failed centre read, and once per failure for a live answer (#2003)', async () => {
  const t = setup();
  let finish!: (value: typeof payload) => void;
  t.fieldSeries.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  t.stars.settled(); await vi.advanceTimersByTimeAsync(600);
  // The first request still runs: no second one.
  t.stars.retry(); await vi.advanceTimersByTimeAsync(600);
  expect(t.fieldSeries).toHaveBeenCalledTimes(1);
  finish(payload); await vi.advanceTimersByTimeAsync(0);
  // Stars shown: no request.
  t.stars.retry(); t.stars.retry(true); await vi.advanceTimersByTimeAsync(600);
  expect(t.fieldSeries).toHaveBeenCalledTimes(1);
  expect(last(t.apply)).toMatchObject({ state: 'ready' });

  t.state.centre = { lat: 47, lon: 8 };
  t.fieldSeries.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'));
  t.stars.settled(); await vi.advanceTimersByTimeAsync(600);
  expect(last(t.apply)).toMatchObject({ state: 'unavailable' });
  t.stars.retry(true);
  expect(last(t.apply)).toMatchObject({ state: 'loading' });
  await vi.advanceTimersByTimeAsync(600);
  expect(t.fieldSeries).toHaveBeenCalledTimes(3);
  // The live answer's retry failed too: later answers ask nothing until the link returns.
  t.stars.retry(true); await vi.advanceTimersByTimeAsync(600);
  expect(t.fieldSeries).toHaveBeenCalledTimes(3);
  // The link's return fails too: the next live answer asks once more.
  t.fieldSeries.mockRejectedValueOnce(new Error('offline'));
  t.stars.retry(); await vi.advanceTimersByTimeAsync(600);
  expect(t.fieldSeries).toHaveBeenCalledTimes(4);
  t.stars.retry(true); await vi.advanceTimersByTimeAsync(600);
  expect(t.fieldSeries).toHaveBeenCalledTimes(5);
  expect(last(t.apply)).toMatchObject({ state: 'ready' });

  // An open card's hours drive the stars: no request.
  t.state.centre = { lat: 48, lon: 8 };
  t.fieldSeries.mockRejectedValueOnce(new Error('offline'));
  t.stars.settled(); await vi.advanceTimersByTimeAsync(600);
  t.state.hours = [];
  t.stars.retry(); await vi.advanceTimersByTimeAsync(600);
  expect(t.fieldSeries).toHaveBeenCalledTimes(6);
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

/** A GFS build with outlook days: frames past the map, and the pointer's retained runs. */
const gfs = (retained: unknown = []) => ({ manifest: { buildId: 'g12', layers: ['star-rating'], mapFrameCount: 1, frames: [{ id: 'h1' }, { id: 't1' }] }, retained }) as unknown as PinnedBuild;
const flush = async () => { for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0); };

it('reads the previous run only for ready stars on a GFS build with outlook days, and paints them on', async () => {
  prior.get.mockReset(); prior.create.mockReset(); prior.cancel.mockReset();
  for (const other of [build(), { ...gfs(), retained: undefined } as unknown as PinnedBuild]) {
    const t = setup({ build: other });
    t.stars.settled(); await vi.advanceTimersByTimeAsync(600); await flush();
  }
  expect(prior.create).not.toHaveBeenCalled();
  const t = setup({ build: gfs() });
  t.stars.settled();
  await flush();
  // Still loading: nothing asked.
  expect(prior.create).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(600); await flush();
  expect(prior.create).toHaveBeenCalledTimes(1);
  expect(prior.get).toHaveBeenCalledWith(t.state.build, { lat: 46.512, lon: 7.988 });
  expect(last(t.apply)).toMatchObject({ state: 'ready', previous: undefined });
  // The read finishes: `changed` paints again with it.
  const previous = { now: t.state.build, build: gfs(), stars: new Map() };
  prior.get.mockReturnValue(previous);
  (prior.create.mock.calls[0]![0] as { changed(): void }).changed();
  expect(last(t.apply)).toMatchObject({ state: 'ready', previous });
  // A pan cancels the read for the old centre; the new one loads first.
  t.state.centre = { lat: 47, lon: 8 };
  t.stars.moved();
  expect(prior.cancel).toHaveBeenCalledTimes(1);
  expect(last(t.apply)).toMatchObject({ state: 'loading', previous: undefined });
  prior.get.mockReset();
});

it('reads the previous run for a GFS build whose map goes on past the hourly map (#1546)', async () => {
  prior.create.mockReset();
  const cycle = '2026-12-10T12:00:00Z', frame = (hour: number) => ({ id: `f${hour}`, validTime: new Date(Date.parse(cycle) + hour * 3_600_000).toISOString() });
  // Every frame on the map, f075 past the hourly 72 h: still outlook days.
  const long = { manifest: { model: 'gfs', cycle, buildId: 'g12', layers: ['star-rating'], mapFrameCount: 2, frames: [frame(72), frame(75)] }, retained: [] } as unknown as PinnedBuild;
  const t = setup({ build: long });
  t.stars.settled(); await vi.advanceTimersByTimeAsync(600); await flush();
  expect(prior.create).toHaveBeenCalledTimes(1);
});

it('reads the previous run at the open point', async () => {
  prior.get.mockReset();
  const point = { lat: -26.2, lon: 28 }, t = setup({ build: gfs(), hours: [{ id: 't1', validMs: 0, stars: 2 }], point });
  t.stars.refresh(); await flush();
  t.stars.refresh();
  expect(prior.get).toHaveBeenLastCalledWith(t.state.build, point);
  // Map moves with a point open keep its read.
  prior.cancel.mockReset();
  t.stars.moved();
  expect(prior.cancel).not.toHaveBeenCalled();
});

it('gives the Windgram the previous run only on GFS with outlook days, and where its marks were read', async () => {
  prior.get.mockReset(); prior.create.mockReset(); prior.cancel.mockReset();
  const other = setup();
  expect(other.stars.previous()).toBeUndefined();
  other.stars.settled(); await vi.advanceTimersByTimeAsync(600); await flush();
  expect([prior.create.mock.calls.length, other.stars.sampled()]).toEqual([0, undefined]);
  const t = setup({ build: gfs() });
  t.stars.settled(); await vi.advanceTimersByTimeAsync(600); await flush();
  expect(await t.stars.previous()).toBe(prior);
  // No mark painted yet: a chip tap opens where `placeNear` picks.
  expect(t.stars.sampled()).toBeUndefined();
  prior.get.mockReturnValue({ now: t.state.build, build: gfs(), stars: new Map() });
  (prior.create.mock.calls[0]![0] as { changed(): void }).changed();
  expect(t.stars.sampled()).toEqual({ lat: 46.512, lon: 7.988 });
  prior.get.mockReset();
});

it('cancels the previous run\'s read on a switch away from GFS, and when the page ends', async () => {
  prior.get.mockReset(); prior.create.mockReset(); prior.cancel.mockReset();
  const t = setup({ build: gfs() });
  t.stars.settled(); await vi.advanceTimersByTimeAsync(600); await flush();
  expect(prior.cancel).not.toHaveBeenCalled();
  t.state.build = build();
  t.stars.settled(); await vi.advanceTimersByTimeAsync(600); await flush();
  expect(prior.cancel).toHaveBeenCalled();
  expect(t.stars.previous()).toBeUndefined();
  prior.cancel.mockReset();
  t.controller.abort();
  expect(prior.cancel).toHaveBeenCalledTimes(1);
});

it('follows the build, the theme and the open place, and never a scrubbed hour', () => {
  const first = build(), forecast = signal({ build: first as PinnedBuild | null, pendingModel: null, resolving: false, selectedFrame: 'h1' }), intent = signal({ theme: 'dark', time: 1 });
  const point = signal({ open: false, hours: null as readonly PointHour[] | null, failed: false, at: 1 });
  const order: string[] = [], stars = { refresh: vi.fn(() => { order.push('refresh'); }), settled: vi.fn(() => { order.push('settled'); }) };
  const stop = followClockStars({ forecast, intent, point }, stars);
  expect(order).toEqual(['refresh', 'settled']);
  // A scrubbed hour replaces all three values, with the same build, theme and place inside.
  forecast.value = { ...forecast.value, selectedFrame: 'h2' }; intent.value = { ...intent.value, time: 2 }; point.value = { ...point.value, at: 2 };
  expect(stars.refresh).toHaveBeenCalledTimes(1);
  intent.value = { ...intent.value, theme: 'light' };
  point.value = { ...point.value, open: true };
  point.value = { ...point.value, hours: [] };
  point.value = { ...point.value, failed: true };
  expect([stars.refresh.mock.calls.length, stars.settled.mock.calls.length]).toEqual([5, 1]);
  forecast.value = { ...forecast.value, build: build() };
  expect([stars.refresh.mock.calls.length, stars.settled.mock.calls.length]).toEqual([6, 2]);
  forecast.value = { ...forecast.value, build: null };
  expect([stars.refresh.mock.calls.length, stars.settled.mock.calls.length]).toEqual([7, 3]);
  stop();
  forecast.value = { ...forecast.value, build: first };
  expect(stars.refresh).toHaveBeenCalledTimes(7);
});
