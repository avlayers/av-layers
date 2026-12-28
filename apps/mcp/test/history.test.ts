import { expect, it, vi } from 'vitest';
import { ApiError } from '@av/client';
import { daysWithRuns, keptList, pastDays as days } from '../src/history.ts';
import type { KeptBuild, KeptRuns, LaunchClient } from '../src/upstream.ts';

const HOUR = 3_600_000, signal = new AbortController().signal;
/** A kept run made at `created`, hourly from `firstHour` (UTC) for `hours` frames, then 3-hourly frames past its map. */
function run(created: string, firstHour: string, hours: number, tail = 0) {
  const id = `${created.replace(/[-:]/g, '').slice(0, 15)}Z-00000000-0000-0000-0000-${created.slice(11, 13)}0000000000`;
  const start = Date.parse(firstHour), frames = [...Array.from({ length: hours }, (_, i) => start + i * HOUR), ...Array.from({ length: tail }, (_, i) => start + (hours + 2 + i * 3) * HOUR)];
  return { buildId: id, created, build: { kept: true, templates: {}, expiresAtMs: Infinity,
    manifest: { model: 'icon-ch1', buildId: id, mapFrameCount: hours, frames: frames.map((ms, i) => ({ id: `f${i}`, validTime: new Date(ms).toISOString() })) } } as unknown as KeptBuild };
}
function client(runs: ReturnType<typeof run>[], options: { list?: KeptRuns | null | Error; failing?: string } = {}) {
  const keptRun = vi.fn(async (_model: string, buildId: string) => {
    if (buildId === options.failing) throw new Error('R2 failed');
    return runs.find(item => item.buildId === buildId)?.build ?? null;
  });
  const keptRuns = vi.fn(async () => {
    if (options.list instanceof Error) throw options.list;
    return options.list === undefined ? { from: '2026-11-28', complete: true, runs: runs.map(({ buildId, created }) => ({ buildId, created })) } : options.list;
  });
  return { api: { keptRuns, keptRun } as unknown as LaunchClient, keptRun };
}
const zurich = 'Europe/Zurich';
const pastDays = async (api: LaunchClient, model: string, dates: readonly string[], timeZone: string, abort: AbortSignal, issued = 0) =>
  days(api, model, await keptList(api, model, abort), dates, timeZone, abort, issued);

// Zurich is UTC+1 in December: 08:00-20:00 local is 07:00-19:00Z.
it('takes the newest run made by 08:00 local that covers the day hourly, and reads each manifest once', async () => {
  const early = run('2026-12-20T03:00:00Z', '2026-12-20T03:00:00Z', 30), dawn = run('2026-12-20T06:50:00Z', '2026-12-20T07:00:00Z', 8), late = run('2026-12-20T09:00:00Z', '2026-12-20T09:00:00Z', 40);
  const { api, keptRun } = client([early, dawn, late]);
  const { keptSince, days } = await pastDays(api, 'icon-ch1', ['2026-12-19', '2026-12-20', '2026-12-20'], zurich, signal);
  expect(keptSince).toBe('2026-12-20');
  expect(days).toEqual([{ date: '2026-12-19', kind: 'not_kept' }, { date: '2026-12-20', kind: 'kept', build: early.build }, { date: '2026-12-20', kind: 'kept', build: early.build }]);
  // `dawn` ends at 14:00 local, so `early` speaks for the day.
  expect(keptRun.mock.calls.map(([, id]) => id)).toEqual([dawn.buildId, early.buildId]);
});

it('falls back to a run made during the day, marked partial from its first hour', async () => {
  const late = run('2026-12-20T09:20:00Z', '2026-12-20T10:00:00Z', 20);
  const { days } = await pastDays(client([late]).api, 'icon-ch1', ['2026-12-20'], zurich, signal);
  expect(days).toEqual([{ date: '2026-12-20', kind: 'kept', build: late.build, hourlyFrom: Date.parse('2026-12-20T10:00:00Z') }]);
});

it('asks for the run issued days before, and counts the tail past the map as not hourly', async () => {
  const friday = run('2026-12-18T05:00:00Z', '2026-12-18T05:00:00Z', 24, 30), saturday = run('2026-12-19T05:00:00Z', '2026-12-19T05:00:00Z', 60);
  const { api } = client([friday, saturday]);
  expect((await pastDays(api, 'icon-ch1', ['2026-12-20'], zurich, signal, 1)).days).toEqual([{ date: '2026-12-20', kind: 'kept', build: saturday.build }]);
  // Friday's run reaches Sunday only 3-hourly: that is what it gave two days before, as an early look.
  expect((await pastDays(api, 'icon-ch1', ['2026-12-20'], zurich, signal, 2)).days).toEqual([{ date: '2026-12-20', kind: 'kept', build: friday.build }]);
  expect((await pastDays(api, 'icon-ch1', ['2026-12-20'], zurich, signal, 3)).days).toEqual([{ date: '2026-12-20', kind: 'not_kept' }]);
});

it('takes the first run made during the day, and leaves days after a list cut short unread', async () => {
  const noon = run('2026-12-20T11:00:00Z', '2026-12-20T11:00:00Z', 20), evening = run('2026-12-20T18:30:00Z', '2026-12-20T18:00:00Z', 20);
  const { api } = client([evening, noon]);
  expect((await pastDays(api, 'icon-ch1', ['2026-12-20'], zurich, signal)).days).toEqual([{ date: '2026-12-20', kind: 'kept', build: noon.build, hourlyFrom: Date.parse('2026-12-20T11:00:00Z') }]);
  const cut = client([noon], { list: { from: '2026-11-28', complete: false, runs: [{ buildId: noon.buildId, created: noon.created }] } });
  expect((await pastDays(cut.api, 'icon-ch1', ['2026-12-20', '2026-12-21'], zurich, signal)).days.map(day => day.kind)).toEqual(['kept', 'unread']);
});

it('stops at three manifests a day, and tells a failed read from a day without a run', async () => {
  const short = ['04', '05', '06'].map(hour => run(`2026-12-20T${hour}:00:00Z`, `2026-12-20T${hour}:00:00Z`, 4)), good = run('2026-12-20T02:00:00Z', '2026-12-20T02:00:00Z', 30);
  const { api, keptRun } = client([good, ...short]);
  expect((await pastDays(api, 'icon-ch1', ['2026-12-20'], zurich, signal)).days).toEqual([{ date: '2026-12-20', kind: 'no_run' }]);
  expect(keptRun).toHaveBeenCalledTimes(3);
  const failing = client([good], { failing: good.buildId });
  expect((await pastDays(failing.api, 'icon-ch1', ['2026-12-20'], zurich, signal)).days).toEqual([{ date: '2026-12-20', kind: 'unread' }]);
});

it('leaves every day unread when the list fails or the API has no history route', async () => {
  for (const list of [null, new ApiError(503, 'publication-unavailable', 'down')]) {
    expect(await pastDays(client([], { list }).api, 'icon-ch1', ['2026-12-20'], zurich, signal)).toEqual({ keptSince: null, days: [{ date: '2026-12-20', kind: 'unread' }] });
  }
  expect((await pastDays(client([]).api, 'icon-ch1', ['2026-12-20'], zurich, signal)).days).toEqual([{ date: '2026-12-20', kind: 'not_kept' }]);
});

it('reads kept runs and tiles from the history routes, and maps a withdrawn run and an API without them', async () => {
  const { LaunchClient } = await import('../src/upstream.ts');
  const problem = (code: string) => new Response(JSON.stringify({ title: code, status: 404 }), { status: 404, headers: { 'content-type': 'application/problem+json' } });
  const answers: Record<string, () => Response> = {};
  const api = new LaunchClient({ baseUrl: 'https://api.internal', fetchImpl: async input => {
    const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
    return (answers[path] ?? (() => problem('not-found')))();
  } });
  expect(await api.keptRuns('gfs', signal)).toBeNull();
  answers['/v1/history/gfs/runs'] = () => Response.json({ model: 'gfs', from: '2026-11-28', complete: true, runs: [{ buildId: 'b', created: '2026-12-20T00:00:00.000Z' }] });
  expect(await api.keptRuns('gfs', signal)).toMatchObject({ runs: [{ buildId: 'b' }] });
  answers['/v1/history/gfs/runs/b'] = () => problem('not-kept');
  expect(await api.keptRun('gfs', 'b', signal)).toBeNull();
  answers['/v1/history/gfs/runs/b/launches/8/1/2'] = () => problem('not-kept');
  const kept = { kept: true, templates: {}, expiresAtMs: Infinity, manifest: { model: 'gfs', buildId: 'b' } } as unknown as KeptBuild;
  const { kept: _, ...pinned } = kept;
  expect(await api.launchTile(pinned, 1, 2, signal)).toBe('not-ready');
  answers['/v1/models/gfs/runs/b/launches/8/1/2'] = () => problem('no-launches');
  expect(await api.launchTile(pinned, 1, 2, signal)).toBe('none');
  expect(await api.launchTile(kept, 1, 2, signal)).toBe('not-kept');
  answers['/v1/history/gfs/runs/b/launches/8/1/2'] = () => problem('no-launches');
  expect(await api.launchTile(kept, 1, 2, signal)).toBe('none');
});

it('counts UTC-hour frames as hourly where the clock is off the hour', async () => {
  for (const [timeZone, date] of [['Asia/Kolkata', '2026-12-20'], ['Asia/Kathmandu', '2026-12-20'], ['Australia/Adelaide', '2026-12-20']] as const) {
    const early = run('2026-12-19T12:00:00Z', '2026-12-19T12:00:00Z', 40), { api } = client([early]);
    expect((await pastDays(api, 'icon-ch1', [date], timeZone, signal)).days, timeZone).toEqual([{ date, kind: 'kept', build: early.build }]);
  }
});

it('counts for the model choice only runs that reach the day, made as early as asked', () => {
  const friday = { buildId: 'f', created: '2026-12-18T05:00:00Z' }, list = { from: '2026-11-28', complete: true, runs: [friday] };
  expect(daysWithRuns(list, ['2026-12-20'], zurich, 120, 2)).toBe(1);
  // A 33-hour model made on Friday does not reach Sunday evening.
  expect(daysWithRuns(list, ['2026-12-20'], zurich, 33, 2)).toBe(0);
  expect(daysWithRuns(list, ['2026-12-20'], zurich, 120, 3)).toBe(0);
});
