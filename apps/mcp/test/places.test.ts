import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createMcpHandler } from '@modelcontextprotocol/server';
import type { PointFrame } from '@av/client';
import { fixtureLatest } from '~tests/forecast-fixture';
import { fixturePointFetch, retainedProfileBuild } from '~tests/client-point-fixture';
import { pointForecast } from '../src/forecast.ts';
import { pointPlaces, type PlacesRequest } from '../src/places.ts';
import { catalogue } from '../src/site-catalogue.ts';
import { createServer } from '../src/server.ts';
import { LaunchClient, UpstreamLimitError } from '../src/upstream.ts';

/** The fixture's grid is 28 km: the first two places share a cell, the third does not. */
const build = retainedProfileBuild(), now = Date.parse(build.manifest.createdAt) + 3_600_000, date = '2026-10-30';
const languard = { lat: 46.48928, lon: 9.92083, label: 'Languard' }, field = { lat: 46.49, lon: 9.93, label: 'Field', launch_altitude_msl_m: 1700 }, south = { lat: 45.2, lon: 9 };
const options = { appOrigin: 'https://windmark.app', now: () => now, signal: new AbortController().signal };

/** The forecast API; `fail` answers a request instead of it, and `edit` changes a place's frames. */
function api({ fail = () => null, edit = () => {} }: { fail?: (url: URL) => Response | Error | null; edit?: (frame: PointFrame, lat: number) => void } = {}) {
  const calls: string[] = [], json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  const client = new LaunchClient({ baseUrl: 'https://api.test', now: () => now, fetchImpl: async input => {
    const url = new URL(String(input)), failure = fail(url);
    calls.push(url.pathname);
    if (failure instanceof Error) throw failure;
    if (failure) return failure;
    if (url.pathname.endsWith('/catalog')) return json({ models: [{ model: 'gfs', available: true, cycle: build.manifest.cycle }] });
    if (url.pathname.endsWith('/latest')) return json(fixtureLatest(build.manifest));
    if (!/\/(sample|profile)$/.test(url.pathname)) return json(build.manifest);
    const body = fixturePointFetch(build, url.href) as { frames: PointFrame[] };
    body.frames.forEach(frame => { edit(frame, Number(url.searchParams.get('lat'))); });
    return json(body);
  } });
  return { client, calls };
}
const ask = (request: Partial<PlacesRequest> = {}, setup?: Parameters<typeof api>[0], at = options) => pointPlaces(api(setup).client, { places: [languard, field, south], date, model: 'gfs', ...request }, at);
type Row = { label?: string; unread?: string; launch_wind_direction?: string; days: { same_model_cell_as?: string; model_ground_m?: number; summary: { max_gust_mps: number }; windows: { from: string }[]; hours?: { local_time: string }[] }[] };
const rows = (answer: Awaited<ReturnType<typeof ask>>) => answer.places as unknown as Row[];

beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(readFileSync(new URL(`../../preview/public${new URL(url).pathname}`, import.meta.url))))); });
afterEach(() => { vi.unstubAllGlobals(); });

it('gives each place its own forecast, in the order asked, from one read of the run', async () => {
  const { client, calls } = api({ edit: ({ layers }, lat) => { if (layers['wind-gust-10m'] && lat < 46) layers['wind-gust-10m'].value = 20; } });
  const answer = await pointPlaces(client, { places: [south, languard, field], date, model: 'gfs' }, options), [first, ...rest] = rows(answer);
  expect(rows(answer).map(({ label }) => label)).toEqual([undefined, 'Languard', 'Field']);
  expect(first!.days[0]!.summary.max_gust_mps).toBe(20);
  for (const [index, place] of [languard, field].entries()) {
    const alone = await pointForecast(client, { ...place, date, model: 'gfs', days: 1, detail: 'day' }, options), { same_model_cell_as: _, model_ground_m, ...day } = rest[index]!.days[0]!;
    expect(day).toEqual(alone.days[0]);
    expect(Object.values(alone.runs)[0]).toMatchObject({ model_ground_m });
  }
  expect(Object.values(answer.runs)[0]).not.toHaveProperty('model_ground_m');
  expect(calls.filter(path => path.endsWith('/latest'))).toHaveLength(3);
});

it('starts at most three places and keeps request order after a late failure', async () => {
  const { client } = api(), open = client.pointSeries.bind(client);
  const places = [languard, field, south, { ...south, label: 'Last' }];
  let active = 0, peak = 0;
  vi.spyOn(client, 'pointSeries').mockImplementation((build, place, options) => {
    const loader = open(build, place, options);
    return {
      dispose: () => loader.dispose(),
      load: async (...args) => {
        peak = Math.max(peak, ++active);
        try {
          await new Promise<void>(resolve => setImmediate(resolve));
          if (place.lat === languard.lat) { await new Promise<void>(resolve => setImmediate(resolve)); throw new UpstreamLimitError(); }
          return await loader.load(...args);
        } finally { active--; }
      }
    };
  });
  const result = rows(await pointPlaces(client, { places, date, model: 'gfs' }, options));
  expect(peak).toBe(3);
  expect(result.map(row => row.label)).toEqual(places.map(place => 'label' in place ? place.label : undefined));
  expect(result.map(row => row.unread)).toEqual(['request_limit', undefined, undefined, undefined]);
});

it('keeps concurrent places in order when one read of their shared site tile fails', async () => {
  const at = { ...options, appOrigin: 'https://same-tile.test' };
  await catalogue(at.appOrigin, at.signal);
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
  const upper = { lat: 46.4898, lon: 9.92603, label: 'Upper' }, lower = { lat: 46.4917, lon: 9.92156, label: 'Lower' };
  const answer = await ask({ places: [upper, lower] }, undefined, at);
  expect(answer.places).toMatchObject([
    { label: 'Upper', launch: { name: 'Alp Languard-2550', direction_unread: true }, launch_wind_direction: 'not_checked' },
    { label: 'Lower', launch: { name: 'Alp Languard-2420', wind_directions: { good: ['SW'] } }, launch_wind_direction: 'checked' }
  ]);
  expect(answer.not_assessed).toContain('launch-fit');
});

it('leaves the launch fit unassessed while any place has no known facing', async () => {
  const known = { lat: 46.4917, lon: 9.92156 };
  expect((await ask({ places: [known, { ...known }] })).not_assessed).not.toContain('launch-fit');
  expect((await ask({ places: [known, south] })).not_assessed).toContain('launch-fit');
});

it('reads the hours of the asked local day, far from UTC too', async () => {
  for (const [place, offset] of [[{ lat: -45, lon: 168.7 }, 13], [{ lat: 38.9, lon: -78.5 }, -4]] as const) {
    const { days } = await pointForecast(api().client, { ...place, date, model: 'gfs', days: 1, include_night: true }, options);
    const wanted = build.manifest.frames.map(frame => frame.validTime).filter(time => new Date(Date.parse(time) + offset * 3_600_000).toISOString().startsWith(date));
    expect((days[0] as { hours: { valid_utc: string }[] }).hours.map(hour => hour.valid_utc)).toEqual(wanted);
  }
});

it('adds the rain of the evening before to a day, up to its own sunrise', async () => {
  const { client } = api({ edit: ({ layers }) => { if (layers['precip-rate']) Object.assign(layers['precip-rate'], { status: 'valid', value: 1 }); } });
  const { days } = await pointForecast(client, { lat: -45, lon: 168.7, date: '2026-10-31', model: 'gfs', days: 1 }, options);
  expect(days[0]).toMatchObject({ sunrise: '06:26', rain_before_sunrise: { from: '18:00', to: '06:26', mm: 12.4 } });
});

it('says which places the model cannot tell apart', async () => {
  const [first, second, third] = rows(await ask()).map(({ days }) => days[0]!.same_model_cell_as);
  expect([first, second, third]).toEqual([undefined, 'Languard', undefined]);
  // The nearest cell counts, not the square: 10.05 and 9.95 both read the cell at 10, 10.2 the one at 10.25.
  const at = (lon: number) => ({ lat: 46.5, lon, label: String(lon) }), marks = rows(await ask({ places: [at(10.05), at(10.2), at(9.95)], days: 2 })).map(({ days }) => days.map(day => day.same_model_cell_as));
  expect(marks).toEqual([[undefined, undefined], [undefined, undefined], ['10.05', '10.05']]);
});

it('groups a longitude-wrap tie with column 0 and keeps either side on its nearest cell', async () => {
  const at = (lon: number, label: string) => ({ lat: 10, lon, label });
  const marks = rows(await ask({
    places: [at(179.75, 'col-1439'), at(-180, 'col-0'), at(179.875, 'tie'), at(179.874, 'west-of-tie'), at(179.876, 'east-of-tie')],
    days: 1
  })).map(({ days }) => days[0]!.same_model_cell_as);
  expect(marks).toEqual([undefined, undefined, 'col-0', 'col-1439', 'col-0']);
});

it('holds each place to its own wind, and lists only the asked hours', async () => {
  const [open, turned] = rows(await ask({ places: [south, { ...south, label: 'East dune', wind_from_deg: 45, wind_to_deg: 135 }], detail: 'hours', between: { from: '13:00', to: '15:00' } }));
  expect(open).toMatchObject({ launch_wind_direction: 'not_checked' });
  expect(turned).toMatchObject({ launch_wind_direction: 'your_directions', wind_from_deg: 45, days: [{ windows: [] }] });
  expect(turned!.days[0]!.hours).toMatchObject([{ local_time: '13:00', reasons: expect.arrayContaining(['wind-outside-your-directions']) }, { local_time: '14:00' }]);
});

it('keeps the places it could read, and says why another is missing', async () => {
  const at = (lat: number, failure: () => Response | Error) => ({ fail: (url: URL) => Number(url.searchParams.get('lat')) === lat ? failure() : null });
  expect(rows(await ask({}, at(south.lat, () => new Response('{"title":"broken"}', { status: 400, headers: { 'content-type': 'application/json' } }))))).toMatchObject([{ label: 'Languard', days: [{}] }, { label: 'Field' }, { unread: 'failed' }]);
  expect(rows(await ask({}, at(south.lat, () => new UpstreamLimitError())))[2]).toMatchObject({ unread: 'request_limit' });
  // A failed read of the run is asked for again, for the places not yet started.
  let runs = 0;
  const again = rows(await ask({ places: [languard, field, south, { ...south, label: 'Last' }] }, { fail: url => url.pathname.endsWith('/latest') && runs++ === 0 ? new Response('{"title":"broken"}', { status: 400, headers: { 'content-type': 'application/json' } }) : null }));
  expect(again.map(({ unread }) => unread)).toEqual(['failed', 'failed', 'failed', undefined]);
  let clock = now;
  const late = await ask({ places: [languard, field, south, { ...south, label: 'Last' }] }, undefined, { ...options, now: () => { const at = clock; clock += 5_000; return at; } });
  expect(rows(late).at(-1)).toMatchObject({ unread: 'time' });
  await expect(ask({}, { fail: () => new UpstreamLimitError() })).rejects.toThrow(UpstreamLimitError);
});

it('takes one place or several, never a mix or too many, and answers in its own schema', async () => {
  const { client } = api(), handler = createMcpHandler(() => createServer({ appOrigin: options.appOrigin, now: () => now, gate: async work => ({ value: await work(client) }) }), { responseMode: 'json', maxSubscriptions: 0, keepAliveMs: 0 });
  const call = async (args: object) => (await handler.fetch(new Request('https://mcp.test/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'point', arguments: args } }) }))).text();
  const places = [languard, south], between = { from: '09:00', to: '18:00' };
  for (const [args, said] of [
    [{}, 'or places for 2 to 6'], [{ places, lat: 46, lon: 9 }, 'or places for 2 to 6'], [{ places, limits: { wind_from_deg: 0, wind_to_deg: 90 } }, 'places face different ways'], [{ places, include_night: true }, 'include_night takes one place'],
    [{ places: [...places, ...places, languard], days: 3 }, 'at most 14 place-days'], [{ places, detail: 'hours' }, 'at most 24 hours'], [{ places: [...places, languard], detail: 'hours', between }, 'at most 24 hours'],
    [{ places: [languard, { ...south, wind_from_deg: 90 }] }, 'together'], [{ places: [languard, { ...south, name: 'x' }] }, 'Unknown argument name'], [{ places: [languard, { ...south, label: 'Languard' }] }, 'its own label']
  ] as const) expect(await call(args), said).toContain(said);
  const answer = await call({ places, date, model: 'gfs' });
  expect(answer).not.toContain('"isError":true');
  expect(answer).toContain('Languard');
});

it('never opens a known displaced earlier rain run on multi-place point or explicitly pinned point reads', async () => {
  const cycle = Date.parse(build.manifest.cycle), HOUR = 3_600_000;
  const displacedId = '20261029T120000Z-00000000-0000-0000-0000-000000000000';
  const pinnedId = '20261030T000000Z-00000000-0000-0000-0000-000000000001';
  const calls: string[] = [];
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  const pinnedBuild = JSON.parse(JSON.stringify(build).replaceAll(build.manifest.buildId, pinnedId)) as typeof build;
  const client = new LaunchClient({ baseUrl: 'https://api.test', now: () => now, fetchImpl: async input => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    if (url.pathname.endsWith('/catalog')) return json({ models: [{ model: 'gfs', available: true, cycle: build.manifest.cycle }] });
    if (url.pathname.endsWith('/latest')) {
      const latest = fixtureLatest(build.manifest);
      const [first] = latest.pointer!.retained;
      latest.pointer!.retained = [
        first!,
        { ...first!, buildId: pinnedId, manifestKey: `builds/gfs/${pinnedId}/manifest.json` },
        { ...first!, buildId: displacedId, cycle: new Date(cycle - 12 * HOUR).toISOString(), expiresAt: new Date(cycle + 48 * HOUR).toISOString(), manifestKey: `builds/gfs/${displacedId}/manifest.json` }
      ];
      (latest.pointer as { rolledBackFrom?: string[]; activation?: [number, number] }).rolledBackFrom = [displacedId];
      (latest.pointer as { activation?: [number, number] }).activation = [1, 3];
      return json(latest);
    }
    if (url.pathname.endsWith(`/runs/${pinnedId}`)) return json(pinnedBuild.manifest);
    if (!/\/(sample|profile)$/.test(url.pathname)) return json(build.manifest);
    return json(fixturePointFetch(url.pathname.includes(pinnedId) ? pinnedBuild : build, url.href));
  } });

  const multi = await pointPlaces(client, { places: [languard, south], date, model: 'gfs' }, options);
  expect(multi.places.every(p => !('unread' in p))).toBe(true);
  expect(calls.some(path => path.includes(displacedId))).toBe(false);

  // Explicitly pinned non-withdrawn run still reads and excludes displaced earlier rain runs via full latest pointer.
  calls.length = 0;
  const pinned = await pointForecast(client, { ...languard, date, model: 'gfs', run: pinnedId, days: 1 }, options);
  expect(Object.keys(pinned.runs)).toEqual([pinnedId]);
  expect(calls.some(path => path.includes(displacedId))).toBe(false);
});
