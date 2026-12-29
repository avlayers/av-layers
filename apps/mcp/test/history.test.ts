import { expect, it, vi } from 'vitest';
import { ApiError } from '@av/client';
import { historyKeys, historyRuns } from '@av/contracts/history';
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

it('marks unproven days unread with zero manifest calls on truncated lists, and restores controls when complete', async () => {
  // Probe 1: one run at 06:00 local (05:00Z in Zurich) reaching Dec 21 evening, cut short before 08:00 local.
  const morning = run('2026-12-20T05:00:00Z', '2026-12-20T05:00:00Z', 48);
  const truncatedList: KeptRuns = { from: '2026-11-28', complete: false, runs: [{ buildId: morning.buildId, created: morning.created }] };
  expect(daysWithRuns(truncatedList, ['2026-12-20'], zurich, 48)).toBe(0);
  expect(daysWithRuns(truncatedList, ['2026-12-21'], zurich, 48)).toBe(0);
  expect(daysWithRuns(truncatedList, ['2026-12-20', '2026-12-21'], zurich, 48)).toBe(0);
  expect(daysWithRuns(truncatedList, ['2026-12-21'], zurich, 48, 1)).toBe(0);

  const probe1 = client([morning], { list: truncatedList });
  expect(await pastDays(probe1.api, 'icon-ch1', ['2026-12-19', '2026-12-20', '2026-12-21'], zurich, signal)).toEqual({
    keptSince: '2026-12-20',
    days: [{ date: '2026-12-19', kind: 'not_kept' }, { date: '2026-12-20', kind: 'unread' }, { date: '2026-12-21', kind: 'unread' }]
  });
  expect((await pastDays(probe1.api, 'icon-ch1', ['2026-12-20', '2026-12-21'], zurich, signal, 1)).days).toEqual([
    { date: '2026-12-20', kind: 'not_kept' }, { date: '2026-12-21', kind: 'unread' }
  ]);
  expect(probe1.keptRun).not.toHaveBeenCalled();

  // Probe 2: an empty truncated list cannot establish absence.
  const emptyTruncated: KeptRuns = { from: '2026-11-28', complete: false, runs: [] };
  expect(daysWithRuns(emptyTruncated, ['2026-12-20'], zurich, 48)).toBe(0);
  const probe2 = client([], { list: emptyTruncated });
  expect(await pastDays(probe2.api, 'icon-ch1', ['2026-12-20'], zurich, signal)).toEqual({
    keptSince: null, days: [{ date: '2026-12-20', kind: 'unread' }]
  });
  expect(probe2.keptRun).not.toHaveBeenCalled();

  // Restoring completeness yields the working forecast and complete-empty controls.
  const completeList: KeptRuns = { ...truncatedList, complete: true };
  expect(daysWithRuns(completeList, ['2026-12-20', '2026-12-21'], zurich, 48)).toBe(2);
  expect(daysWithRuns(completeList, ['2026-12-21'], zurich, 48, 1)).toBe(1);
  const complete = client([morning], { list: completeList });
  expect((await pastDays(complete.api, 'icon-ch1', ['2026-12-20', '2026-12-21'], zurich, signal)).days).toEqual([
    { date: '2026-12-20', kind: 'kept', build: morning.build }, { date: '2026-12-21', kind: 'kept', build: morning.build }
  ]);
  expect((await pastDays(complete.api, 'icon-ch1', ['2026-12-21'], zurich, signal, 1)).days).toEqual([
    { date: '2026-12-21', kind: 'kept', build: morning.build }
  ]);
  const emptyComplete = client([], { list: { from: '2026-11-28', complete: true, runs: [] } });
  expect(await pastDays(emptyComplete.api, 'icon-ch1', ['2026-12-20'], zurich, signal)).toEqual({
    keptSince: null, days: [{ date: '2026-12-20', kind: 'not_kept' }]
  });
  expect(emptyComplete.keptRun).not.toHaveBeenCalled();
});

it('requires truncated lists to pass the 08:00 local second, including tied build IDs and fractional time zones', async () => {
  // Zurich UTC+1: 08:00:00 local is 07:00:00Z.
  const before = run('2026-12-20T06:59:59Z', '2026-12-20T06:00:00Z', 30);
  const tieBase = run('2026-12-20T07:00:00Z', '2026-12-20T07:00:00Z', 30);
  const tieLowId = '20261220T070000Z-00000000-0000-0000-0000-000000000001';
  const tieHighId = '20261220T070000Z-ffffffff-ffff-ffff-ffff-ffffffffffff';
  const tieLow = { ...tieBase, buildId: tieLowId, build: { ...tieBase.build, manifest: { ...tieBase.build.manifest, buildId: tieLowId } } as unknown as KeptBuild };
  const tieHigh = { ...tieBase, buildId: tieHighId, build: { ...tieBase.build, manifest: { ...tieBase.build.manifest, buildId: tieHighId } } as unknown as KeptBuild };
  const subSecond = { ...tieLow, created: '2026-12-20T07:00:00.500Z' };
  const after = run('2026-12-20T07:00:01Z', '2026-12-20T07:00:00Z', 30);

  for (const last of [before, tieLow, subSecond]) {
    const list: KeptRuns = { from: '2026-11-28', complete: false, runs: [{ buildId: last.buildId, created: last.created }] };
    expect(daysWithRuns(list, ['2026-12-20'], zurich, 30)).toBe(0);
    const { api, keptRun } = client([last, tieHigh], { list });
    expect((await pastDays(api, 'icon-ch1', ['2026-12-20'], zurich, signal)).days).toEqual([{ date: '2026-12-20', kind: 'unread' }]);
    expect(keptRun).not.toHaveBeenCalled();
  }

  // Once a run past 08:00:00 local appears, all tied 08:00:00 IDs are listed and the newest is chosen.
  const pastCutoff: KeptRuns = { from: '2026-11-28', complete: false, runs: [tieLow, tieHigh, after].map(({ buildId, created }) => ({ buildId, created })) };
  expect(daysWithRuns(pastCutoff, ['2026-12-20'], zurich, 30)).toBe(1);
  const { api } = client([tieLow, tieHigh, after], { list: pastCutoff });
  expect((await pastDays(api, 'icon-ch1', ['2026-12-20'], zurich, signal)).days).toEqual([{ date: '2026-12-20', kind: 'kept', build: tieHigh.build }]);

  // Fractional-offset zones: Asia/Kolkata (UTC+5:30 -> 08:00 local is 02:30:00Z) and Pacific/Chatham (UTC+13:45 in Dec -> 08:00 local is Dec 19 18:15:00Z).
  for (const [timeZone, earlyAt, atCutoff, pastAt] of [
    ['Asia/Kolkata', '2026-12-20T01:00:00Z', '2026-12-20T02:30:00Z', '2026-12-20T02:30:01Z'],
    ['Pacific/Chatham', '2026-12-19T16:00:00Z', '2026-12-19T18:15:00Z', '2026-12-19T18:15:01Z']
  ] as const) {
    const early = run(earlyAt, earlyAt, 36), exact = run(atCutoff, earlyAt, 36), next = run(pastAt, earlyAt, 36);
    const blockedList: KeptRuns = { from: '2026-11-28', complete: false, runs: [early, exact].map(({ buildId, created }) => ({ buildId, created })) };
    expect(daysWithRuns(blockedList, ['2026-12-20'], timeZone, 36), timeZone).toBe(0);
    const blocked = client([early, exact], { list: blockedList });
    expect((await pastDays(blocked.api, 'icon-ch1', ['2026-12-20'], timeZone, signal)).days, timeZone).toEqual([{ date: '2026-12-20', kind: 'unread' }]);
    expect(blocked.keptRun).not.toHaveBeenCalled();

    const coveredList: KeptRuns = { from: '2026-11-28', complete: false, runs: [early, next].map(({ buildId, created }) => ({ buildId, created })) };
    expect(daysWithRuns(coveredList, ['2026-12-20'], timeZone, 36), timeZone).toBe(1);
    const covered = client([early, next], { list: coveredList });
    expect((await pastDays(covered.api, 'icon-ch1', ['2026-12-20'], timeZone, signal)).days, timeZone).toEqual([{ date: '2026-12-20', kind: 'kept', build: early.build }]);
  }
});

it('preserves qualifying post-08:00 partials, avoids unproven no_run before 20:00, and checks only the issue cutoff for issued_days_before', async () => {
  // Qualifying noon partial on a truncated list covering past 08:00 local: Dec 20 is kept, Dec 21 is unread with no extra manifest call.
  const noon = run('2026-12-20T11:00:00Z', '2026-12-20T11:00:00Z', 30);
  const noonList: KeptRuns = { from: '2026-11-28', complete: false, runs: [{ buildId: noon.buildId, created: noon.created }] };
  expect(daysWithRuns(noonList, ['2026-12-20', '2026-12-21'], zurich, 30)).toBe(1);
  const held = client([noon], { list: noonList });
  expect((await pastDays(held.api, 'icon-ch1', ['2026-12-20', '2026-12-21'], zurich, signal)).days).toEqual([
    { date: '2026-12-20', kind: 'kept', build: noon.build, hourlyFrom: Date.parse('2026-12-20T11:00:00Z') },
    { date: '2026-12-21', kind: 'unread' }
  ]);
  expect(held.keptRun).toHaveBeenCalledTimes(1);

  // Non-qualifying post-08:00 runs cannot prove no_run while unseen candidates before 20:00 local (19:00Z) may exist.
  const shortNoon = run('2026-12-20T11:00:00Z', '2026-12-20T11:00:00Z', 4);
  const beforeEvening = run('2026-12-20T18:59:59Z', '2026-12-20T18:00:00Z', 1);
  const atEvening = run('2026-12-20T19:00:00Z', '2026-12-20T19:00:00Z', 10);
  for (const runs of [[shortNoon], [shortNoon, beforeEvening]]) {
    const list: KeptRuns = { from: '2026-11-28', complete: false, runs: runs.map(({ buildId, created }) => ({ buildId, created })) };
    expect((await pastDays(client(runs, { list }).api, 'icon-ch1', ['2026-12-20'], zurich, signal)).days).toEqual([{ date: '2026-12-20', kind: 'unread' }]);
  }
  const toEveningList: KeptRuns = { from: '2026-11-28', complete: false, runs: [shortNoon, atEvening].map(({ buildId, created }) => ({ buildId, created })) };
  expect((await pastDays(client([shortNoon, atEvening], { list: toEveningList }).api, 'icon-ch1', ['2026-12-20'], zurich, signal)).days).toEqual([{ date: '2026-12-20', kind: 'no_run' }]);
  expect(daysWithRuns({ from: '2026-11-28', complete: true, runs: [{ buildId: atEvening.buildId, created: atEvening.created }] }, ['2026-12-20'], zurich, 30)).toBe(0);

  // Truncated list covering only the earlier issued_days_before issue day (Dec 19 past 08:00 local, not Dec 20):
  const dec19 = run('2026-12-19T05:00:00Z', '2026-12-19T05:00:00Z', 48);
  const dec19Short = run('2026-12-19T05:00:00Z', '2026-12-19T05:00:00Z', 10);
  const dec19Late = run('2026-12-19T08:00:00Z', '2026-12-19T08:00:00Z', 48);
  const issuedOnly: KeptRuns = { from: '2026-11-28', complete: false, runs: [dec19, dec19Late].map(({ buildId, created }) => ({ buildId, created })) };
  expect(daysWithRuns(issuedOnly, ['2026-12-20'], zurich, 48, 1)).toBe(1);
  expect(daysWithRuns(issuedOnly, ['2026-12-20'], zurich, 48, 0)).toBe(0);
  const issuedClient = client([dec19, dec19Late], { list: issuedOnly });
  expect((await pastDays(issuedClient.api, 'icon-ch1', ['2026-12-20'], zurich, signal, 1)).days).toEqual([{ date: '2026-12-20', kind: 'kept', build: dec19.build }]);
  const ordClient = client([dec19, dec19Late], { list: issuedOnly });
  expect((await pastDays(ordClient.api, 'icon-ch1', ['2026-12-20'], zurich, signal, 0)).days).toEqual([{ date: '2026-12-20', kind: 'unread' }]);
  expect(ordClient.keptRun).not.toHaveBeenCalled();

  // When the earlier issue cutoff is covered and no run reaches the target day, issued_days_before returns no_run without needing coverage through the target day's evening.
  const shortIssued: KeptRuns = { from: '2026-11-28', complete: false, runs: [dec19Short, dec19Late].map(({ buildId, created }) => ({ buildId, created })) };
  expect((await pastDays(client([dec19Short, dec19Late], { list: shortIssued }).api, 'icon-ch1', ['2026-12-20'], zurich, signal, 1)).days).toEqual([{ date: '2026-12-20', kind: 'no_run' }]);
});

it('skips incomplete or withdrawn runs (Fixture 1) so historical selection chooses A without reading D', async () => {
  const a = run('2026-12-20T03:00:00Z', '2026-12-20T03:00:00Z', 30);
  const b = run('2026-12-20T04:00:00Z', '2026-12-20T04:00:00Z', 30);
  const c = run('2026-12-20T05:00:00Z', '2026-12-20T05:00:00Z', 30);
  const d = run('2026-12-20T06:00:00Z', '2026-12-20T06:00:00Z', 30);
  const counter = historyRuns('icon-ch1');
  for (const key of [
    historyKeys('icon-ch1', a.buildId).file, historyKeys('icon-ch1', a.buildId).manifest,
    historyKeys('icon-ch1', b.buildId).file,
    historyKeys('icon-ch1', c.buildId).file, historyKeys('icon-ch1', c.buildId).manifest, historyKeys('icon-ch1', c.buildId).withdrawn,
    historyKeys('icon-ch1', d.buildId).manifest
  ]) counter.add(key);
  const list: KeptRuns = { from: '2026-11-28', complete: true, runs: counter.runs() };
  expect(list.runs).toEqual([{ buildId: a.buildId, created: '2026-12-20T03:00:00.000Z' }]);
  expect(daysWithRuns(list, ['2026-12-20'], zurich, 30)).toBe(1);
  const { api, keptRun } = client([a, b, c, d], { list });
  expect((await pastDays(api, 'icon-ch1', ['2026-12-20'], zurich, signal)).days).toEqual([{ date: '2026-12-20', kind: 'kept', build: a.build }]);
  expect(keptRun.mock.calls.map(([, id]) => id)).toEqual([a.buildId]);
});
