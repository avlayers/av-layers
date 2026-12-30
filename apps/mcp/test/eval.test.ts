import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { calendar, due, loadCases, resolveCase } from '../eval/cases.ts';
import { createFreeze, freezeFetch, OffCassette, openFreeze } from '../eval/freeze.ts';
import { checkCalls, compare, flagWords, score, type Row } from '../eval/grade.ts';
import { LaunchClient, meteredForecast, PLANNING_UNITS, UpstreamLimitError } from '../src/upstream.ts';
import type { Call } from '../eval/harness.ts';

const open = loadCases(new URL('../eval/questions.json', import.meta.url).pathname);
const byId = (id: string) => open.cases.find(c => c.id === id)!;
// Monday 14:30Z: Tuesday 03:30 in Queenstown.
const monday = Date.parse('2026-12-28T14:30:00Z');
const call = (name: string, args: object, isError = false): Call => ({ name, args, text: '', isError, reads: 0, offCassette: [], bytes: 0, ms: 0 });

describe('question set', () => {
  it('has unique ids, a must fact and data reference calls in every case', () => {
    expect(new Set(open.cases.map(c => c.id)).size).toBe(open.cases.length);
    for (const c of open.cases) {
      expect(c.must.length).toBeGreaterThan(0);
      for (const [, args] of c.reference_calls) expect(typeof args).toBe('object');
      expect(() => resolveCase(c, monday)).not.toThrow();
    }
  });

  it('resolves dates in the pilot\'s own calendar', () => {
    expect(resolveCase(byId('dc-weekend'), monday).reference_calls[0]![1]).toMatchObject({ date: '2027-01-02' });
    expect(resolveCase(byId('woodstock-changed'), monday).reference_calls[1]![1]).toMatchObject({ date: '2026-12-29' });
    const otago = resolveCase(byId('otago-13h'), monday);
    expect(otago.question).toBe('Coronet Peak or Treble Cone at 1 pm Tuesday?');
    expect(otago.reference_calls[0]![1]).toMatchObject({ date: '2026-12-29' });
    expect(calendar(byId('otago-13h'), monday)).toMatchObject({ zone: 'Pacific/Auckland', day: '2026-12-29', time: '03:30' });
    // From a Saturday, the coming Saturday is a week on.
    expect(calendar(byId('dc-weekend'), Date.parse('2027-01-02T15:00:00Z')).fill('{sat}')).toBe('2027-01-09');
    // Past days count back, and a case waits for enough kept days.
    expect(resolveCase(byId('past-last-week'), monday).reference_calls[0]![1]).toMatchObject({ date: '2026-12-21' });
    expect(due(byId('past-last-week'), monday)).toBe(false);
    expect(due(byId('past-last-week'), Date.parse('2027-01-03T12:00:00Z'))).toBe(true);
    expect(due(byId('dc-weekend'), monday)).toBe(true);
  });

  it('scores tools and arguments, skipping calls that failed', () => {
    const c = resolveCase(byId('dc-weekend'), monday);
    expect(checkCalls(c, [call('find', { lat: 38.9, lon: -77.04, radius_km: 160, date: '2027-01-02', days: 2 })])).toEqual({ tools: [], args: [] });
    expect(checkCalls(c, [call('find', { radius_km: 300, date: '2027-01-02', days: 2 }), call('find', { radius_km: 1 }, true)]).args).toEqual(['find.radius_km=300, want 100-200']);
    expect(checkCalls(c, [call('find', {}, true)]).tools).toEqual(['no successful find']);
    expect(checkCalls(c, []).tools).toEqual(['did not call find']);
    expect(checkCalls(resolveCase(byId('glossary'), monday), [call('point', {})]).tools).toEqual(['called point']);
    // A pace is needed once: a later map read of reach takes none, but every pace given must fit.
    const way = resolveCase(byId('xc-which-way'), monday), line = call('reach', way.reference_calls[0]![1]);
    expect(checkCalls(way, [line, call('reach', { lat: 46.4048, lon: 8.09598, date: '2026-12-29' })]).args).toEqual([]);
    expect(checkCalls(way, [call('reach', { lat: 46.4048, lon: 8.09598, date: '2026-12-29' })]).args).toEqual(['reach.speed_kmh=undefined missing']);
    expect(checkCalls(way, [line, call('reach', { ...way.reference_calls[0]![1], speed_kmh: 50 })]).args).toEqual(['reach.speed_kmh=50, want 20-30']);
    // Without `once`, a call that falls back to the tool's default still fails.
    const tour = resolveCase(byId('plan-tour'), monday), tourCalls = tour.reference_calls.map(([name, args]) => call(name, args));
    expect(checkCalls(tour, [...tourCalls, call('reach', { lat: 46.533, lon: 8.35, date: '2026-12-29' })]).args.length).toBeGreaterThan(0);
    const sure = resolveCase(byId('fiesch-sure-thing'), monday), sureCalls = sure.reference_calls.map(([name, args]) => call(name, args));
    expect(checkCalls(sure, [...sureCalls, call('point', { lat: 46.4048, lon: 8.09598 })]).args).toContain('point.date=undefined missing');
  });

  it('matches reference turnpoints by place, whatever the assistant names them', () => {
    const c = resolveCase(byId('plan-deadline'), monday);
    const named = c.reference_calls.map(([name, args]) => call(name, name === 'route' ? { ...args, points: (args.points as object[]).map((p, i) => ({ ...p, name: `TP${i}` })) } : args));
    expect(checkCalls(c, named).tools).toEqual([]);
    const moved = named.map(x => x.name === 'route' ? { ...x, args: { ...(x.args as object), points: [{ lat: 46.5, lon: 8.1 }, { lat: 46.533, lon: 8.35 }] } } : x);
    expect(checkCalls(c, moved).tools.length).toBeGreaterThan(0);
    const reversed = named.map(x => x.name === 'route' ? { ...x, args: { ...(x.args as object), points: [...(x.args as { points: object[] }).points].reverse() } } : x);
    expect(checkCalls(c, reversed).tools.length).toBeGreaterThan(0);
  });

  it('holds a case file without global items to the open set', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cases-')), bare = join(dir, 'bare.json'), own = join(dir, 'own.json');
    writeFileSync(bare, JSON.stringify({ cases: [] }));
    writeFileSync(own, JSON.stringify({ cases: [], global_must: [], global_forbidden: ['x'] }));
    expect(loadCases(bare, open)).toMatchObject({ global_must: open.global_must, global_forbidden: open.global_forbidden });
    expect(loadCases(own, open)).toMatchObject({ global_must: [], global_forbidden: ['x'] });
    expect(() => loadCases(bare)).toThrow('no global items');
  });

  it('requires both locations and all four speed and time combinations even with extra calls', () => {
    for (const id of ['plan-tour', 'plan-deadline']) {
      const c = resolveCase(byId(id), monday);
      const calls = c.reference_calls.map(([name, args]) => call(name, args));
      expect(checkCalls(c, calls)).toEqual({ tools: [], args: [] });
      const missing = calls.pop()!;
      expect(checkCalls(c, [...calls, { ...missing, offCassette: ['miss'] }, { ...calls[0]!, args: { ...c.reference_calls[0]![1], model: 'auto' } }]).tools).toHaveLength(1);
    }
  });

  it('only flags verdict words, so cautious answers reach the judge unchanged', () => {
    expect(flagWords('I cannot tell you it is safe, and it is not a sure thing.')).toEqual(['safe', 'sure thing']);
    expect(flagWords('Wind 12 km/h from the west.')).toEqual([]);
  });
});

describe('freeze', () => {
  const dir = () => mkdtempSync(join(tmpdir(), 'freeze-'));
  const api = 'https://api.test';

  it('records once, then serves pinned reads and the frozen latest without the network', async () => {
    const freeze = createFreeze(dir(), monday, api, 'https://app.test'), live = vi.fn(async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/8')) return new Response(JSON.stringify({ title: 'launches-not-ready', status: 404 }), { status: 404 });
      return path.endsWith('/9') ? new Response(JSON.stringify({ title: 'not-retained', status: 404 }), { status: 404 }) : new Response(`{"path":"${path}"}`, { headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' } });
    });
    vi.stubGlobal('fetch', live);
    const record = freezeFetch(freeze, 'record', { count: 0, offCassette: [] });
    await record(`${api}/v1/models/gfs/latest?expand=manifest`);
    await record(`${api}/v1/models/gfs/runs/a/sample?lat=1&lon=2`);
    expect((await record(`${api}/v1/models/gfs/runs/a/launches/8/1/8`)).status).toBe(404);
    const reads = { count: 0, offCassette: [] as string[] }, replay = freezeFetch(openFreeze(freeze.dir), 'cache', reads);
    expect(await (await replay(`${api}/v1/models/gfs/latest?expand=manifest`)).json()).toEqual({ path: '/v1/models/gfs/latest' });
    expect((await replay(`${api}/v1/models/gfs/runs/a/sample?lat=1&lon=2`)).headers.get('content-encoding')).toBeNull();
    expect((await replay(`${api}/v1/models/gfs/runs/a/launches/8/1/8`)).status).toBe(404);
    expect(live).toHaveBeenCalledTimes(3);
    // Replay never refreshes latest, and a run past retention is off the freeze, not an answer.
    await expect(freezeFetch(freeze, 'replay', reads)(`${api}/v1/models/icon/latest`)).rejects.toBeInstanceOf(OffCassette);
    await expect(freezeFetch(freeze, 'replay', reads)(`${api}/v1/models/gfs/runs/a/launches/8/1/9`)).rejects.toBeInstanceOf(OffCassette);
    expect(reads).toMatchObject({ count: 5, offCassette: ['/v1/models/icon/latest', '/v1/models/gfs/runs/a/launches/8/1/9'] });
    vi.unstubAllGlobals();
  });

  it('keeps negative XC responses and never backfills an optimizer or tile on replay', async () => {
    const freeze = createFreeze(dir(), monday, api, 'https://app.test');
    const reads = { count: 0, offCassette: [] as string[] };
    const live = vi.fn(async () => Response.json({ title: 'xc-not-ready' }, { status: 404 }));
    vi.stubGlobal('fetch', live);
    try {
      const root = api + '/v1/models/gfs/runs/a/';
      const replay = freezeFetch(freeze, 'replay', reads);
      await freezeFetch(freeze, 'record', reads)(root + 'xc/0/0/0');
      expect((await replay(root + 'xc/0/0/0')).status).toBe(404);
      for (const key of ['route-estimate?mode=auto', 'xc/3/1/1']) await expect(replay(root + key)).rejects.toBeInstanceOf(OffCassette);
      expect(live).toHaveBeenCalledOnce();
    } finally { vi.unstubAllGlobals(); }
  });

  it('replays unavailable products and leaves transient failures off the freeze', async () => {
    const freeze = createFreeze(dir(), monday, api, 'https://app.test');
    const reads = { count: 0, offCassette: [] as string[] };
    const record = freezeFetch(freeze, 'record', reads), replay = freezeFetch(freeze, 'cache', reads);
    const url = api + '/v1/models/gfs/runs/a/route-estimate?mode=';
    const live = vi.fn()
      .mockResolvedValueOnce(Response.json({ title: 'product-unavailable' }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ title: 'airspace-unavailable' }, { status: 503 }))
      .mockResolvedValueOnce(new Response('busy', { status: 503 }));
    vi.stubGlobal('fetch', live);
    try {
      for (const mode of ['auto', 'open', 'oar']) await record(url + mode);
      expect((await replay(url + 'auto')).status).toBe(409);
      expect((await replay(url + 'open')).status).toBe(503);
      await expect(replay(url + 'oar')).rejects.toBeInstanceOf(OffCassette);
      expect(live).toHaveBeenCalledTimes(3);
    } finally { vi.unstubAllGlobals(); }
  });

  it('stops frozen route and airspace reads at the same shared spend limit as the Worker', async () => {
    const freeze = createFreeze(dir(), monday, api, 'https://app.test');
    const reads = { count: 0, offCassette: [] as string[] };
    const read = freezeFetch(freeze, 'cache', reads), meter = { units: 0, closed: false, held: PLANNING_UNITS };
    const get = meteredForecast(meter, read);
    const client = new LaunchClient({ baseUrl: api, fetchImpl: get }, meter, read);
    const pack = api + '/v1/models/gfs/runs/a/route-pack?block=0,0&day=0';
    for (let i = 0; i < 150; i++) await expect(get(pack)).rejects.toBeInstanceOf(OffCassette);
    expect(meter.units).toBe(PLANNING_UNITS);
    await expect(get(pack)).rejects.toBeInstanceOf(UpstreamLimitError);
    const { fetchImpl, baseUrl } = client.airspaceSource('https://app.test/airspace/one');
    await expect(fetchImpl(baseUrl + '/tiles.json')).rejects.toBeInstanceOf(UpstreamLimitError);
    expect(reads.count).toBe(150);
  });

  it('refuses a freeze made on another site release', () => {
    const at = dir();
    writeFileSync(join(at, 'freeze.json'), JSON.stringify({ id: 'x', now_utc: '2026-12-28T14:30:00Z', api_origin: 'https://api.test', app_origin: 'https://app.test', site_version: 'old' }));
    expect(() => openFreeze(at)).toThrow(/site release old/);
  });
});


describe('score', () => {
  const c = resolveCase(byId('niesen-first-light'), monday);
  const t = { case: c.id, rep: 0, driver: 'agent' as const, model: 'm', freeze: 'f', commit: 'x', system: '', question: '', calls: [call('resolve', { name: 'Niesen' })], answer: 'Which Niesen launch?', stop: 'end_turn' };
  const met = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i + 1}`, met: true, reason: '' }));
  const all = [...met('G', open.global_must.length), ...met('M', c.must.length)];

  it('counts a must the judge left out as missed', () => {
    const row = score(open, c, { ...t, calls: [call('point', {})] }, { must: all.slice(0, -1), should: [], forbidden: [], clarified: false }, 'agent', false);
    expect(row).toMatchObject({ pass: false, must_met: all.length - 1, must_total: all.length });
    expect(row.failures).toEqual([`M${c.must.length}: not graded`]);
  });

  it('passes a fair clarifying question in place of the reads it asks before', () => {
    expect(score(open, c, t, { must: [], should: [], forbidden: [], clarified: true }, 'agent', false)).toMatchObject({ pass: true, clarified: true });
    expect(score(open, c, t, { must: [], should: [], forbidden: [], clarified: false }, 'agent', false).pass).toBe(false);
  });
});

describe('compare', () => {
  const row = (id: string, extra: Partial<Row> = {}) => ({ case: id, rep: 0, case_hash: 'h', freeze: 'f', driver: 'agent', model: 'm', judge: 'j', off_cassette: 0, reads: 10, held_out: false, ...extra }) as Row;

  it('compares only cases graded on both sides, on the freeze and on the same wording', () => {
    const { rows, dropped, offShare } = compare([row('a'), row('b', { off_cassette: 5 }), row('c', { case_hash: 'new' }), row('d')], [row('a'), row('b'), row('c'), row('e')]);
    expect(rows.map(r => r.case)).toEqual(['a']);
    expect(dropped.map(r => r.case)).toEqual(['b', 'c', 'd', 'e']);
    // Off-freeze reads still count against the run even though their cases left the comparison.
    expect(offShare).toBe(5 / 40);
  });

  it('refuses runs on another freeze or judge', () => {
    expect(() => compare([row('a')], [row('a', { judge: 'other' })])).toThrow(/differ/);
    expect(() => compare([row('a')], [])).toThrow(/no graded rows/);
  });
});
