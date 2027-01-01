import { afterEach, expect, it, vi } from 'vitest';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { routeSampleValues } from '@av/client';
import { RouteForecast } from '@av/client/route/forecast';
import { routeParams, parseLinkedUnits } from '@av/client/route/link';
import { encodeRoute } from '@av/client/route/model';
import { destinationPoint } from '@av/contracts/geometry';
import type { RouteEstimateResponse } from '@av/contracts/xc-route';
import type { PointFrame } from '@av/client';
import { fixturePointFetch, retainedProfileBuild } from '~tests/client-point-fixture';
import { fixtureBuild, fixtureLatest, fixtureManifestV5 } from '~tests/forecast-fixture';
import { starHour } from '~tests/hour-fixture';
import { createServer } from '../src/server.ts';
import { utcMinute } from '../src/hours.ts';
import { launchAt } from '../src/launches.ts';
import { instant } from '../src/runs.ts';
import { task } from '../src/task.ts';
import { taskInput } from '../src/task-link.ts';
import { readLink as readV2Link } from '../../../packages/state/src/link/read.ts';
import { reach, suggest } from '../src/xc.ts';
import { LaunchClient } from '../src/upstream.ts';

vi.mock('../src/launches.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/launches.ts')>(), launchAt: vi.fn(async () => null)
}));

const build = fixtureBuild({ model: 'gfs' }), { model, buildId, frames } = build.manifest;
const origin = { lat: 46.4048, lon: 8.09598 }, points = [origin, { lat: 46.6, lon: 8.1 }];
const start = frames[3]!.validTime;
const options = { appOrigin: 'https://www.windmark.app', now: () => Date.parse(frames[1]!.validTime), signal: new AbortController().signal };
const units = { system: 'imperial', wind: 'km/h', climb: 'ft/min' } as const;
const estimate: RouteEstimateResponse = {
  version: 1, model, buildId, origin: { ...origin, groundM: 1480 }, polar: 'pg-sport', trimSpeedKmh: 39, localSolarDate: '2026-10-30',
  summary: { maxOpenKm: 22, maxFaiTriangleKm: 0, maxFlatTriangleKm: 0, maxOutAndReturnKm: 0,
    recommendedMode: 'open', bestStartFrame: 'f012', bestBearingDeg: 1, unflyableReason: null },
  routes: [{ mode: 'open', closed: false, distanceKm: 22, xcMultiplier: 1, xcPoints: 21.7, legShares: [1], legSpeedsKmh: [25.25],
    launchDwellSeconds: 300, startFrame: 'f012', startTime: start, arrivalTime: '2026-10-30T12:56:35.000Z', durationMinutes: 57,
    averageSpeedKmh: 23, cruxClearanceM: 300, meanClimbMps: 1.7, robustLate30m: false, domainClipped: true, turnpoints: points }]
};

function client(response: () => Response, calls: URL[] = []) {
  return new LaunchClient({ baseUrl: 'https://api.test', now: options.now, fetchImpl: async input => {
    const url = new URL(String(input));
    calls.push(url);
    if (url.pathname.endsWith('/latest')) return Response.json(fixtureLatest(build.manifest));
    return response();
  } });
}
function clearLine() {
  const clear = { ...routeSampleValues({ layers: {} }), covered: true, hazard: null, liftMslM: 2500, climbMps: 2, windFromDeg: 0, windMps: 0 };
  vi.spyOn(RouteForecast.prototype, 'read').mockImplementation(async (_build, samples) => samples.map(() => clear));
  vi.spyOn(RouteForecast.prototype, 'readIfLoaded').mockReturnValue({ hit: true, value: clear });
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it.each([false, true])('keeps optimizer warnings with each proposal in tool text results (include controlled %s)', async include_controlled => {
  const open = estimate.routes[0]!, triangle = [...points, { lat: 46.5, lon: 8.3 }, origin];
  const circuit = { ...open, closed: true, legShares: [0.34, 0.33, 0.33], legSpeedsKmh: [25, 26, 27], turnpoints: triangle };
  const api = client(() => Response.json({ ...estimate, controlled: include_controlled ? 'include' : undefined, routes: [
    { ...open, windAdvisory: true, dangerAirspace: false },
    { ...circuit, mode: 'fai', dangerAirspace: true },
    { ...circuit, mode: 'flat', windAdvisory: true, dangerAirspace: true },
    { ...open, mode: 'oar', closed: true, legShares: [0.5, 0.5], legSpeedsKmh: [25, 25], turnpoints: [...points, origin] }
  ] }));
  const handler = createMcpHandler(() => createServer({ ...options, gate: async work => ({ value: await work(api) }) }));
  const response = await handler.fetch(new Request('https://mcp.test/mcp', { method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'suggest', arguments: { ...origin, model, start, include_controlled } } }) }));
  const body = await response.text(), { result } = JSON.parse(/^data: (.*)$/m.exec(body)?.[1] ?? body);
  const parsed = JSON.parse(result.content[0].text);
  const tasks = parsed.tasks;
  expect(tasks).toMatchObject([
    { rank: 1, mode: 'open', wind_advisory: true },
    { rank: 2, mode: 'fai', danger_airspace: true },
    { rank: 3, mode: 'flat', wind_advisory: true, danger_airspace: true },
    { rank: 4, mode: 'oar' }
  ]);
  for (const proposal of tasks) {
    expect(proposal.controlled_airspace).toBe(include_controlled ? 'check_clearance' : undefined);
    expect(new URL(proposal.app_url).searchParams.get('routeControlled')).toBe(include_controlled ? '1' : null);
  }
  expect(tasks[0]).not.toHaveProperty('danger_airspace');
  expect(tasks[1]).not.toHaveProperty('wind_advisory');
  expect(tasks[3]).not.toHaveProperty('danger_airspace');
  expect(tasks[3]).not.toHaveProperty('wind_advisory');
  expect(parsed.not_assessed).toContain('airspace');
});

it('carries the clearance check through a pickup link, fresh pace and fixed-hour briefing', async () => {
  const calls: URL[] = [], api = client(() => Response.json({ ...estimate, controlled: 'include' }), calls);
  const answer = await suggest(api, { ...origin, start, model, include_controlled: true }, options);
  expect(calls.find(u => u.pathname.endsWith('/route-estimate'))?.searchParams.get('controlled')).toBe('include');
  if (!('tasks' in answer)) throw new Error('missing tasks');
  const url = answer.tasks[0]!.app_url;
  clearLine();
  const picked = await task(api, { url, pickup: true }, options);
  if (!('pickup' in picked) || !picked.pickup || !('driver_url' in picked.pickup)) throw new Error('missing driver link');
  const driver = picked.pickup.driver_url!;
  expect(taskInput({ url: driver }, options.appOrigin)).toMatchObject({ routeControlled: true });
  for (const result of [picked, await task(api, { url, speed_kmh: 31, speed_basis: 'ground' }, options),
    await task(api, { url, fixed_hour: true }, options)]) {
    expect(result).toMatchObject({ controlled_airspace: 'check_clearance', app_url: expect.stringContaining('routeControlled=1') });
  }
  expect(() => taskInput({ url: url.replace('routeControlled=1', 'routeControlled=0') }, options.appOrigin)).toThrow('complete');
});

it('hands an actual optimizer departure and scheduled ground speeds to the planner, retaining mixed units', async () => {
  const calls: URL[] = [], api = client(() => Response.json(estimate), calls);
  const answer = await suggest(api, { ...origin, start: '2026-10-30T12:30', model, units }, options);
  expect(answer).toMatchObject({ kind: 'proposals', tasks: [{
    start_utc: utcMinute(Date.parse(start)), start_local: '2026-10-30T13:00',
    arrival_utc: '2026-10-30T12:56Z', arrival_local: '2026-10-30T13:56',
    robust_late_30m: false, domain_clipped: true
  }] });
  expect(calls.filter(u => u.pathname.endsWith('/route-estimate')).map(u => u.searchParams.get('time'))).toEqual(['2026-10-30T11:30:00.000Z']);
  if (!('tasks' in answer)) throw new Error('missing tasks');
  const url = answer.tasks[0]!.app_url, params = new URL(url).searchParams;
  expect(calls.find(u => u.pathname.endsWith('/route-estimate'))?.searchParams.has('controlled')).toBe(false);
  expect(params.has('routeControlled')).toBe(false);
  expect(routeParams(params)).toMatchObject({ routeLegSpeeds: [25.25], routeAt: start, routeLaunchDwellS: 300 });
  expect(parseLinkedUnits(params)).toEqual({ system: 'imperial', wind: 'km/h' });
  expect(taskInput({ url }, options.appOrigin)).toMatchObject({ model, run: buildId, points, speed_basis: 'ground' });
  expect(() => taskInput({ url, start }, options.appOrigin)).toThrow('fresh calculation');
  clearLine();
  const result = await task(api, { url, detail: 'legs', land_by: '2026-10-30T14:00' }, options);
  expect(result).toMatchObject({ supported: true, timing_basis: 'ground_schedule', land_by_margin_min: 3, geometry: { kind: 'open' } });
  if (!('turnpoints' in result)) throw new Error('missing turnpoints');
  expect(result.turnpoints[0]?.app_url).toContain('t=' + encodeURIComponent(start));
  expect(result).toHaveProperty('pickup', undefined);
  for (const speed_kmh of [30, 55]) for (const minute of ['00', '45']) {
    const departure = '2026-10-30T12:' + minute + 'Z';
    const fresh = await task(api, { url, start: departure, speed_kmh, speed_basis: 'ground', land_by: '2026-10-30T14:00Z' }, options);
    expect(fresh).toMatchObject({ speed_kmh, timing_basis: 'ground', start_utc: departure });
    expect(fresh).not.toHaveProperty('schedule_source', 'link');
  }
  const picked = await task(api, { url, pickup: true }, options);
  expect(picked).toMatchObject({ pickup: { available: true, driver_forecast: 'latest', directions_url: expect.stringContaining('46.6,8.1') } });
  if (!('pickup' in picked) || !picked.pickup || !('driver_url' in picked.pickup)) throw new Error('missing driver link');
  const driver = new URL(picked.pickup.driver_url!);
  expect(driver.searchParams.has('run')).toBe(false);
  expect(taskInput({ url: driver.href }, options.appOrigin)).toMatchObject({ legSpeeds: [25.25], dwellS: 300 });
  /* v2's driver page shows the arrival of this answer, not one of its own */
  expect(readV2Link(driver.search).route?.arrival).toBe(Date.parse(picked.pickup.arrival_utc));
});

it('skips the optimizer when the only frame on the next civil day precedes the solar day', async () => {
  const calls: URL[] = [];
  const api = client(() => Response.json(estimate), calls);
  expect(await suggest(api, { ...origin, model, date: '2026-10-31' }, options)).toMatchObject({ kind: 'not_mapped' });
  expect(calls.map(url => url.pathname)).toEqual([expect.stringMatching(/latest$/)]);
});

it('uses the first eligible frame when a partial solar day ends before noon', async () => {
  const calls: URL[] = [], place = { lat: 0, lon: 125 };
  const api = client(() => Response.json({ ...estimate, localSolarDate: '2026-10-31', origin: { ...place, groundM: 0 },
    routes: [], summary: { ...estimate.summary, unflyableReason: 'no-daylight', recommendedMode: null, bestStartFrame: null, bestBearingDeg: null } }), calls);
  expect(await suggest(api, { ...place, model, date: '2026-10-31' }, options)).toMatchObject({ kind: 'no_task' });
  expect(calls.at(-1)?.searchParams.get('time')).toBe('f021');
});

it('uses a matching launch height for the optimizer and preserves attribution', async () => {
  const calls: URL[] = [];
  vi.mocked(launchAt).mockResolvedValueOnce({ launch: { name: 'Fiesch', altitude: 2160, restriction: 'unspecified' } } as Awaited<ReturnType<typeof launchAt>>);
  const api = client(() => Response.json({ ...estimate, origin: { ...estimate.origin, groundM: 2160 } }), calls);
  const answer = await suggest(api, { ...origin, start, model }, options);
  expect(calls.at(-1)?.searchParams.get('ground')).toBe('2160');
  expect(answer).toMatchObject({ launch_height: 'catalogue', optimizer_ground_msl_m: 2160, launch: { restriction: 'unspecified', attribution: expect.stringContaining('ParaglidingEarth') } });
  expect(answer).not.toHaveProperty('launch_altitude_msl_m');
});

it('accepts a clamped launch height from the optimizer and reports the sent height (#2037)', async () => {
  const clamped = client(() => Response.json({ ...estimate, origin: { ...estimate.origin, groundM: 923 } }));
  const given = await suggest(clamped, { ...origin, start, model, launch_altitude_msl_m: 560 }, options);
  expect(given).toMatchObject({
    kind: 'proposals',
    launch_height: 'given',
    optimizer_ground_msl_m: 923,
    launch_altitude_msl_m: 560,
    tasks: [expect.objectContaining({ mode: 'open' })]
  });

  vi.mocked(launchAt).mockResolvedValueOnce({ launch: { name: 'Interlaken', altitude: 560 } } as Awaited<ReturnType<typeof launchAt>>);
  const catalogue = await suggest(clamped, { ...origin, start, model }, options);
  expect(catalogue).toMatchObject({
    kind: 'proposals',
    launch_height: 'catalogue',
    optimizer_ground_msl_m: 923,
    launch_altitude_msl_m: 560,
    tasks: [expect.objectContaining({ mode: 'open' })]
  });

  const equal = await suggest(clamped, { ...origin, start, model, launch_altitude_msl_m: 923 }, options);
  expect(equal).toMatchObject({ kind: 'proposals', launch_height: 'given', optimizer_ground_msl_m: 923 });
  expect(equal).not.toHaveProperty('launch_altitude_msl_m');

  const modelGround = await suggest(clamped, { ...origin, start, model }, options);
  expect(modelGround).toMatchObject({ kind: 'proposals', launch_height: 'model_ground', optimizer_ground_msl_m: 923 });
  expect(modelGround).not.toHaveProperty('launch_altitude_msl_m');
});

it('uses the rain interval containing pickup while keeping instantaneous gusts on the snapshot', async () => {
  const run = retainedProfileBuild();
  run.manifest.mapData = fixtureManifestV5().mapData;
  const api = new LaunchClient({ baseUrl: 'https://api.test', now: options.now, fetchImpl: async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/latest')) return Response.json(fixtureLatest(run.manifest));
    const data = fixturePointFetch(run, url.href) as { frames: PointFrame[] };
    for (const f of data.frames) {
      const rain = f.layers['precip-rate'];
      if (rain) Object.assign(rain, { value: f.id === 'f013' ? 1.5 : 0 });
      const gust = f.layers['wind-gust-10m'];
      if (gust) Object.assign(gust, { value: f.id === 'f013' ? 1 : 11 });
    }
    return Response.json(data);
  } });
  clearLine();
  const answer = await task(api, { model, points: [origin, { ...origin, lat: 46.46 }], start, speed_kmh: 25, speed_basis: 'ground', pickup: true }, options);
  expect(answer).toMatchObject({ pickup: { available: true, weather: { valid_utc: start, rain_mm_h: 1.5,
    rain_valid_utc: '2026-10-30T13:00:00.000Z', gust_valid_utc: start, wind_10m: { gust_mps: 11 } } } });
});

it.each([
  [1, 11, ['gusts'], [], []],
  [11, 1, [], [], []],
  [1, 16, [], ['gusts'], []],
  [16, 1, [], [], []],
  [null, 11, ['gusts'], [], []],
  [11, null, [], [], ['gust']],
  [11, undefined, [], [], ['rain', 'gust']]
] as const)('uses the pickup interval for gusts and checks (%s → %s m/s)', async (before, after, cautions, hazards, missing_checks) => {
  const run = fixtureBuild({ model: 'icon-eu', frames: retainedProfileBuild().manifest.frames.slice(0, 20) });
  const api = client(() => { throw new Error('unexpected fetch'); });
  vi.spyOn(api, 'latest').mockResolvedValue(run);
  const rows = run.manifest.frames.slice(11, after === undefined ? 12 : 13).map((f, i) => ({
    ...starHour(4, 'climb', 0, { 'wind-gust-10m': i ? after ?? null : before, 'precip-rate': 0, 'storm-level': 0, 'cape-jkg': 100 }), ...f
  }));
  vi.spyOn(api, 'pointSeries').mockReturnValue({ load: async () => ({ frames: rows, layers: [] }), dispose() {} });
  clearLine();
  const answer = await task(api, { model: run.manifest.model, points: [origin, { ...origin, lat: 46.46 }],
    start, speed_kmh: 25, speed_basis: 'ground', pickup: true }, options);
  expect(answer).toMatchObject({ pickup: { available: true, weather: {
    valid_utc: start, gust_valid_utc: rows[1]?.validTime, wind_10m: { gust_mps: after }, cautions, hazards, missing_checks
  } } });
});

it('rejects schedule, day and launch mismatches, and never retries a cold optimizer failure', async () => {
  for (const wrong of [{ localSolarDate: '2026-10-31' }, { origin: { ...estimate.origin, lon: 9 } },
    { routes: [{ ...estimate.routes[0], legSpeedsKmh: [] }] }]) {
    await expect(suggest(client(() => Response.json({ ...estimate, ...wrong })), { ...origin, model, start }, options)).rejects.toThrow();
  }
  const calls: URL[] = [];
  await expect(suggest(client(() => Response.json({ title: 'busy' }, { status: 503 }), calls), { ...origin, model, start }, options)).rejects.toThrow();
  expect(calls).toHaveLength(2);
  const none = { ...estimate, summary: { ...estimate.summary, unflyableReason: 'hazard', recommendedMode: null, bestBearingDeg: null, bestStartFrame: null }, routes: [] };
  expect(await suggest(client(() => Response.json(none)), { ...origin, model, start }, options)).toMatchObject({ kind: 'no_task', reason: 'hazard' });
  const cut = { ...none, summary: { ...none.summary, forecastEndsAt: '2026-10-30T12:00:00.000Z' } };
  const ends = await suggest(client(() => Response.json(cut)), { ...origin, model, start }, options);
  expect(ends).toMatchObject({ kind: 'no_task', forecast_ends_utc: '2026-10-30T12:00Z', forecast_ends_local: '2026-10-30T13:00' });
});

it('keeps a negative XC result and the exact frame, and refuses a withdrawn run before any tile read', async () => {
  const api = client(() => Response.json({ title: 'xc-not-ready' }, { status: 404 }));
  const result = await reach(api, { ...origin, model, start, wing: 'hang-glider', shape: 'triangle' }, options);
  expect(result).toMatchObject({ map: { status: 'not_ready' }, valid_utc: start, run: buildId });
  if (!('app_url' in result)) throw new Error('missing link');
  expect(Object.fromEntries(new URL(result.app_url).searchParams)).toMatchObject({ t: start, run: buildId, xc: '1', xcWing: 'hang-glider', xcShape: 'triangle', xcWin: 'hour' });
  const run = buildId.slice(0, -1) + '1';
  api.rollbacks.observe({ model, latestBuildId: buildId, rolledBackFrom: [run] }, options.now());
  await expect(reach(api, { ...origin, model, run, start }, options)).rejects.toThrow('withdrawn');
});

it.each([[20, 35.2], [35, 36], [36, 36], [45, 45]])('reports solver speed %i separately from actual trim', async (speed, trim) => {
  const data = { ...estimate, polar: trim === 36 ? 'pg-club' : undefined, trimSpeedKmh: trim };
  const result = await suggest(client(() => Response.json(data)), { ...origin, start, model, solver_speed_kmh: speed }, options);
  expect(result).toMatchObject({ solver_speed_kmh: speed, trim_kmh: trim });
});

it('uses the optimizer longitude at the date line, including five-decimal client rounding', async () => {
  const request = { ...origin, lon: 179.99999, start, model };
  const response = { ...estimate, localSolarDate: '2026-10-29', origin: { ...estimate.origin, lon: -180 },
    routes: [], summary: { ...estimate.summary, unflyableReason: 'no-daylight', recommendedMode: null, bestStartFrame: null, bestBearingDeg: null } };
  expect(await suggest(client(() => Response.json(response)), request, options)).toMatchObject({ kind: 'no_task', solar_date: '2026-10-29' });
});

it('accepts 5-turnpoint ridge-baseline closed FAI triangles with either 4-leg or legacy 3-side legShares across rolling deploys', async () => {
  const ridgeTps = [
    origin,
    { lat: 46.4048, lon: 8.215 },
    { lat: 46.555, lon: 8.096 },
    { lat: 46.4048, lon: 7.977 },
    origin
  ];
  for (const legShares of [[0.17, 0.33, 0.33, 0.17], [0.34, 0.33, 0.33]]) {
    const res: RouteEstimateResponse = {
      ...estimate,
      summary: { ...estimate.summary, maxFaiTriangleKm: 56, recommendedMode: 'fai' },
      routes: [{
        ...estimate.routes[0]!,
        mode: 'fai',
        closed: true,
        distanceKm: 56,
        xcMultiplier: 1.6,
        xcPoints: 89.6,
        legShares,
        legSpeedsKmh: [24, 27, 25, 23],
        turnpoints: ridgeTps
      }]
    };
    const answer = await suggest(client(() => Response.json(res)), { ...origin, start, model }, options);
    expect(answer).toMatchObject({ kind: 'proposals', tasks: [{ mode: 'fai', distance_km: 56 }] });
  }
});

it('handles DST gaps, repeated hours, half-hour offsets and the date line', () => {
  for (const time of ['2026-03-08T02:30', '2026-11-01T01:30']) expect(() => instant(time, 'America/New_York')).toThrow('offset');
  expect(instant('2026-11-01T01:30-04:00', 'America/New_York')).toBe(Date.parse('2026-11-01T05:30Z'));
  expect(instant('2026-01-01T09:00', 'Australia/Darwin')).toBe(Date.parse('2025-12-31T23:30Z'));
  const line = [{ lat: 0, lon: 179.9 }, { lat: 0, lon: -179.9 }];
  const link = new URL(options.appOrigin);
  link.searchParams.set('route', encodeRoute(line));
  const read = (url: string) => taskInput({ url, start, speed_kmh: 25, speed_basis: 'ground' }, options.appOrigin);
  expect(read(link.href).points).toEqual(line);
  expect(() => read(link.href.replace('www.windmark.app', 'foreign.test'))).toThrow();
  expect(() => read(link.href + '&routeLegs=10')).toThrow();
  expect(() => read(link.href + '&route=x')).toThrow();
  expect(() => read(link.href + '&routeAt=2026-02-30T12:00Z')).toThrow();
  expect(() => taskInput({ start, points: [origin, { ...origin, lat: origin.lat + 0.000001 }] }, options.appOrigin)).toThrow('distinct');
});

it('maps unflyableDetail to snake_case fields on no_task and rejects populated routes carrying unflyableDetail (#1803)', async () => {
  const emptySummary = { ...estimate.summary, recommendedMode: null, bestStartFrame: null, bestBearingDeg: null };
  for (const [unflyableDetail, expected] of [
    [{ cause: 'airspace-ceiling', scope: 'start', ceilingM: 1981, ceilingDatum: 'MSL' }, { cause: 'airspace-ceiling', scope: 'start', ceiling_msl_m: 1981 }],
    [{ cause: 'airspace-ceiling', scope: 'start', ceilingM: 152, ceilingDatum: 'AGL' }, { cause: 'airspace-ceiling', scope: 'start', ceiling_agl_m: 152 }],
    [{ cause: 'airspace-ceiling', scope: 'start', flightLevel: 75 }, { cause: 'airspace-ceiling', scope: 'start', flight_level: 75 }],
    [{ cause: 'gusts', scope: 'start', windKmh: 62, validTime: '2026-10-30T13:00:00.000Z' }, { cause: 'gusts', scope: 'start', wind_kmh: 62, valid_utc: '2026-10-30T13:00:00.000Z', valid_local: '14:00' }]
  ] as const) {
    const res = { ...estimate, routes: [], summary: { ...emptySummary, unflyableReason: 'hazard' as const, unflyableDetail } };
    const answer = await suggest(client(() => Response.json(res)), { ...origin, model, start }, options);
    expect(answer).toMatchObject({ kind: 'no_task', reason: 'hazard', detail: expected });
  }
  const withoutDetail = { ...estimate, routes: [], summary: { ...emptySummary, unflyableReason: 'no-lift' as const } };
  const legacy = await suggest(client(() => Response.json(withoutDetail)), { ...origin, model, start }, options);
  expect(legacy).toMatchObject({ kind: 'no_task', reason: 'no-lift' });
  expect(legacy).not.toHaveProperty('detail');

  // Populated routes carrying unflyableDetail are rejected by schema/invariant check.
  const contradictory = {
    ...estimate,
    summary: { ...estimate.summary, unflyableDetail: { cause: 'storm' as const, scope: 'start' as const } }
  };
  await expect(suggest(client(() => Response.json(contradictory)), { ...origin, model, start }, options)).rejects.toThrow();
});

async function callTool(handler: ReturnType<typeof createMcpHandler>, name: string, args: Record<string, unknown>) {
  const response = await handler.fetch(new Request('https://mcp.test/mcp', { method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }));
  const body = await response.text();
  return (JSON.parse(/^data: (.*)$/m.exec(body)?.[1] ?? body) as { result: { isError?: boolean; content: Array<{ text: string }> } }).result;
}
const parseTool = (res: { content: Array<{ text: string }> }) => JSON.parse(res.content[0]!.text) as Record<string, unknown>;

it('starts three suggest calls, one route and one area call together and gets five answers', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const mapped = fixtureBuild({ model: 'gfs' });
  mapped.manifest.mapData = fixtureManifestV5().mapData;
  const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
  const api = new LaunchClient({ baseUrl: 'https://api.test', now: options.now, fetchImpl: async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/latest')) return Response.json(fixtureLatest(mapped.manifest));
    if (url.pathname.endsWith('/route-estimate')) { await delay(2_200); return Response.json({ ...estimate, buildId: mapped.manifest.buildId }); }
    if (url.pathname.endsWith('/data-layout')) { await delay(150); return Response.json({ title: 'not-found' }, { status: 404 }); }
    return Response.json({ title: 'not-found' }, { status: 404 });
  } });
  const clear = { ...routeSampleValues({ layers: {} }), covered: true, hazard: null, liftMslM: 2500, climbMps: 2, windFromDeg: 0, windMps: 0 };
  vi.spyOn(RouteForecast.prototype, 'read').mockImplementation(async (_build, samples) => { await delay(150); return samples.map(() => clear); });
  vi.spyOn(RouteForecast.prototype, 'readIfLoaded').mockReturnValue({ hit: true, value: clear });
  const handler = createMcpHandler(() => createServer({ ...options, gate: async work => ({ value: await work(api) }) }));

  const pending = Promise.all([
    callTool(handler, 'suggest', { ...origin, model, start }),
    callTool(handler, 'suggest', { ...origin, model, start }),
    callTool(handler, 'suggest', { ...origin, model, start }),
    callTool(handler, 'route', { model, points, start, speed_kmh: 25, speed_basis: 'ground' }),
    callTool(handler, 'area', { ...origin, model, date: '2026-10-30', radius_km: 10, parts: ['rain'] })
  ]);
  await vi.advanceTimersByTimeAsync(5_000);
  const results = await pending;
  for (const res of results) expect(res.isError).toBeFalsy();
  expect(results.map(r => parseTool(r).kind)).toEqual(['proposals', 'proposals', 'proposals', 'route', 'ok']);
});

it('keeps two overlapping area calls running while a route still starts', async () => {
  const mapped = fixtureBuild({ model: 'gfs' });
  mapped.manifest.mapData = fixtureManifestV5().mapData;
  let startedAreas = 0, releaseAreas = () => {}, notifyAreaStarted = () => {};
  const twoAreasActive = new Promise<void>(resolve => { notifyAreaStarted = resolve; });
  const holdAreas = new Promise<void>(resolve => { releaseAreas = resolve; });
  const api = new LaunchClient({ baseUrl: 'https://api.test', now: options.now, fetchImpl: async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/latest')) return Response.json(fixtureLatest(mapped.manifest));
    if (url.pathname.endsWith('/data-layout')) {
      if (++startedAreas === 2) notifyAreaStarted();
      await holdAreas;
      return Response.json({ title: 'not-found' }, { status: 404 });
    }
    return Response.json({ title: 'not-found' }, { status: 404 });
  } });
  clearLine();
  const handler = createMcpHandler(() => createServer({ ...options, gate: async work => ({ value: await work(api) }) }));

  const area1 = callTool(handler, 'area', { ...origin, model, date: '2026-10-30', radius_km: 10, parts: ['rain'] });
  const area2 = callTool(handler, 'area', { ...origin, model, date: '2026-10-30', radius_km: 10, parts: ['rain'] });
  try {
    await twoAreasActive;
    const routeResult = await callTool(handler, 'route', { model, points, start, speed_kmh: 25, speed_basis: 'ground' });
    expect(routeResult.isError).toBeFalsy();
    expect(parseTool(routeResult).kind).toBe('route');
  } finally {
    releaseAreas();
  }
  const [res1, res2] = await Promise.all([area1, area2]);
  expect(res1.isError).toBeFalsy();
  expect(res2.isError).toBeFalsy();
  expect([parseTool(res1).kind, parseTool(res2).kind]).toEqual(['ok', 'ok']);
});

it('gives reach without a line one lease and reach with a line two leases', async () => {
  let startedSuggests = 0, notifyThree = () => {}, releaseSuggests = () => {};
  const threeSuggestsActive = new Promise<void>(resolve => { notifyThree = resolve; });
  const holdSuggests = new Promise<void>(resolve => { releaseSuggests = resolve; });
  const api = new LaunchClient({ baseUrl: 'https://api.test', now: options.now, fetchImpl: async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/latest')) return Response.json(fixtureLatest(build.manifest));
    if (url.pathname.endsWith('/route-estimate')) {
      if (++startedSuggests === 3) notifyThree();
      await holdSuggests;
      return Response.json(estimate);
    }
    return Response.json({ title: 'xc-not-ready' }, { status: 404 });
  } });
  clearLine();
  const handler = createMcpHandler(() => createServer({ ...options, gate: async work => ({ value: await work(api) }) }));

  const suggests = Array.from({ length: 3 }, () => callTool(handler, 'suggest', { ...origin, model, start }));
  let linedDone = false;
  let lined: Promise<Awaited<ReturnType<typeof callTool>>>;
  try {
    await threeSuggestsActive;
    // 3 leases held: reach without a line (1 lease) starts and finishes immediately.
    const mapOnly = await callTool(handler, 'reach', { ...origin, model, start });
    expect(mapOnly.isError).toBeFalsy();
    expect(parseTool(mapOnly).kind).toBe('reach');
    // Reach with a line (2 leases) waits while 3 leases are held.
    lined = callTool(handler, 'reach', { ...origin, model, start, speed_kmh: 25, speed_basis: 'ground' })
      .then(res => { linedDone = true; return res; });
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(linedDone).toBe(false);
  } finally {
    releaseSuggests();
  }
  const [linedResult, ...suggestResults] = await Promise.all([lined!, ...suggests]);
  expect(linedResult.isError).toBeFalsy();
  expect(parseTool(linedResult).kind).toBe('reach');
  for (const res of suggestResults) expect(res.isError).toBeFalsy();
});

it('returns AreaBusyError when a planning call waits past its slot wait budget', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  let releaseAll = () => {};
  const hold = new Promise<void>(resolve => { releaseAll = resolve; });
  const api = new LaunchClient({ baseUrl: 'https://api.test', now: options.now, fetchImpl: async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/latest')) return Response.json(fixtureLatest(build.manifest));
    await hold;
    return Response.json(estimate);
  } });
  const handler = createMcpHandler(() => createServer({ ...options, gate: async work => ({ value: await work(api) }) }));

  const saturated = Array.from({ length: 4 }, () => callTool(handler, 'suggest', { ...origin, model, start }));
  try {
    await vi.advanceTimersByTimeAsync(50);
    const fifth = callTool(handler, 'suggest', { ...origin, model, start });
    await vi.advanceTimersByTimeAsync(18_100);
    const res = await fifth;
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toBe('Too many map reads at once. Try again in a few seconds');
  } finally {
    releaseAll();
  }
  await Promise.all(saturated);
});

it('lists Australia/Sydney arrival 2027-01-01T12:53 beside minute-cut UTC in route and suggest (#2036)', async () => {
  const sydney = { lat: -33.8688, lon: 151.2093 };
  const sydneyFrames = Array.from({ length: 6 }, (_, h) => {
    const valid = new Date(Date.UTC(2027, 0, 1, h)).toISOString();
    const prev = new Date(Date.UTC(2027, 0, 1, h - 1)).toISOString();
    return { id: `f00${h}`, validTime: valid, intervalStart: prev, intervalEnd: valid };
  });
  const sydneyBuild = fixtureBuild({ model: 'gfs', frames: sydneyFrames, cycle: '2026-12-31T18:00:00.000Z', expiresAt: '2027-01-03T00:00:00.000Z' });
  const sydneyNow = () => Date.UTC(2026, 11, 31, 22);
  const sydneyOpts = { appOrigin: options.appOrigin, now: sydneyNow, signal: new AbortController().signal };
  const finish = destinationPoint(sydney, 0, 68120); // 6812 s at 36 km/h (10 m/s) -> 01:53:32Z
  const sydneyEstimate: RouteEstimateResponse = {
    ...estimate, model: 'gfs', buildId: sydneyBuild.manifest.buildId, origin: { ...sydney, groundM: 50 },
    localSolarDate: '2027-01-01',
    summary: { ...estimate.summary, bestStartFrame: 'f000' },
    routes: [{ ...estimate.routes[0]!, startFrame: 'f000', startTime: '2027-01-01T00:00:00.000Z',
      arrivalTime: '2027-01-01T01:53:32.150Z', launchDwellSeconds: 0, legSpeedsKmh: [36], turnpoints: [sydney, finish] }]
  };
  const api = new LaunchClient({ baseUrl: 'https://api.test', now: sydneyNow, fetchImpl: async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/latest')) return Response.json(fixtureLatest(sydneyBuild.manifest));
    return Response.json(sydneyEstimate);
  } });
  const proposed = await suggest(api, { ...sydney, model: 'gfs', start: '2027-01-01T11:00' }, sydneyOpts);
  expect(proposed).toMatchObject({ kind: 'proposals', tasks: [{
    start_utc: '2027-01-01T00:00Z', start_local: '2027-01-01T11:00',
    arrival_utc: '2027-01-01T01:53Z', arrival_local: '2027-01-01T12:53'
  }] });
  clearLine();
  const checked = await task(api, { model: 'gfs', points: [sydney, finish], start: '2027-01-01T11:00', speed_kmh: 36, speed_basis: 'ground' }, sydneyOpts);
  expect(checked).toMatchObject({
    kind: 'route', supported: true,
    start_utc: '2027-01-01T00:00Z', start_local: '2027-01-01T11:00',
    arrival_utc: '2027-01-01T01:53Z', arrival_local: '2027-01-01T12:53',
    turnpoints: [
      expect.objectContaining({ eta_utc: '2027-01-01T00:00Z', eta_local: '2027-01-01T11:00' }),
      expect.objectContaining({ eta_utc: '2027-01-01T01:53Z', eta_local: '2027-01-01T12:53' })
    ]
  });
});

it('keeps exact milliseconds for land_by_margin_min and pickup arrivalInterval when arrival has seconds (#2036)', async () => {
  const run = retainedProfileBuild();
  run.manifest.mapData = fixtureManifestV5().mapData;
  const api = new LaunchClient({ baseUrl: 'https://api.test', now: options.now, fetchImpl: async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/latest')) return Response.json(fixtureLatest(run.manifest));
    const data = fixturePointFetch(run, url.href) as { frames: PointFrame[] };
    for (const f of data.frames) {
      const rain = f.layers['precip-rate'];
      if (rain) Object.assign(rain, { value: f.id === 'f014' ? 2.5 : 0 });
    }
    return Response.json(data);
  } });
  clearLine();
  // 3640 s at 36 km/h (10 m/s) from 12:00:00Z arrives at 13:00:40Z -> (13:00, 14:00] interval (f014), margin to 13:01Z is 0 min.
  const dest = destinationPoint(origin, 0, 36400);
  const answer = await task(api, { model, points: [origin, dest], start, speed_kmh: 36, speed_basis: 'ground',
    land_by: '2026-10-30T13:01Z', pickup: true }, options);
  expect(answer).toMatchObject({
    arrival_utc: '2026-10-30T13:00Z', arrival_local: '2026-10-30T14:00',
    land_by_margin_min: 0,
    pickup: {
      available: true, arrival_utc: '2026-10-30T13:00Z', arrival_local: '2026-10-30T14:00',
      weather: { valid_utc: '2026-10-30T13:00:00.000Z', rain_mm_h: 2.5, rain_valid_utc: '2026-10-30T14:00:00.000Z' }
    }
  });
});

it('tells how to recover from a deleted link run, and answers when called with those arguments (#2035)', async () => {
  const past = '2026-10-28T10:00:00.000Z', deletedRun = '20261028T06Z-deadbeef';
  const link = new URL('/v1/', options.appOrigin);
  link.searchParams.set('model', model);
  link.searchParams.set('run', deletedRun);
  link.searchParams.set('route', encodeRoute(points));
  link.searchParams.set('routeAt', past);
  link.searchParams.set('routeSpeed', '25');
  link.searchParams.set('routeMode', 'ground');
  link.searchParams.set('routeLegs', '25.25');
  link.searchParams.set('routeDwell', '300');
  const url = link.href;

  const api = new LaunchClient({ baseUrl: 'https://api.test', now: options.now, fetchImpl: async input => {
    const req = new URL(String(input));
    if (req.pathname.endsWith('/catalog')) return Response.json({ models: [{ model, available: true, cycle: build.manifest.cycle }] });
    if (req.pathname.endsWith('/latest')) return Response.json(fixtureLatest(build.manifest));
    if (req.pathname.includes(deletedRun)) return Response.json({ title: 'not-retained' }, { status: 404 });
    return Response.json({ title: 'not-found' }, { status: 404 });
  } });
  clearLine();
  const handler = createMcpHandler(() => createServer({ ...options, gate: async work => ({ value: await work(api) }) }));

  const gone = await callTool(handler, 'route', { url });
  expect(gone.isError).toBe(true);
  expect(gone.content[0]?.text).toBe('The forecast of this link is no longer kept. Call again with model auto, start, speed_kmh and speed_basis');

  // Calling with the arguments named in the error succeeds even though the departure in the link has passed.
  const recovered = await callTool(handler, 'route', { url, model: 'auto', start, speed_kmh: 25, speed_basis: 'ground' });
  expect(recovered.isError).toBeFalsy();
  expect(parseTool(recovered)).toMatchObject({ kind: 'route', supported: true, model, run: buildId, speed_kmh: 25, speed_basis: 'ground' });

  // Explicit `run` still keeps the original message.
  const explicitRun = await callTool(handler, 'route', { points, model, run: deletedRun, start, speed_kmh: 25, speed_basis: 'ground' });
  expect(explicitRun.isError).toBe(true);
  expect(explicitRun.content[0]?.text).toBe('That run is no longer kept. Call again without run to read the latest one');
});

it('returns busy text for an unpinned link or dropped link run when latest is gone (#2035)', async () => {
  const unpinned = new URL('/v2/', options.appOrigin);
  unpinned.searchParams.set('model', model);
  unpinned.searchParams.set('route', encodeRoute(points));
  unpinned.searchParams.set('routeAt', start);
  unpinned.searchParams.set('routeSpeed', '25');
  unpinned.searchParams.set('routeMode', 'ground');

  const pinnedOtherModel = new URL('/v1/', options.appOrigin);
  pinnedOtherModel.searchParams.set('model', 'icon-eu');
  pinnedOtherModel.searchParams.set('run', '20261028T06Z-deadbeef');
  pinnedOtherModel.searchParams.set('route', encodeRoute(points));
  pinnedOtherModel.searchParams.set('routeAt', start);
  pinnedOtherModel.searchParams.set('routeSpeed', '25');

  const api = new LaunchClient({ baseUrl: 'https://api.test', now: options.now, fetchImpl: async () =>
    Response.json({ title: 'not-retained' }, { status: 404 })
  });
  const handler = createMcpHandler(() => createServer({ ...options, gate: async work => ({ value: await work(api) }) }));

  const resUnpinned = await callTool(handler, 'route', { url: unpinned.href });
  expect(resUnpinned.isError).toBe(true);
  expect(resUnpinned.content[0]?.text).toBe('The forecast service is busy or unreachable. Try again in a minute');

  // Naming another model drops the link's run, so a gone latest run is busy rather than a deleted link run.
  const resDropped = await callTool(handler, 'route', { url: pinnedOtherModel.href, model, start, speed_kmh: 25, speed_basis: 'ground' });
  expect(resDropped.isError).toBe(true);
  expect(resDropped.content[0]?.text).toBe('The forecast service is busy or unreachable. Try again in a minute');
});

it('returns busy text when a planning read outlives its deadline (#2035)', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const api = new LaunchClient({ baseUrl: 'https://api.test', now: options.now, fetchImpl: (input, init) => {
    if (new URL(String(input)).pathname.endsWith('/latest')) return Promise.resolve(Response.json(fixtureLatest(build.manifest)));
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    });
  } });
  const handler = createMcpHandler(() => createServer({ ...options, gate: async work => ({ value: await work(api) }) }));

  const pending = callTool(handler, 'suggest', { ...origin, model, start });
  await vi.advanceTimersByTimeAsync(20_100);
  const res = await pending;
  expect(res.isError).toBe(true);
  expect(res.content[0]?.text).toBe('The forecast service is busy or unreachable. Try again in a minute');
});
