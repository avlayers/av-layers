import { expect, it, vi } from 'vitest';
import { outlookShiftKit, type PinnedBuild } from '@av/client';
import { createPreviousStars } from './previous-stars';

const HOUR = 3_600_000, NOW = Date.parse('2026-12-10T17:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
/** GFS-like: map frames to +72 h (1 h), then 3-hourly to +168 h. */
const HOURS = [...Array.from({ length: 72 }, (_, i) => i + 1), ...Array.from({ length: 32 }, (_, i) => 75 + i * 3)];

function build(id: string, cycle: string, { hash = 'a', retained = [] as string[][] } = {}): PinnedBuild {
  const start = Date.parse(cycle);
  const frames = HOURS.map(hour => ({ id: `f${String(hour).padStart(3, '0')}`, validTime: iso(start + hour * HOUR),
    intervalStart: iso(start + (hour - (hour <= 72 ? 1 : 3)) * HOUR), intervalEnd: iso(start + hour * HOUR) }));
  return { manifest: { model: 'gfs', buildId: id, cycle, frames, mapFrameCount: 72, method: { id: 'm', hash },
    descriptors: { layers: { 'star-rating': { methodId: 'v6' } }, methods: { v6: {} } }, surfaces: [{ kind: 'native', layers: ['star-rating'], coverage: { hash: 'c' } }] },
  retained: retained.map(([buildId, at, expires]) => ({ buildId, cycle: at, expiresAt: expires ?? iso(Date.parse(at!) + 48 * HOUR) })) } as unknown as PinnedBuild;
}

const at = { lat: -26.2, lon: 28 };
const WAS_06 = build('p06', '2026-12-10T06:00:00Z');
const current = (retained: string[][] = [['p06', '2026-12-10T06:00:00Z'], ['p00', '2026-12-10T00:00:00Z']]) => build('n12', '2026-12-10T12:00:00Z', { retained });

function setup(builds: Record<string, PinnedBuild | Error> = { p06: WAS_06 }, series = new Map()) {
  const run = vi.fn(async (_model: string, id: string, _options: object) => { const found = builds[id]; if (!found || found instanceof Error) throw found ?? new Error('404'); return found; });
  const fieldSeries = vi.fn(async (_build: PinnedBuild, request: { frames: string[] }) => ({ frames: request.frames.map(id => ({ id, layers: { 'star-rating': { status: 'valid', value: 2 } } })) }));
  const changed = vi.fn(), state = { online: true, now: NOW };
  const previous = createPreviousStars({ api: { run, fieldSeries } as never, series, changed, now: () => state.now, online: () => state.online });
  return { previous, run, fieldSeries, changed, state };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

it('reads the previous run once, in the background, over the frames past the map only', async () => {
  const t = setup(), now = current(), heard = vi.fn(), stop = t.previous.subscribe(heard);
  expect(t.previous.get(now, at)).toBeUndefined();
  expect(t.previous.get(now, at)).toBeUndefined();
  await settle();
  expect(t.run).toHaveBeenCalledTimes(1);
  expect(t.run.mock.calls[0]).toEqual(['gfs', 'p06', { priority: 'background' }]);
  // The 06Z run's f081-f168 cover the 12Z run's f075-f162, the same intervals.
  const request = t.fieldSeries.mock.calls[0]![1] as unknown as { frames: string[] } & Record<string, unknown>;
  expect(request).toMatchObject({ lat: -26.2, lon: 28, layers: ['star-rating'], priority: 'background' });
  expect([request.frames[0], request.frames.at(-1), request.frames.length]).toEqual(['f081', 'f168', 30]);
  expect(t.changed).toHaveBeenCalledTimes(1);
  expect(heard).toHaveBeenCalledTimes(1);
  const result = t.previous.get(now, at)!;
  expect([result.now, result.build, result.stars.get('f081'), result.kit]).toEqual([now, WAS_06, 2, outlookShiftKit]);
  expect(t.previous.at(now, at)).toBe(result);
  stop();
  t.previous.get(now, { lat: 9, lon: 9 });
  await settle();
  expect(heard).toHaveBeenCalledTimes(1);
});

it('reuses a build the Clock showed and its stars there: no read after Update', async () => {
  const old = build('p06', '2026-12-10T06:00:00Z'), now = current(), at = { lat: 10, lon: 10 };
  const t = setup({}, new Map([[`p06|${at.lat}|${at.lon}`, { stars: new Map([['f081', 3]]) }]]));
  t.previous.get(old, at);
  t.previous.get(now, at);
  await settle();
  expect(t.run).not.toHaveBeenCalledWith('gfs', 'p06', expect.anything());
  expect(t.fieldSeries).not.toHaveBeenCalled();
  expect(t.previous.get(now, at)!.stars.get('f081')).toBe(3);
});

it('takes a comparable build of the same cycle when the later re-run is rated otherwise, and never an older cycle', async () => {
  const later = build('p06b', '2026-12-10T06:00:00Z', { hash: 'b' });
  const retained = [['p06', '2026-12-10T06:00:00Z'], ['p06b', '2026-12-10T06:00:00Z', iso(NOW + 50 * HOUR)], ['p00', '2026-12-10T00:00:00Z']];
  const t = setup({ p06: WAS_06, p06b: later, p00: build('p00', '2026-12-10T00:00:00Z') }), at = { lat: 11, lon: 11 };
  t.previous.get(current(retained), at);
  await settle();
  expect(t.run.mock.calls.map(call => call[1])).toEqual(['p06b', 'p06']);
  expect(t.previous.get(current(retained), at)!.build).toBe(WAS_06);

  const only = setup({ p06b: later, p00: build('p00', '2026-12-10T00:00:00Z') });
  only.previous.get(current(retained.slice(1)), { lat: 1, lon: 1 });
  await settle();
  expect(only.run.mock.calls.map(call => call[1])).toEqual(['p06b']);
  expect(only.previous.get(current(retained.slice(1)), { lat: 1, lon: 1 })).toBeUndefined();
});

it('reads nothing once the previous run expires between the pointer and the read', async () => {
  const t = setup(), now = current([['p06', '2026-12-10T06:00:00Z', iso(NOW + 5 * 60_000)]]);
  t.previous.get(now, { lat: 2, lon: 2 });
  await settle();
  expect(t.run).not.toHaveBeenCalled();
  const late = setup(), soon = current([['p06', '2026-12-10T06:00:00Z', iso(NOW + 20 * 60_000)]]);
  late.run.mockImplementation(async () => { late.state.now += 15 * 60_000; return WAS_06; });
  late.previous.get(soon, { lat: 12, lon: 12 });
  await settle();
  expect(late.fieldSeries).not.toHaveBeenCalled();
  expect(late.changed).toHaveBeenCalledTimes(1);
});

it('waits for the network offline, and reads a failed pair again a minute later, the manifest included', async () => {
  const t = setup({ p06: new Error('503') }), now = current(), here = { lat: 3, lon: 3 };
  t.state.online = false;
  t.previous.get(now, here);
  await settle();
  expect(t.run).not.toHaveBeenCalled();
  t.state.online = true;
  t.previous.get(now, here);
  await settle();
  expect(t.run).toHaveBeenCalledTimes(1);
  expect(t.previous.get(now, here)).toBeUndefined();
  expect(t.previous.at(now, here)).toBeNull();
  // Not before the minute is up at that place; another place reads the failed manifest again at once.
  t.state.now += 59_000;
  t.previous.get(now, here);
  await settle();
  expect(t.run).toHaveBeenCalledTimes(1);
  t.run.mockImplementation(async () => WAS_06);
  t.previous.get(now, { lat: 4, lon: 4 });
  await settle();
  expect([t.run.mock.calls.length, t.previous.get(now, { lat: 4, lon: 4 })?.build]).toEqual([2, WAS_06]);
  t.state.now += 1_000;
  t.previous.get(now, here);
  await settle();
  expect(t.previous.get(now, here)?.build).toBe(WAS_06);
  // A read that found no comparable run is final.
  const none = setup({}), there = { lat: 5, lon: 5 };
  none.previous.get(current([]), there);
  await settle();
  none.state.now += 120_000;
  none.previous.get(current([]), there);
  await settle();
  expect(none.changed).toHaveBeenCalledTimes(1);
});

it('cancels a read for another place, and reads it again when asked', async () => {
  const t = setup(), now = current();
  t.fieldSeries.mockImplementationOnce(async (_build, request) => {
    await settle();
    (request as unknown as { signal: AbortSignal }).signal.throwIfAborted();
    return { frames: [] };
  });
  t.previous.get(now, { lat: 5, lon: 5 });
  await settle();
  t.previous.get(now, { lat: 6, lon: 6 });
  await settle(); await settle();
  expect((t.fieldSeries.mock.calls[0]![1] as unknown as { signal: AbortSignal }).signal.aborted).toBe(true);
  expect(t.changed).toHaveBeenCalledTimes(1);
  t.previous.get(now, { lat: 5, lon: 5 });
  await settle();
  expect(t.previous.get(now, { lat: 5, lon: 5 })?.stars.size).toBe(30);
});
