import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { launchGustKmh, pointCardValues, profileWindAtAgl, siteDay, SURFACE_VISIBILITY_BANDS_M, type PinnedBuild, type PointFrame } from '@av/client';
import { assessLaunchFit, FIT_CROSS, FIT_ON } from '@av/client/launch-fit';
import { SUPPORT_CUMULUS, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, type LayerId } from '@av/contracts/layers';
import * as launchFile from '@av/contracts/launch-file';
import { encodeLaunchTile, LAUNCH_FILE_WIND_AGL_M, LAUNCH_INTERPOLATED, LAUNCH_LAYERS, LAUNCH_READ, launchTileAt } from '@av/contracts/launch-file';
import { STAR_CHECK_LOW_CLOUD, STAR_FLAG_WET } from '@av/soaring';
import { fixtureLatest, fixtureManifestV5 } from '~tests/forecast-fixture';
import { fixturePointFetch, fixtureProfileBuild, retainedProfileBuild } from '~tests/client-point-fixture';
import { launchBytes } from '~tests/launch-tile-fixture';
import { reasonCode } from '~tests/hour-fixture';
import { compareForecast } from '../src/compare.ts';
import { findLaunches } from '../src/find.ts';
import { catalogAnswer, pointForecast } from '../src/forecast.ts';
import { INSTRUCTIONS } from '../src/instructions.ts';
import { distanceKm, launchAt, launchWinds, nearbyLaunches, type NearLaunch } from '../src/launches.ts';
import { catalogue, SiteIndexUnavailable } from '../src/site-catalogue.ts';
import { createServer } from '../src/server.ts';
import { LaunchClient, UpstreamLimitError } from '../src/upstream.ts';

// The fixture's runs are of October 2026, before the real history began.
vi.mock('@av/contracts/history', async original => ({ ...await original<typeof import('@av/contracts/history')>(), HISTORY_FIRST_MONTH: '2026-01' }));

/** The Engadin: 16 launches within 13 km, UTC+1. The fixture's wind is 5 m/s from the south-west, its model ground 1500 m. */
const place = { lat: 46.5, lon: 10 }, near = { ...place, radius_km: 13, date: '2026-10-30' };
const build = retainedProfileBuild(), now = Date.parse(build.manifest.createdAt) + 3_600_000;
build.manifest.mapData = fixtureManifestV5().mapData;
const today = fixtureProfileBuild({ frameHours: Array.from({ length: 24 }, (_, i) => i + 1), mapFrameCount: 24 });
today.manifest.mapData = build.manifest.mapData;
const signal = new AbortController().signal, options = { appOrigin: 'https://windmark.app', now: () => now, signal };

const STATUS: Record<string, number> = { valid: STATUS_VALID, unavailable: STATUS_UNAVAILABLE, 'outside-domain': STATUS_OUTSIDE };
type Edit = (frame: PointFrame, launch: { lat: number; lon: number }) => void;
/** A good soaring hour with every check read: 3 stars, a 22 km/h gust, lift to 3500 m. */
const good: Edit = ({ layers }) => {
  const set = (layer: string, value: number) => { const cell = (layers as Record<string, { value: number | null }>)[layer]; if (cell && cell.value !== null) cell.value = value; };
  set('star-rating', 3); set('star-rating-reason', reasonCode('climb', 0)); set('storm-level', 0); set('cape-jkg', 100); set('precip-rate', 0);
  set('wind-gust-10m', 6); set('usable-lift-msl', 3500); set('usable-lift-agl', 2000); set('surface-lcl-msl', 4000); set('visibility', 20_000);
};
const and = (edit: Edit): Edit => (frame, launch) => { good(frame, launch); edit(frame, launch); };
const utcHour = (frame: PointFrame) => new Date(frame.validTime).getUTCHours();

/** A template frame, frozen through, so an edit that reaches past what `own` copies throws instead of leaking into the next launch (a typed array, which cannot be frozen, would throw here). */
const frozen = <T,>(value: T): T => { if (value && typeof value === 'object') { for (const item of Object.values(value)) frozen(item); Object.freeze(value); } return value; };
/** A launch's own copy of a template frame: the parts edits change (its cells, profile levels and derived values). Far cheaper than structuredClone over a 99-day call. */
const own = ({ layers, profile, derived, ...frame }: PointFrame): PointFrame => ({ ...frame,
  layers: Object.fromEntries(Object.entries(layers).map(([id, cell]) => [id, cell && { ...cell }])),
  profile: profile && { ...profile, levels: profile.levels.map(level => ({ ...level })) },
  ...derived ? { derived: { ...derived } } : {} }) as PointFrame;
/** The sample and profile fixtures are uniform. Load them once per run before editing the weather of each launch. */
const templates = new WeakMap<PinnedBuild, Promise<readonly PointFrame[]>>();
/** Encoded launch tiles by edit, run and members. */
const tiles = new WeakMap<Edit, WeakMap<PinnedBuild, Map<string, Uint8Array>>>();
/** Each day run's shift from the fixture's run: its template is the fixture's, moved. */
const shifts = new WeakMap<PinnedBuild, number>();
function template(run: PinnedBuild): Promise<readonly PointFrame[]> {
  let frames = templates.get(run);
  const shift = shifts.get(run);
  if (!frames && shift !== undefined) {
    const moved = (time: string) => new Date(Date.parse(time) + shift).toISOString();
    frames = template(build).then(base => base.map(({ validTime, intervalStart, intervalEnd, ...frame }) => frozen({ ...frame, validTime: moved(validTime), intervalStart: moved(intervalStart), intervalEnd: moved(intervalEnd) } as PointFrame)));
    templates.set(run, frames);
  }
  if (!frames) {
    const source = new LaunchClient({ baseUrl: 'https://api.test', now: () => now,
      fetchImpl: async input => Response.json(fixturePointFetch(run, String(input))) });
    frames = source.pointSeries(run, place, { terrain: false, visibility: true }).load('forecast', signal).then(result => result.frames.map(frozen));
    templates.set(run, frames);
  }
  return frames;
}

/** The windows asked of the kept-run lists by the last `api`. */
const queries: string[] = [];
/** The forecast API over `runs` (newest first), with launch files that hold the runs' own point forecasts. */
function api(edit: Edit, { runs = [build], kept, complete, without = [], gone = [], rolledBackFrom, activation, onRun, leaveOut = () => false, failTile = () => false, failLatest, unrated = () => false }: { runs?: PinnedBuild[]; kept?: PinnedBuild[]; complete?: (model: string) => boolean; without?: PinnedBuild[]; gone?: PinnedBuild[]; rolledBackFrom?: readonly string[]; activation?: [number, number]; onRun?: (id: string, client: LaunchClient) => void; failTile?: (x: number) => boolean; failLatest?: string; unrated?: (run: PinnedBuild, launch: NearLaunch) => boolean; leaveOut?: (run: PinnedBuild, launch: NearLaunch) => boolean } = {}) {
  const calls: string[] = [];
  queries.length = 0;
  const client = new LaunchClient({ baseUrl: 'https://api.test', now: () => now, fetchImpl: async input => {
    const url = new URL(String(input)), [, , , model, , id] = url.pathname.split('/'), run = runs.find(item => item.manifest.model === model && (!id || item.manifest.buildId === id))!;
    calls.push(url.pathname);
    if (url.pathname.endsWith('/runs') && url.pathname.startsWith('/v1/history/')) queries.push(url.searchParams.toString());
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.pathname.startsWith('/v1/history/')) {
      if (!runs.some(item => item.manifest.model === model) || kept === undefined) return json({ type: 'urn:windy-av:not-found', title: 'not-found', status: 404 }, 404);
      if (url.pathname.endsWith('/runs')) {
        // As the API lists: one UTC month's runs, and `first` whatever the month.
        const own = kept.filter(item => item.manifest.model === model).map(({ manifest: { buildId, createdAt } }) => ({ buildId, created: createdAt })).sort((a, b) => a.created < b.created ? -1 : 1), month = url.searchParams.get('month');
        return json({ from: month ? `${month}-01` : '2026-10-01', complete: complete?.(model!) ?? true, ...own[0] ? { first: own[0].created } : {}, runs: own.filter(item => !month || item.created.startsWith(month)) });
      }
      if (!kept.includes(run)) return json({ type: 'urn:windy-av:not-kept', title: 'not-kept', status: 404 }, 404);
    }
    if (url.pathname.endsWith('/catalog')) return json({ models: [...new Set(runs.map(item => item.manifest.model))].map(name => ({ model: name, available: true, cycle: runs.find(item => item.manifest.model === name)!.manifest.cycle })) });
    if (url.pathname.endsWith('/latest')) {
      if (failLatest === model) return json({ title: 'broken' }, 500);
      const latest = fixtureLatest(run.manifest) as { pointer: { retained: object[]; rolledBackFrom?: readonly string[]; activation?: [number, number] } }, [row] = latest.pointer.retained;
      latest.pointer.retained = runs.filter(item => item.manifest.model === model).map(({ manifest: { buildId, cycle, expiresAt } }) => ({ ...row, buildId, cycle, expiresAt, manifestKey: `builds/${model}/${buildId}/manifest.json` }));
      if (rolledBackFrom && model === 'gfs') latest.pointer.rolledBackFrom = rolledBackFrom;
      if (activation && model === 'gfs') latest.pointer.activation = activation;
      return json(latest);
    }
    const tile = /\/launches\/8\/(\d+)\/(\d+)$/.exec(url.pathname);
    if (tile) {
      if (failTile(Number(tile[1]))) return json({ title: 'broken' }, 500);
      if (without.includes(run)) return json({ title: 'launches-not-ready' }, 404);
      const { launches } = await nearbyLaunches(options.appOrigin, place, 20, undefined, signal);
      const members = launches.filter(launch => { const { x, y } = launchTileAt(launch.lat, launch.lon); return x === Number(tile[1]) && y === Number(tile[2]) && !leaveOut(run, launch); });
      if (!members.length) return json({ title: 'no-launches' }, 404);
      // A run's tile under one edit is the same on every call: the 99-day tests read each many times over.
      const byRun = tiles.get(edit) ?? tiles.set(edit, new WeakMap()).get(edit)!, held = byRun.get(run) ?? byRun.set(run, new Map()).get(run)!;
      const key = members.map(launch => `${launch.lat},${launch.lon},${unrated(run, launch)}`).join(';');
      let body = held.get(key);
      if (!body) held.set(key, body = tileOf(run, members, await template(run)));
      return new Response(body as Uint8Array<ArrayBuffer>);
    }
    if (/\/(sample|profile)$/.test(url.pathname)) {
      const body = fixturePointFetch(run, url.href) as { frames: PointFrame[] }, at = { lat: Number(url.searchParams.get('lat')), lon: Number(url.searchParams.get('lon')) };
      body.frames.forEach(frame => { edit(frame, at); });
      return json(body);
    }
    if (gone.includes(run)) return json({ type: 'urn:windy-av:not-retained', title: 'not-retained', detail: 'Build is expired or not retained', status: 404 }, 404);
    if (id) onRun?.(id, client);
    return json(run.manifest);
  } });
  function tileOf(run: PinnedBuild, launches: readonly NearLaunch[], source: readonly PointFrame[]) {
    const frames = launches.map(launch => {
      const read = source.map(own);
      read.forEach(frame => edit(frame, launch));
      if (unrated(run, launch)) for (const { layers } of read) if (layers['star-rating']) Object.assign(layers['star-rating'], { value: null, status: 'outside-domain' });
      return read;
    }), flat = frames.flat(), layers = LAUNCH_LAYERS.filter(layer => flat[0]!.layers[layer]), winds = flat.map(frame => profileWindAtAgl(frame.profile, LAUNCH_FILE_WIND_AGL_M));
    const cells = layers.map(layer => flat.map(frame => frame.layers[layer]));
    return deflateRawSync(encodeLaunchTile({ model: run.manifest.model, buildId: run.manifest.buildId, sites: 'a1', frames: run.manifest.frames.map(frame => frame.id), layers, pge: launches.length, osm: 0,
      latE5: Int32Array.from(launches, launch => Math.round(launch.lat * 1e5)), lonE5: Int32Array.from(launches, launch => Math.round(launch.lon * 1e5)),
      groundM: Float32Array.from(frames, ([frame]) => frame!.profile?.modelTerrainM ?? NaN),
      aloftMps: Float32Array.from(winds, wind => wind?.mps ?? NaN), aloftFromDeg: Float32Array.from(winds, wind => wind?.fromDeg ?? NaN),
      values: cells.map(row => Float32Array.from(row, cell => cell?.value ?? NaN)),
      states: cells.map(row => Uint8Array.from(row, cell => cell ? (STATUS[cell.status] ?? STATUS_NO_LIFT) | cell.support : 0)),
      marks: cells.map(row => Uint8Array.from(row, cell => cell ? LAUNCH_READ | (cell.interpolated ? LAUNCH_INTERPOLATED : 0) : 0)) }));
  }
  return { client, calls };
}
/** `build` of another model or age. */
function copy(changes: Partial<PinnedBuild['manifest']>, of: PinnedBuild = build): PinnedBuild {
  const manifest = structuredClone(of.manifest), text = JSON.stringify(manifest).replaceAll(`builds/${manifest.model}/${manifest.buildId}`, `builds/${changes.model ?? manifest.model}/${changes.buildId ?? manifest.buildId}`);
  return { ...of, manifest: { ...JSON.parse(text) as typeof manifest, ...changes } };
}

/** A kept run for each of `count` days from `first` (YYYY-MM-DD), each made that morning and holding its own day: the fixture's run moved whole, but for its expiry. */
function dayRuns(first: string, count: number): PinnedBuild[] {
  return Array.from({ length: count }, (_, i) => {
    const shift = Date.parse(`${first}T00:00:00Z`) + i * 86_400_000 - Date.parse('2026-10-30T00:00:00Z'), moved = (time: string) => new Date(Date.parse(time) + shift).toISOString();
    const made = moved(build.manifest.createdAt), run = copy({ buildId: `${made.slice(0, 10).replaceAll('-', '')}T000001Z-00000000-0000-4000-8000-000000000000`, createdAt: made, cycle: moved(build.manifest.cycle) });
    const day = { ...run, manifest: { ...run.manifest, frames: run.manifest.frames.map(frame => ({ ...frame, validTime: moved(frame.validTime), intervalStart: moved(frame.intervalStart), intervalEnd: moved(frame.intervalEnd) })) } };
    shifts.set(day, shift);
    return day;
  }).reverse();
}

it('gives a day run the template its own point fetch would give', async () => {
  for (const day of dayRuns('2026-07-24', 2)) {
    const source = new LaunchClient({ baseUrl: 'https://api.test', now: () => now, fetchImpl: async input => Response.json(fixturePointFetch(day, String(input))) });
    expect(await template(day)).toEqual((await source.pointSeries(day, place, { terrain: false, visibility: true }).load('forecast', signal)).frames);
  }
});

beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(readFileSync(new URL(`../../preview/public${new URL(url).pathname}`, import.meta.url))))); });
afterEach(() => { vi.unstubAllGlobals(); });

// Only multi-day, historical and outlook requests need the full 384-hour run.
const runFor = ({ date = near.date, days = 1 }: { date?: string; days?: number }) =>
  date === near.date && days === 1 ? today : build;
const find = async (edit: Edit, request: Partial<Parameters<typeof findLaunches>[1]> = {}, setup?: Parameters<typeof api>[1], at = now) => {
  const { client, calls } = api(edit, setup ?? { runs: [runFor(request)] }), answer = await findLaunches(client, { ...near, days: 1, ...request }, { ...options, now: () => at });
  return { answer, calls, day: answer.days[0] as Extract<(typeof answer.days)[number], { groups: unknown }>, client };
};

it('ranks launches facing the wind, and each window is the point forecast\'s own hours', async () => {
  // A gust hazard from 15:00 local, more stars around noon at Alp Languard, lift short of the highest launches.
  const { answer, day, client } = await find(and((frame, { lat }) => {
    if (utcHour(frame) >= 14 && frame.layers['wind-gust-10m']) frame.layers['wind-gust-10m'].value = 16;
    if (lat > 46.489 && lat < 46.49 && frame.layers['star-rating']) frame.layers['star-rating'].value = utcHour(frame) === 10 ? 4.5 : 4;
    if (frame.layers['usable-lift-msl']) frame.layers['usable-lift-msl'].value = 2700;
  }));
  expect(day.kind).toBe('map');
  const { launches, kept_out, run, launches_read } = day.groups[0]!, best = launches[0]!;
  expect(answer.runs).toMatchObject({ [run]: { model: 'gfs', late: false } });
  expect(launches_read).toBe(answer.launches_in_radius - answer.launches_without_direction);
  expect(best).toMatchObject({ name: 'Alp Languard-2550', country: 'CH', altitude_msl_m: 2550, model_ground_m: 1500, launch_wind_uncertain: true, also_within_3_km: expect.arrayContaining([{ name: 'Alp Languard-2420', good: ['SW'] }]),
    wind_directions: { good: ['SW'], possible: ['S', 'W'] }, windows: [{ to: '14:00', best_hour: '11:00', stars: 4.5, launch_fit: 'on', hour_after: 'gusts', max_lift_above_launch_m: 150, wind_10m: { from_deg: 217, max_mps: 5, max_gust_mps: 6 } }] });
  expect(best.hazard_hours.gusts).toContain('15:00');
  // The lift stops below these, though the wind suits them: Munt Pers at 3120 m.
  expect(kept_out).toMatchObject({ 'lift-below-launch': expect.any(Number), 'wind-aloft-from-behind': expect.any(Number) });
  expect(launches.every(launch => launch.altitude_msl_m! < 2700)).toBe(true);

  // Every listed launch: the same hours, from the point tool and the app's own launch check.
  for (const launch of launches) {
    const point = await pointForecast(client, { lat: launch.lat, lon: launch.lon, model: 'gfs', date: near.date, days: 1 }, options), series = await client.pointSeries(today, launch, { terrain: false }).load('forecast', signal);
    // One rule: the point tool's windows are find's.
    expect((point.days[0] as { windows?: unknown }).windows).toEqual((launch as unknown as { windows: unknown }).windows);
    const forecast = point.days[0]!, site = (await nearbyLaunches(options.appOrigin, launch, 5, undefined, signal)).launches[0]!;
    const usable = (forecast.kind === 'map' ? forecast.hours! : []).filter(hour => {
      const frame = series.frames.find(row => row.validTime === hour.valid_utc)!, card = pointCardValues(frame, today);
      const { fit, reason } = assessLaunchFit(site, { mps: card.windMps!, fromDeg: card.windFromDeg! }, card.aloft ?? null, launchGustKmh(frame.layers['wind-gust-10m']!.value!));
      return hour.checked === 'clear' && (fit === FIT_ON || fit === FIT_CROSS || reason === 'calm') && hour.stars! > 0 && hour.lift_top_msl_m! > site.altitude!;
    });
    const [window] = (launch as unknown as { windows: { from: string; to: string; hours: number; stars: number }[] }).windows;
    // `point` lists 06:00-21:00; a window stays inside the launch's own daylight.
    const inside = usable.filter(hour => hour.local_time! >= window!.from! && hour.local_time! <= window!.to!);
    expect(inside).toHaveLength(window!.hours);
    expect(usable.filter(hour => hour.local_time! > window!.to!)).toEqual([]);
    expect(Math.max(...inside.map(hour => hour.stars!))).toBe(window!.stars);
  }
});

it('says what kept every launch out and shows the closest hour', async () => {
  const { day } = await find(and(({ layers }) => { if (layers['wind-gust-10m']) layers['wind-gust-10m'].value = 16; }));
  const [group] = day.groups;
  expect(group).toMatchObject({ launches_with_window: 0, launches: [], kept_out: { gusts: group!.launches_read }, closest_hour: { kept_out: 'gusts', hazards: ['gusts'] } });
});

it('never opens a window on an unchecked hour, and calls it unchecked', async () => {
  const { day } = await find(and(({ layers }) => { if (layers['wind-gust-10m']) Object.assign(layers['wind-gust-10m'], { value: null, status: 'unavailable' }); }));
  expect(day.groups[0]).toMatchObject({ launches: [], launches_with_window: 0 });
  expect(Object.keys(day.groups[0]!.kept_out!)).toContain('unchecked');
});

it('keeps only mellow hours for mellow, and prefers the lighter wind', async () => {
  expect((await find(good, { goal: 'mellow' })).day.groups[0]).toMatchObject({ launches: [], kept_out: { 'above-mellow-limits': expect.any(Number) } });
  const mellow = (aloft: number) => find(and((frame, { lat }) => {
    const light = lat > 46.5 ? 0.5 : 0.7;
    for (const layer of ['wind-10m-u', 'wind-10m-v'] as const) if (frame.layers[layer]) frame.layers[layer].value! *= light;
    if (frame.layers['wind-gust-10m']) frame.layers['wind-gust-10m'].value = 4;
    if (frame.layers['thermal-velocity']) frame.layers['thermal-velocity'].value = 0.5;
    if (aloft !== 1) for (const level of frame.profile?.levels ?? []) { level.uWindMps! *= aloft; level.vWindMps! *= aloft; }
  }), { goal: 'mellow' });
  // Launches far above the model's ground may stand in the 18 km/h aloft, so calm air at the model's ground is not enough.
  expect((await mellow(1)).day.groups[0]!.launches.filter(launch => launch.launch_wind_uncertain)).toEqual([]);
  const { day } = await mellow(0.5);
  const { launches } = day.groups[0]!;
  expect(launches[0]).toMatchObject({ name: expect.stringContaining('Muottas Muragl'), windows: [{ wind_10m: { max_mps: 2.5 } }] });
});

it('reads calm air without the wind aloft as unchecked, never as calm', async () => {
  const { day } = await find(and(frame => {
    for (const layer of ['wind-10m-u', 'wind-10m-v'] as const) if (frame.layers[layer]) frame.layers[layer].value! *= 0.2;
    for (const level of frame.profile?.levels ?? []) level.uWindMps = level.vWindMps = null;
  }));
  expect(day.groups[0]).toMatchObject({ launches: [], kept_out: { unchecked: day.groups[0]!.launches_read } });
});

/** A calm day under every mellow limit. */
const calm: Edit = and((frame) => {
  for (const layer of ['wind-10m-u', 'wind-10m-v'] as const) if (frame.layers[layer]) frame.layers[layer].value! *= 0.5;
  if (frame.layers['wind-gust-10m']) frame.layers['wind-gust-10m'].value = 4;
  if (frame.layers['thermal-velocity']) frame.layers['thermal-velocity'].value = 0.5;
  for (const level of frame.profile?.levels ?? []) { level.uWindMps! *= 0.5; level.vWindMps! *= 0.5; }
});

it('keeps rain out of mellow windows, and room under the cloud in the ranking', async () => {
  const wet = await find((frame, at) => { calm(frame, at); if (frame.layers['star-rating-reason']) frame.layers['star-rating-reason'].value = reasonCode('climb', STAR_FLAG_WET); }, { goal: 'mellow' });
  expect(wet.day.groups[0]).toMatchObject({ launches: [], kept_out: { wet: expect.any(Number) } });
  // Cumulus 50 m above Alp Languard at 2550 m: a launch over 300 m under it comes first.
  const { day } = await find((frame, at) => { calm(frame, at); if (frame.layers['surface-lcl-msl']) frame.layers['surface-lcl-msl'].value = 2600; if (frame.layers['thermal-velocity']) frame.layers['thermal-velocity'].support |= SUPPORT_CUMULUS; }, { goal: 'mellow' });
  expect(day.groups[0]!.launches[0]!.altitude_msl_m).toBe(2280);
});

it('shows the gentlest hour when none is mellow, and what an early look did not read', async () => {
  const { day } = await find((frame, at) => { calm(frame, at); if (frame.layers['wind-gust-10m']) frame.layers['wind-gust-10m'].value = utcHour(frame) === 12 ? 9.5 : 5.8; if (frame.layers['star-rating']) frame.layers['star-rating'].value = utcHour(frame) === 12 ? 4 : 2; }, { goal: 'mellow' });
  expect(day.groups[0]!.closest_hour).toMatchObject({ kept_out: 'above-mellow-limits', wind_10m: { gust_mps: 5.8 } });
  const early = (await find((frame, at) => { calm(frame, at); for (const layer of ['thermal-velocity', 'star-rating'] as const) if (frame.layers[layer]) Object.assign(frame.layers[layer], { value: null, status: 'unavailable' }); }, { goal: 'mellow', date: '2026-11-01' })).day.groups[0]!.launches[0];
  expect(early).toMatchObject({ early_look: { stars: null, missing_checks: expect.arrayContaining(['climb', 'rating', 'launch-gust']) }, unchecked_hours: expect.arrayContaining(['13:00']) });
});

it('names storm-risk after a mellow window', async () => {
  const stormy = await find((frame, at) => { calm(frame, at); if (utcHour(frame) >= 12 && frame.layers['star-rating-reason']) frame.layers['star-rating-reason'].value = reasonCode('storms', 0); }, { goal: 'mellow' });
  expect(stormy.day.groups[0]!.launches[0]).toMatchObject({ windows: [{ to: '12:00', hour_after: 'storm-risk' }], advisory_hours: { 'storm-risk': expect.arrayContaining(['13:00']) } });
  expect(stormy.day.groups[0]!.launches_with_hazard_hours).toEqual({ 'storm-risk': 11 });
});

it('keeps launches at or above cloud base out, with or without usable lift', async () => {
  // Cloud base at 1800 m is under every launch here above it: they stand in cloud, however calm.
  for (const lifting of [true, false]) {
    const [cloudy] = (await find((frame, at) => {
      calm(frame, at);
      if (frame.layers['surface-lcl-msl']) frame.layers['surface-lcl-msl'].value = 1800;
      if (frame.layers['thermal-velocity']) frame.layers['thermal-velocity'].support |= SUPPORT_CUMULUS;
      if (!lifting) for (const layer of ['usable-lift-msl', 'usable-lift-agl'] as const) if (frame.layers[layer]) Object.assign(frame.layers[layer], { value: layer === 'usable-lift-agl' ? 0 : null, status: 'no-usable-lift' });
    }, { goal: 'mellow' })).day.groups;
    expect(cloudy!.kept_out).toHaveProperty('cloudbase-below-launch');
    expect(cloudy!.launches.every(launch => launch.altitude_msl_m! < 1800)).toBe(true);
  }
});

it('lists low cloud after the window, and reads missing lift as unchecked', async () => {
  const deck = (await find((frame, at) => { good(frame, at); if (utcHour(frame) >= 13 && frame.layers['star-rating-reason'] && frame.layers['star-rating']) { frame.layers['star-rating'].value = 0; frame.layers['star-rating-reason'].value = reasonCode('low-cloud', 0, STAR_CHECK_LOW_CLOUD); } })).day.groups[0]!;
  expect(deck.launches[0]).toMatchObject({ windows: [{ to: '13:00' }], low_cloud_hours: expect.arrayContaining(['14:00']) });
  const noLift: Edit = (frame, at) => { calm(frame, at); for (const layer of ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity'] as const) if (frame.layers[layer]) Object.assign(frame.layers[layer], { value: null, status: 'unavailable' }); };
  for (const goal of ['mellow', 'soaring'] as const) {
    const [group] = (await find(noLift, { goal })).day.groups;
    expect(group).toMatchObject({ launches: [], kept_out: { unchecked: expect.any(Number) } });
    expect(group!.kept_out).not.toHaveProperty('no-soarable-lift');
  }
});

it('counts launches without a direction, closed ones among them, and suggests none', async () => {
  // Around Llangorse, "Mynydd Llangorse [closed]" is on record with no direction.
  const wales = await nearbyLaunches(options.appOrigin, { lat: 51.93, lon: -3.24 }, 15, undefined, signal), closed = wales.launches.find(({ name }) => name.includes('closed'))!;
  expect(closed.wind).toBeUndefined();
  const { answer, calls } = await find(good, { lat: closed.lat, lon: closed.lon, radius_km: 5, date: '2026-10-29' }, { leaveOut: () => true });
  expect(answer.launches_without_direction).toBeGreaterThan(0);
  expect(JSON.stringify(answer)).not.toContain('closed');
  expect(calls).toEqual([]);
  const none = await find(good, { lat: 0, lon: -30, radius_km: 50 });
  expect(none.answer).toMatchObject({ reason: 'no_launches_in_radius', launches_in_radius: 0, nearest_launch: { name: expect.any(String), distance_km: expect.any(Number) }, days: [] });
  expect(none.calls).toEqual([]);
});

it('reads outlook days as an early look without a window, and asks past and coming days apart', async () => {
  await expect(find(good, { date: '2026-10-29', days: 4 })).rejects.toThrow('Past and coming days take two calls: date 2026-10-29, days 1, then date 2026-10-30, days 3');
  const { answer } = await find(good, { date: '2026-10-30', days: 3 });
  expect(answer.days.map(day => day.kind)).toEqual(['map', 'early_look', 'early_look']);
  const [launch] = (answer.days[1] as { groups: { launches: object[] }[] }).groups[0]!.launches;
  expect(launch).toMatchObject({ early_look: { stars: 3, launch_fit: 'on', wind_10m: { mps: 5 } } });
  expect(launch).not.toHaveProperty('windows');
  // What fired, and what could not be read, stays on the day.
  const stormy = (await find(and(({ layers }) => { if (layers['star-rating-reason']) layers['star-rating-reason'].value = reasonCode('storms', 0); if (layers['precip-rate']) Object.assign(layers['precip-rate'], { value: null, status: 'unavailable' }); }), { date: '2026-11-01' })).day.groups[0]!.launches[0];
  expect(stormy).toMatchObject({ early_look: { advisories: ['storm-risk'], missing_checks: expect.arrayContaining(['rain']) } });
});

it.each([1, 3])('opens and ranks a live run with one tile read and decode for %i days', async days => {
  const decode = vi.spyOn(launchFile, 'decodeLaunchTile');
  const { answer, calls } = await find(good, { days });
  expect(calls.filter(path => path.includes('/launches/'))).toEqual([`/v1/models/gfs/runs/${build.manifest.buildId}/launches/8/135/90`]);
  expect(decode).toHaveBeenCalledTimes(1);
  // One upstream unit per request, including the three run-selection requests.
  expect(calls).toHaveLength(4);
  // A failed probe still leaves the normal tile read. Compare every ranked field and day.
  const retry = api(good);
  const read = vi.spyOn(retry.client, 'launchTile').mockRejectedValueOnce(new Error('probe failed'));
  expect(await findLaunches(retry.client, { ...near, days }, options)).toEqual(answer);
  expect(read).toHaveBeenCalledTimes(2);
});

it.each(['expired', 'withdrawn'])('rejects a run %s between its probe and ranking', async state => {
  const expiry = now + 1000, run = copy({ expiresAt: new Date(expiry).toISOString() });
  const { client, calls } = api(good, { runs: [run] }), probed = () => calls.some(path => path.includes('/launches/'));
  const clock = () => {
    if (!probed()) return now;
    if (state === 'expired') return expiry;
    // The ranker's deadline check runs after the run selector's own withdrawal check.
    client.rollbacks.observe({ model: 'gfs', latestBuildId: 'replacement', rolledBackFrom: [run.manifest.buildId], activation: [1, 4] }, now);
    return now;
  };
  await expect(findLaunches(client, { ...near, radius_km: 20, days: 1 }, { ...options, now: clock })).rejects.toMatchObject({ status: 404, code: 'not-retained' });
  expect(calls.filter(path => path.includes('/launches/'))).toHaveLength(1);
});

it('does not rank a probe after cancellation or mistake a missing tile for a missing run', async () => {
  const cancelled = new AbortController(), { client } = api(good), read = client.launchTile.bind(client);
  client.launchTile = async (...args) => { const tile = await read(...args); cancelled.abort(); return tile; };
  await expect(findLaunches(client, { ...near, days: 1 }, { ...options, signal: cancelled.signal })).rejects.toMatchObject({ name: 'AbortError' });
  const missing = await find(good, {}, { leaveOut: () => true });
  expect(missing.day).toMatchObject({ kind: 'unread', launches_unread: missing.answer.launches_in_radius - missing.answer.launches_without_direction });
});

it('reads the newest run that has its launch file, and says so when none has', async () => {
  const older = copy({ buildId: '20261029T180000Z-00000000-0000-0000-0000-000000000000' });
  const { answer, day, calls } = await find(good, {}, { runs: [build, older], without: [build] });
  expect(calls.filter(path => path.includes('/launches/'))).toHaveLength(2);
  expect(day.groups[0]!.run).toBe(older.manifest.buildId);
  expect(answer.runs).toMatchObject({ [older.manifest.buildId]: { newer_run_available: true } });
  // An older run that is no longer kept is passed over, not an error.
  expect((await find(good, {}, { runs: [build, older], without: [build], gone: [older] })).answer.days).toEqual([expect.objectContaining({ kind: 'not_ready' })]);
  expect((await find(good, {}, { without: [build] })).answer.days).toEqual([expect.objectContaining({ kind: 'not_ready' })]);
});

it('excludes displaced older runs from launch fallbacks without opening them, filters before limiting, and rechecks mid-read', async () => {
  const older1 = copy({ buildId: '20261029T180000Z-00000000-0000-0000-0000-000000000002' });
  const older2 = copy({ buildId: '20261029T180000Z-00000000-0000-0000-0000-000000000001' });
  const older3 = copy({ buildId: '20261029T120000Z-00000000-0000-0000-0000-000000000000' });

  // Reproduction: displaced older GFS build with no current launch tile keeps not_ready and never requests older1.
  const rejected = await find(good, {}, { runs: [build, older1], without: [build], rolledBackFrom: [older1.manifest.buildId], activation: [1, 3] });
  expect(rejected.client.isWithdrawn('gfs', older1.manifest.buildId)).toBe(true);
  expect(rejected.answer.days).toEqual([expect.objectContaining({ kind: 'not_ready' })]);
  expect(rejected.calls.some(path => path.includes(older1.manifest.buildId))).toBe(false);

  // Filters displaced candidates BEFORE limiting to RUNS_TRIED - 1 (2 displaced runs ahead of older3 still selects older3).
  const fallback = await find(good, {}, { runs: [build, older1, older2, older3], without: [build], rolledBackFrom: [older1.manifest.buildId, older2.manifest.buildId], activation: [1, 3] });
  expect(fallback.day.groups[0]!.run).toBe(older3.manifest.buildId);
  expect(fallback.calls.some(path => path.includes(older1.manifest.buildId) || path.includes(older2.manifest.buildId))).toBe(false);

  // Discovery during pending run read rejects older1 before opening its launch tile and falls back to older2.
  const during = await find(good, {}, {
    runs: [build, older1, older2],
    without: [build],
    onRun: (id, client) => {
      if (id === older1.manifest.buildId) client.rollbacks.observe({ model: 'gfs', latestBuildId: build.manifest.buildId, rolledBackFrom: [id], activation: [1, 4] }, now);
    }
  });
  expect(during.day.groups[0]!.run).toBe(older2.manifest.buildId);
  expect(during.calls.some(path => path.includes(`${older1.manifest.buildId}/launches/`))).toBe(false);

  // Clean control: read the older manifest and its tile once each.
  const clean = await find(good, {}, { runs: [build, older1], without: [build] });
  expect(clean.day.groups[0]!.run).toBe(older1.manifest.buildId);
  expect(clean.calls.filter(path => path.endsWith('/latest'))).toHaveLength(1);
  expect(clean.calls.filter(path => path.includes(older1.manifest.buildId))).toHaveLength(2);
});

it('ranks launches past a regional model\'s edge on their own, from the global model', async () => {
  const regional = copy({ model: 'icon-eu', buildId: build.manifest.buildId.replace(/.$/, '1') });
  const { answer, day, calls } = await find(good, {}, { runs: [regional, build], leaveOut: (run, launch) => run === regional && launch.lat > 46.525 });
  expect(calls.filter(path => path.includes('/launches/'))).toHaveLength(2);
  expect(day.groups.map(group => group.model)).toEqual(['icon-eu', 'gfs']);
  expect(day.groups[1]!.launches.every(launch => launch.lat > 46.525)).toBe(true);
  expect(Object.values(answer.runs).map(run => run.model).sort()).toEqual(['gfs', 'icon-eu']);
  expect(Object.values(answer.runs).some(run => 'newer_run_available' in run)).toBe(false);
  expect(day).not.toHaveProperty('launches_unread');
});

it('discards the global probe when only a different tile needs the fallback', async () => {
  const regional = copy({ model: 'icon-eu', buildId: build.manifest.buildId.replace(/.$/, '1') });
  const { day, calls } = await find(good, { radius_km: 20 }, {
    runs: [regional, build], leaveOut: (run, { lat, lon }) => run === regional && launchTileAt(lat, lon).x !== 135
  });
  const global = calls.filter(path => path.includes('/gfs/') && path.includes('/launches/'));
  expect(global[0]).toMatch(/8\/135\/90$/);
  expect(global[1]).not.toBe(global[0]);
  expect(day.groups.map(group => group.model)).toEqual(['icon-eu', 'gfs']);
  expect(day).not.toHaveProperty('launches_unread');
});

it('reads the global model where the regional run has no launch file, or cannot rate the launch', async () => {
  const regional = copy({ model: 'icon-eu', buildId: build.manifest.buildId.replace(/.$/, '1') }), runs = [regional, build];
  expect((await find(good, {}, { runs, without: [regional] })).day.groups.map(group => group.model)).toEqual(['gfs']);
  const edge = await find(good, {}, { runs, unrated: (run, launch) => run === regional && launch.lat > 46.525 });
  expect(edge.day.groups.map(group => group.model)).toEqual(['icon-eu', 'gfs']);
  expect(edge.day.groups[0]!.kept_out).not.toHaveProperty('unchecked');
  // The global model failing costs only its own launches.
  const alone = await find(good, {}, { runs, leaveOut: (run, launch) => run === regional && launch.lat > 46.525, failLatest: 'gfs' });
  expect(alone.day).toMatchObject({ launches_unread: expect.any(Number), groups: [{ model: 'icon-eu' }] });
  const days = await find(good, { days: 3 }, { runs, failLatest: 'gfs' });
  expect(days.answer.days[0]).toMatchObject({ kind: 'map' });
});

it('tells a day it could not read from one without a launch file', async () => {
  const regional = copy({ model: 'icon-eu', buildId: build.manifest.buildId.replace(/.$/, '1') }), runs = [regional, build];
  await expect(find(good, {}, { runs, without: [regional], failLatest: 'gfs' })).rejects.toThrow();
  // Time runs out before the global model is asked: it may well have the day.
  const { client, calls } = api(good, { runs, without: [regional] });
  const slow = await findLaunches(client, { ...near, days: 1 }, { ...options, now: () => calls.some(path => path.includes('/launches/')) ? now + 26_000 : now });
  expect(slow.days.map(day => day.kind)).toEqual(['unread']);
});

it('ranks fog behind clear air, and marks a guessed facing', async () => {
  // Fog until 11:00 local, near calm: the clearer hours after it are the window's.
  const { day } = await find((frame, at) => { calm(frame, at); if (utcHour(frame) < 11) { if (frame.layers.visibility) frame.layers.visibility.value = 300; if (frame.layers['wind-gust-10m']) frame.layers['wind-gust-10m'].value = 3; } }, { goal: 'mellow' });
  expect(day.groups[0]!.launches[0]).toMatchObject({ windows: [{ from: '07:00', best_hour: '12:00', min_visibility_m: 300 }] });
  // The summer launch's facing is a guess: it never comes before its neighbour's known one, and says so.
  const known = (await find(good)).day.groups[0]!.launches.find(launch => launch.name === 'Muottas Muragl');
  expect(known!.also_within_3_km).toContainEqual({ name: 'Muottas Muragl Sommer Startplatz Gleitschirm', good: ['S', 'SW'], estimated_from_terrain: true });
  // Only it within reach (the rest are left out): the wind fits it and does not come from the side.
  const alone = await find(good, {}, { leaveOut: (_, launch) => !launch.windEstimated });
  expect(alone.day.groups[0]!.launches.length).toBeGreaterThan(0);
  for (const launch of alone.day.groups[0]!.launches) expect(launch).toMatchObject({ wind_directions: { estimated_from_terrain: true }, windows: [{ launch_fit: 'estimated', cross_hours: [] }] });
});

it('ranks fog all day last for mellow', async () => {
  const { day } = await find((frame, at) => {
    calm(frame, at);
    const foggy = at.lat < 46.49, speed = foggy ? 0.5 : 1.2;
    if (foggy && frame.layers.visibility) frame.layers.visibility.value = 200;
    for (const layer of ['wind-10m-u', 'wind-10m-v'] as const) if (frame.layers[layer]) frame.layers[layer].value! *= speed;
  }, { goal: 'mellow' }), foggy = day.groups[0]!.launches.map(({ lat }) => lat < 46.49);
  expect(foggy).toContain(true);
  expect(foggy).toContain(false);
  expect(foggy.indexOf(true)).toBeGreaterThan(foggy.lastIndexOf(false));
});

/** A run whose map ends at 13:00 local; the day's later points stay in it without the map. */
const short = () => {
  const run = fixtureProfileBuild({ frameHours: [...Array.from({ length: 24 }, (_, i) => i + 1), 27, 30], mapFrameCount: 12 });
  run.manifest.mapData = build.manifest.mapData;
  return run;
};
it('names a storm past the end of the hourly map', async () => {
  const { day } = await find((frame, at) => { good(frame, at); if (utcHour(frame) >= 15 && frame.layers['storm-level']) Object.assign(frame.layers['storm-level'], { value: 2, status: 'valid' }); }, {}, { runs: [short()] });
  const [launch] = day.groups[0]!.launches;
  expect(launch).toMatchObject({ windows: [{ to: '13:00', hour_after: 'hourly-forecast-ends' }], hazard_hours: { storm: expect.arrayContaining(['16:00']) }, unchecked_hours: expect.arrayContaining(['14:00']) });
  expect(day.groups[0]).toMatchObject({ kind: 'map', partial_day: true, hourly_until: '13:00', launches_with_hazard_hours: { storm: day.groups[0]!.launches_read } });
});

it('passes over an earlier run that stops before the afternoon, and marks daylight the hourly map misses', async () => {
  const mapTo = (hours: number, changes: Partial<PinnedBuild['manifest']>, tail = [27, 30]) => {
    const short = fixtureProfileBuild({ frameHours: [...Array.from({ length: hours }, (_, i) => i + 1), ...tail.filter(hour => hour > hours)], mapFrameCount: hours });
    short.manifest.mapData = build.manifest.mapData;
    return changes.buildId ? { ...short, manifest: { ...JSON.parse(JSON.stringify(short.manifest).replaceAll(short.manifest.buildId, changes.buildId)) as typeof short.manifest } } : short;
  };
  // The newest run has no launch file; the one before it ends at 07:00 local.
  const older = mapTo(6, { buildId: '20261029T180000Z-00000000-0000-0000-0000-000000000000' });
  expect((await find(good, {}, { runs: [build, older], without: [build] })).answer.days).toEqual([expect.objectContaining({ kind: 'not_ready' })]);
  // The map ends at 15:00 local, and the next point comes after sunset.
  const evening = (await find(good, {}, { runs: [mapTo(14, {}, [17])] })).day.groups[0]!;
  expect(evening).toMatchObject({ partial_day: true, hourly_until: '15:00', launches: expect.arrayContaining([expect.objectContaining({ windows: [expect.objectContaining({ to: '15:00', hour_after: 'hourly-forecast-ends' })] })]) });
});

it('answers with what it has when time or requests run out', async () => {
  const wide = { radius_km: 20 }, all = (await find(good, wide)).day.groups[0]!.launches_read;
  const capped = async (limit: number) => {
    const { client, calls } = api(good), read = client.launchTile.bind(client);
    client.launchTile = async (...args) => limit-- > 0 ? read(...args) : Promise.reject(new UpstreamLimitError());
    const day = (await findLaunches(client, { ...near, ...wide, days: 1 }, options)).days[0] as { launches_unread?: number; groups: { launches_read: number }[] };
    const paths = calls.filter(path => path.includes('/launches/'));
    expect(new Set(paths).size).toBe(paths.length);
    return day;
  };
  const spent = await capped(1);
  expect((await capped(2)).groups[0]!.launches_read).toBeGreaterThan(spent.groups[0]!.launches_read);
  expect(spent.groups[0]!.launches_read + spent.launches_unread!).toBe(all);
  expect(spent.launches_unread).toBeGreaterThan(0);
  // Nor is an older run opened after it.
  const older = copy({ buildId: '20261029T180000Z-00000000-0000-0000-0000-000000000000' }), none = api(good, { runs: [build, older], without: [build] });
  const late = await findLaunches(none.client, { ...near, days: 1 }, { ...options, now: () => none.calls.some(path => path.includes('/launches/')) ? now + 26_000 : now });
  expect(late.days.map(day => day.kind)).toEqual(['unread']);
  expect(none.calls.some(path => path.includes(older.manifest.buildId))).toBe(false);
  // The clock passes the deadline once the run is open: no tile is asked for after it.
  const slow = api(good);
  const answer = await findLaunches(slow.client, { ...near, ...wide, days: 1 }, { ...options, now: () => slow.calls.some(path => path.includes('/launches/')) ? now + 26_000 : now });
  expect(slow.calls.filter(path => path.includes('/launches/'))).toHaveLength(1);
  expect(answer.days).toEqual([expect.objectContaining({ kind: 'unread', launches_unread: all })]);
});

it('offers nothing after sunset', async () => {
  // Sunset is 17:08 local: at 16:50 the 16:00 hour still stands, at 17:20 the 17:00 one does not.
  const [before] = (await find(good, {}, undefined, Date.parse('2026-10-30T15:50:00Z'))).day.groups, [after] = (await find(good, {}, undefined, Date.parse('2026-10-30T16:20:00Z'))).day.groups;
  expect(before!.launches[0]).toMatchObject({ sunset: '17:08' });
  expect(after).toMatchObject({ launches: [], kept_out: { 'no-daylight-left': after!.launches_read } });
});

it('cuts off live windows at exact sunset in the Alpine fixture', async () => {
  const launches = (await nearbyLaunches(options.appOrigin, place, 13, undefined, signal)).launches.filter(launch => launch.wind);
  const target = launches.find(launch => launch.name.startsWith('Alp Languard')) ?? launches[0]!;
  const cell = { lat: Math.round(target.lat * 10) / 10, lon: Math.round(target.lon * 10) / 10 };
  const exactSunset = siteDay(near.date, 'Europe/Zurich', cell).sun!.sunset;
  const { client } = api(good);
  const runAt = async (clock: number) =>
    ((await findLaunches(client, { ...near, lat: target.lat, lon: target.lon, radius_km: 1, days: 1 }, { ...options, now: () => clock })).days[0] as Extract<Awaited<ReturnType<typeof findLaunches>>['days'][number], { groups: unknown }>).groups[0]!;
  const atBefore = await runAt(exactSunset - 1000);
  const atSunset = await runAt(exactSunset);
  const atAfter = await runAt(exactSunset + 1000);
  expect(atBefore.launches.some(launch => 'windows' in launch && launch.windows.some(window => 'from' in window && window.from === '17:00' && window.to === '17:00'))).toBe(true);
  for (const ended of [atSunset, atAfter]) {
    expect(ended).toMatchObject({ launches: [], launches_with_window: 0, kept_out: { 'no-daylight-left': ended.launches_read } });
  }
});

it('names the hours a window turns cross, and low visibility', async () => {
  // The wind veers from south-west to west at 13:00 local.
  const { day } = await find(and(({ layers, validTime }) => {
    if (new Date(validTime).getUTCHours() < 12) return;
    if (layers['wind-10m-u']) layers['wind-10m-u'].value = 5;
    if (layers['wind-10m-v']) layers['wind-10m-v'].value = 0;
    if (layers.visibility) Object.assign(layers.visibility, { value: 900, status: 'valid' });
  }));
  const [launch] = day.groups[0]!.launches.filter(({ wind_directions }) => wind_directions.good.join() === 'SW' && wind_directions.possible.includes('W'));
  expect(launch).toMatchObject({ windows: [{ cross_hours: expect.arrayContaining(['13:00', '14:00']) }] });
  const [window] = (launch as unknown as { windows: { cross_hours: string[]; gusty_hours: string[] }[] }).windows;
  expect(window).toMatchObject({ min_visibility_m: 900, gusty_hours: [] });
  expect(window!.cross_hours).not.toContain('12:00');
  // Gusts rising in a steady wind are not a wind from the side.
  const gusty = (await find(and((frame) => { if (utcHour(frame) >= 12 && frame.layers['wind-gust-10m']) frame.layers['wind-gust-10m'].value = 9; }))).day.groups[0]!.launches[0];
  expect(gusty).toMatchObject({ windows: [{ cross_hours: [], gusty_hours: expect.arrayContaining(['13:00']) }] });
});

it('counts the launches it could not read, and one failed tile does not cost the answer', async () => {
  const { day } = await find(good, {}, { leaveOut: (_, launch) => launch.lat > 46.525 });
  expect(day).toMatchObject({ launches_unread: expect.any(Number) });
  // 20 km reaches a second column of tiles, which fails.
  const wide = await find(good, { radius_km: 20 }, { failTile: x => x !== launchTileAt(place.lat, place.lon).x });
  // The nearest tile is the one that tells a run has its launch file: its failure costs no more than another's.
  const nearest = await find(good, { radius_km: 20 }, { failTile: x => x === launchTileAt(place.lat, place.lon).x });
  expect(nearest.day.groups[0]!.launches_read).toBeGreaterThan(0);
  const { launches_in_radius, launches_without_direction } = wide.answer;
  expect(wide.day.groups[0]!.launches_read + (wide.day as { launches_unread?: number }).launches_unread!).toBe(launches_in_radius - launches_without_direction);
  expect(wide.day.groups[0]!.launches.length).toBeGreaterThan(0);
  await expect(find(good, {}, { failTile: () => true })).rejects.toThrow();
});

it('answers through the server, small, once and without nulls', async () => {
  const { client } = api(good), handler = createMcpHandler(() => createServer({ appOrigin: options.appOrigin, now: () => now, gate: async work => ({ value: await work(client) }) }), { responseMode: 'json', maxSubscriptions: 0, keepAliveMs: 0 });
  const response = await handler.fetch(new Request('https://mcp.test/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'find', arguments: { ...near, days: 3 } } }) }));
  const text = await response.text(), { result } = JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text) as { result: { isError?: boolean; content: { text: string }[]; structuredContent?: unknown } };
  expect(result.isError, result.content[0]!.text).toBeFalsy();
  expect(result.structuredContent).toBeUndefined();
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(Buffer.byteLength(result.content[0]!.text) * 1.2);
  expect(result.content[0]!.text).not.toContain('null');
  expect(result.content[0]!.text.length).toBeLessThan(12_000);
});

/** The site files with every section edited. */
const siteFiles = (edit: (section: Record<string, unknown>) => void, tilesFail = false) => vi.fn(async (url: string) => {
  const { pathname } = new URL(url);
  if (tilesFail && !pathname.endsWith('/index.json')) return new Response('', { status: 503 });
  const body = JSON.parse(readFileSync(new URL(`../../preview/public${pathname}`, import.meta.url), 'utf8')) as Record<string, Record<string, unknown> | undefined>;
  if (!pathname.endsWith('/index.json')) for (const section of [body.osm, body.pge]) if (section) edit(section);
  return new Response(pathname.endsWith('/index.json') ? readFileSync(new URL(`../../preview/public${pathname}`, import.meta.url)) : JSON.stringify(body));
});
/** Another release of the app each time, so nothing is held from an earlier call. */
const release = (() => { let n = 0; return () => `https://release-${n++}.test`; })();

/** A launch that faces south-west; the wind there is 5 m/s (18 km/h) from 217 degrees. */
const languard = async () => (await nearbyLaunches(options.appOrigin, place, 20, undefined, signal)).launches.find(launch => launch.name === 'Alp Languard-2550')!;
const pointAt = async (edit: Edit, request: Partial<Parameters<typeof pointForecast>[1]> = {}, at = now) => {
  const { lat, lon } = await languard();
  const answer = await pointForecast(api(edit, { runs: [runFor(request)] }).client, { lat, lon, model: 'gfs', date: near.date, days: 1, ...request }, { ...options, now: () => at });
  return { answer, day: answer.days[0] as Extract<(typeof answer.days)[number], { kind: 'map' | 'outlook' }> };
};
const reasonsOf = ({ day }: Awaited<ReturnType<typeof pointAt>>) => [...new Set(day.hours!.flatMap(hour => (hour as { reasons?: string[] }).reasons ?? []))];
const spans = ({ day }: Awaited<ReturnType<typeof pointAt>>) => (day.windows as { from: string; to: string }[]).map(({ from, to }) => `${from}-${to}`);

it('gives point the same windows as find in fog, late in the day and under the same limits', async () => {
  const foggy = and(frame => {
    if (utcHour(frame) < 11 && frame.layers.visibility) frame.layers.visibility.value = 800;
    if (utcHour(frame) === 13 && frame.layers['wind-gust-10m']) frame.layers['wind-gust-10m'].value = 9;
  });
  const rules = { goal: 'soaring', limits: { max_gust_kmh: 30, wind_from_deg: 180, wind_to_deg: 270 }, between: { from: '09:00', to: '16:00' } } as const;
  for (const at of [now, Date.parse(`${near.date}T10:30:00Z`)]) for (const request of [{}, rules]) {
    const { day, answer } = await find(foggy, request, undefined, at), launch = day.groups[0]!.launches[0]! as unknown as { lat: number; lon: number; windows: unknown[] };
    expect(launch.windows.length).toBeGreaterThan(0);
    const point = await pointAt(foggy, { lat: launch.lat, lon: launch.lon, ...request }, at);
    expect(point.day.windows).toEqual(launch.windows);
    for (const { applied } of [answer, point.answer] as { applied?: unknown }[]) expect(applied).toEqual(request === rules ? { limits: rules.limits, between: rules.between } : undefined);
  }
});

it('keeps hours outside the pilot\'s limits out, by name and never as a hazard', async () => {
  // A 28.8 km/h gust from 14:00 local, wind from 217 degrees at 18 km/h, 3500 m of lift over a 2550 m launch.
  const gusty = and(frame => { if (utcHour(frame) >= 13 && frame.layers['wind-gust-10m']) frame.layers['wind-gust-10m'].value = 8; });
  const base = await pointAt(gusty);
  expect(base.answer).toMatchObject({ launch: { name: 'Alp Languard-2550', wind_directions: { good: ['SW'] } }, launch_wind_direction: 'checked' });
  expect(base.answer.not_assessed).not.toContain('launch-fit');
  const gust = await pointAt(gusty, { limits: { max_gust_kmh: 25 } });
  expect(spans(gust)[0]!.split('-')[1]).toBe('13:00');
  expect(gust.day.hours!.find(hour => hour.local_time === '14:00')).toMatchObject({ checked: 'clear', hazards: [], reasons: ['over-your-gust'] });
  expect(gust.day.windows).toMatchObject([{ hour_after: 'over-your-gust' }]);
  for (const [limits, reason] of [
    [{ max_wind_kmh: 15 }, 'over-your-wind'], [{ max_climb_mps: 0 }, 'over-your-climb'], [{ min_lift_above_launch_m: 1000 }, 'lift-under-your-minimum'],
    [{ wind_from_deg: 315, wind_to_deg: 45 }, 'wind-outside-your-directions']
  ] as const) {
    const none = await pointAt(gusty, { limits });
    expect(none.day.windows, reason).toEqual([]);
    expect(none.day).toMatchObject({ kept_out: reason });
  }
  // A sector through north that holds the wind, and numbers it just meets.
  for (const limits of [{ wind_from_deg: 200, wind_to_deg: 20 }, { min_lift_above_launch_m: 950 }, { max_gust_kmh: 28.8 }]) expect(spans(await pointAt(gusty, { limits })), JSON.stringify(limits)).toEqual(spans(base));
});

it('never passes a limit it could not read, and gives calm air no direction', async () => {
  const without = (...layers: LayerId[]) => and(frame => { for (const layer of layers) if (frame.layers[layer]) Object.assign(frame.layers[layer], { value: null, status: 'unavailable' }); });
  const unread = await pointAt(without('wind-gust-10m'), { limits: { max_gust_kmh: 40 } });
  expect(unread.day).toMatchObject({ windows: [], kept_out: 'unchecked' });
  // An outlook day counts without its lift, but not under a limit that needs it.
  const outlook = { date: '2026-11-01', launch_altitude_msl_m: 1500 }, noLift = without('usable-lift-msl', 'usable-lift-agl');
  expect((await pointAt(noLift, outlook)).day).toMatchObject({ kind: 'outlook', early_look: { missing_checks: expect.arrayContaining(['launch-gust', 'climb', 'lift-top']) } });
  for (const limits of [{ max_climb_mps: 5 }, { min_lift_above_launch_m: 0 }]) {
    const { day } = await pointAt(noLift, { ...outlook, limits });
    expect(day, JSON.stringify(limits)).toMatchObject({ kept_out: 'unchecked' });
    expect(day).not.toHaveProperty('early_look');
  }
  const calm = await pointAt(and(frame => { for (const layer of ['wind-10m-u', 'wind-10m-v'] as const) if (frame.layers[layer]) frame.layers[layer].value = 0.5; }), { limits: { wind_from_deg: 0, wind_to_deg: 90 } });
  expect(calm.day.windows).toHaveLength(1);
});

it('tests the wind 750 m up where the launch stands clear of the model\'s ground', async () => {
  const day = (await pointAt(good, { limits: { max_wind_kmh: 20 } })), aloft = day.day.hours!.find(hour => hour.local_time === '12:00')!.wind_750m_above_model_ground!.mps! * 3.6;
  expect(day.day).toMatchObject({ launch_wind_uncertain: true });
  expect(reasonsOf(day).includes('wind-aloft-over-your-wind')).toBe(aloft > 20);
  // No gust is below the mean wind.
  expect(reasonsOf(await pointAt(good, { limits: { max_gust_kmh: 25 } })).includes('wind-aloft-over-your-gust')).toBe(aloft > 25);
  // On the model's ground the 10 m wind is the launch's, and a limit it just meets is kept.
  const level = await pointAt(good, { limits: { max_wind_kmh: 18.1 }, launch_altitude_msl_m: 1500 });
  expect(reasonsOf(level)).not.toContain('wind-aloft-over-your-wind');
  expect(level.day.windows).toHaveLength(1);
});

it('calls a hazard hour unchecked only when an input was not read', async () => {
  // 57.6 km/h gusts at 16:00 local; then the same hour with its rain unread.
  const gusts = and(frame => { if (utcHour(frame) === 15 && frame.layers['wind-gust-10m']) frame.layers['wind-gust-10m'].value = 16; });
  const hourAt = async (edit: Edit) => (await pointAt(edit)).day.hours!.find(hour => hour.local_time === '16:00') as { reasons?: string[]; missing_checks: string[] };
  expect(await hourAt(gusts)).toMatchObject({ checked: 'warning', hazards: ['gusts'], missing_checks: [], reasons: ['gusts', 'gusts-over-launch-limit'] });
  const dry = and((frame, launch) => { gusts(frame, launch); if (utcHour(frame) === 15 && frame.layers['precip-rate']) Object.assign(frame.layers['precip-rate'], { value: null, status: 'unavailable' }); });
  const unread = await hourAt(dry);
  expect(unread.missing_checks).toContain('rain');
  expect(unread.reasons).toEqual(['gusts', 'gusts-over-launch-limit', 'unchecked']);
});

it('keeps to the asked hours, and still says what comes after them', async () => {
  const storm = and(frame => { if (utcHour(frame) === 15 && frame.layers['wind-gust-10m']) frame.layers['wind-gust-10m'].value = 16; });
  expect(await pointAt(storm, { between: { from: '10:00', to: '13:00' } })).toMatchObject({ day: { windows: [{ from: '10:00', to: '12:00', hour_before: 'outside-your-hours', hour_after: 'outside-your-hours' }] } });
  const late = await pointAt(storm, { between: { from: '14:00', to: '16:00' } });
  expect(late.day).toMatchObject({ windows: [{ from: '14:00', to: '15:00', hour_after: 'gusts' }], summary: { hazard_hours: { gusts: ['16:00'] } } });
  expect((await pointAt(storm, { between: { from: '03:00', to: '05:00' } })).day).toMatchObject({ windows: [], kept_out: 'no-forecast-in-your-hours' });
  // Between an outlook day's points: 13:00 and 16:00.
  expect((await pointAt(good, { date: '2026-11-01', between: { from: '14:00', to: '16:00' } })).day).toMatchObject({ kind: 'outlook', kept_out: 'no-forecast-in-your-hours' });
});

it('replaces one mellow number with the pilot\'s', async () => {
  const breezy = and(frame => { if (frame.layers['thermal-velocity']) frame.layers['thermal-velocity'].value = 0.8; });
  expect((await pointAt(breezy, { goal: 'mellow', launch_altitude_msl_m: 1500 })).day).toMatchObject({ windows: [], kept_out: 'above-mellow-limits' });
  const own = await pointAt(breezy, { goal: 'mellow', launch_altitude_msl_m: 1500, limits: { max_wind_kmh: 20, max_gust_kmh: 25 } });
  expect(own.day.windows).toHaveLength(1);
});

it('ranks cross-country days and launches by how long and how strong the lift stays', async () => {
  type Xc = { windows: { from: string; to: string }[]; xc?: Record<string, unknown> };
  const stars = (at: (hour: number, day: number) => number): Edit => and((frame) => { if (frame.layers['star-rating']) frame.layers['star-rating'].value = at(utcHour(frame), new Date(frame.validTime).getUTCDate()); });
  const xc = async (edit: Edit, request: object = {}) => (await pointAt(edit, { launch_altitude_msl_m: 1500, goal: 'xc', ...request })).day as unknown as Xc;
  // The same launch hours as soaring; weak hours lengthen the run and add nothing to its score.
  const day = stars(hour => hour === 10 ? 4 : hour === 11 ? 3 : 1), flown = await xc(day);
  expect(flown.windows).toEqual((await pointAt(day, { launch_altitude_msl_m: 1500 })).day.windows);
  expect(flown.xc).toMatchObject({ score: 5, start: flown.windows[0]!.from, end: flown.windows[0]!.to, good: { from: '11:00', to: '12:00', hours: 2 }, max_lift_above_launch_m: 2000, ended_by: 'daylight' });
  const late = (change: Edit) => and((frame, at) => { if (utcHour(frame) >= 12) change(frame, at); }), end = flown.xc!.end;
  // Wind that turns on the launch does not end a flight; a storm, no lift, and more wind than the pilot takes do.
  const turned = await xc(late(({ layers }) => { for (const layer of ['wind-10m-u', 'wind-10m-v'] as const) if (layers[layer]?.value) layers[layer].value *= -1; }));
  expect(turned).toMatchObject({ windows: [{ to: '12:00', hour_after: 'tailwind' }], xc: { end, ended_by: 'daylight' } });
  expect((await xc(late(({ layers }) => { if (layers['storm-level']) layers['storm-level'].value = 2; }))).xc).toMatchObject({ end: '12:00', ended_by: 'storm' });
  expect((await xc(late(({ layers }) => { if (layers['star-rating']) layers['star-rating'].value = 0; }))).xc).toMatchObject({ end: '12:00', ended_by: 'no-soarable-lift' });
  const gusty = late(({ layers }) => { if (layers['wind-gust-10m']) layers['wind-gust-10m'].value = 8; });
  expect((await xc(gusty)).xc).toMatchObject({ end });
  expect((await xc(gusty, { limits: { max_gust_kmh: 25 } })).xc).toMatchObject({ end: '12:00', ended_by: 'over-your-gust' });
  // Every other reason that only keeps a pilot from taking off, as the window names it.
  const wind = (u: number, v: number, aloft = 1) => late(({ layers, profile }) => {
    if (layers['wind-10m-u']) layers['wind-10m-u'].value = u; if (layers['wind-10m-v']) layers['wind-10m-v'].value = v;
    for (const level of profile?.levels ?? []) if (level.uWindMps !== null && level.vWindMps !== null) { level.uWindMps *= aloft; level.vWindMps *= aloft; }
  });
  for (const [reason, edit, request] of [
    ['light-tailwind', wind(-1.5, -1.5)], ['wind-aloft-from-behind', wind(3, 4, -1)], ['wind-aloft-over-launch-limit', wind(3, 4, 1.7)],
    ['under-your-wind', wind(1, 1), { limits: { min_wind_kmh: 10 } }], ['wind-outside-your-directions', wind(0, 5), { limits: { wind_from_deg: 200, wind_to_deg: 270 } }]
  ] as [string, Edit, object?][]) expect(await xc(edit, request), reason).toMatchObject({ windows: [{ to: '12:00', hour_after: reason }], xc: { end, ended_by: 'daylight' } });
  // Good hours belong to the flight that gets to them: from the last launch or the hour after it, over one weak hour, not two, and not in fog.
  const flight = async (closes: number, at: (hour: number) => number, more: Edit = () => {}) => (await xc((frame, spot) => {
    stars(at)(frame, spot); more(frame, spot);
    if (utcHour(frame) >= closes) for (const layer of ['wind-10m-u', 'wind-10m-v'] as const) if (frame.layers[layer]?.value) frame.layers[layer].value *= -1;
  })).xc;
  const missed = await flight(8, hour => hour < 9 ? 0.5 : 4);
  expect(missed).toMatchObject({ score: 0, end });
  expect(missed).not.toHaveProperty('good');
  expect(await flight(9, hour => hour < 9 ? 1 : 4)).toMatchObject({ good: { from: '10:00' } });
  expect(await flight(10, hour => hour === 10 || hour === 12 || hour === 13 ? 1 : 4)).toMatchObject({ good: { to: '12:00' }, end });
  expect(await flight(24, () => 4, frame => { if (utcHour(frame) < 9 && frame.layers.visibility) frame.layers.visibility.value = 500; })).toMatchObject({ start: '07:00', good: { from: '10:00' } });
  // Two windows: the one with the better hours after it, though the other has the best hour.
  const split = await xc(stars(hour => hour === 7 ? 5 : hour > 9 && hour < 13 ? 4 : 0));
  expect(split).toMatchObject({ windows: [{ from: '08:00' }, { from: '11:00' }], xc: { score: 9, start: '11:00' } });
  // Launches rank by it, and find says what point says.
  const spread: Edit = and((frame, { lat }) => { if (frame.layers['star-rating']) frame.layers['star-rating'].value = lat > 46.489 && lat < 46.49 ? 2.5 : utcHour(frame) === 11 ? 4.5 : 1; });
  const [best] = (await find(spread, { goal: 'xc' })).day.groups[0]!.launches as unknown as ({ name: string; lat: number; lon: number } & Xc)[];
  expect(best!.name).toBe('Alp Languard-2550');
  expect((await find(spread)).day.groups[0]!.launches[0]!.name).not.toBe('Alp Languard-2550');
  // Early looks from the global model neither rank nor outvote the day the regional one maps.
  const mapped = fixtureProfileBuild({ frameHours: Array.from({ length: 42 }, (_, i) => i + 1), mapFrameCount: 42 });
  mapped.manifest.mapData = build.manifest.mapData;
  const regional = copy({ model: 'icon-eu', buildId: build.manifest.buildId.replace(/.$/, '1') }, mapped), better = and((frame) => { if (frame.layers['star-rating'] && frame.validTime > '2026-10-31') frame.layers['star-rating'].value = 4; });
  const week = await find(better, { goal: 'xc', days: 7 }, { runs: [regional, build] });
  expect(week.answer.days.slice(0, 5).map(day => day.kind)).toEqual(['map', 'map', 'early_look', 'early_look', 'early_look']);
  expect(week.answer).toMatchObject({ goal: 'xc', days_ranked: ['2026-10-31', '2026-10-30'] });
  // Cut off by the end of the hourly map, a day is not ranked.
  const cut = await pointForecast(api(good, { runs: [short()] }).client, { lat: best!.lat, lon: best!.lon, model: 'gfs', date: near.date, days: 2, goal: 'xc' }, options);
  expect(cut.days[0]).toMatchObject({ xc: { end: '13:00', ended_by: 'hourly-forecast-ends', score: expect.any(Number) } });
  expect(cut).not.toHaveProperty('days_ranked');
  expect((await pointAt(spread, { lat: best!.lat, lon: best!.lon, goal: 'xc' })).day).toMatchObject({ windows: best!.windows, xc: best!.xc });
});

it('finds the hours the wind fits a slope, without stars or lift', async () => {
  // 18 km/h on a south-west launch at 1500 m, no stars and the lift under it.
  const windy = and(({ layers }) => { if (layers['star-rating']) layers['star-rating'].value = 0; if (layers['usable-lift-msl']) layers['usable-lift-msl'].value = 1400; });
  const wind = (limits: object) => ({ goal: 'wind', launch_altitude_msl_m: 1500, limits } as const);
  const fits = await pointAt(windy, wind({ min_wind_kmh: 17 }));
  expect(fits.day.windows).toMatchObject([{ launch_fit: 'on', stars: 0 }]);
  expect(fits.answer.not_assessed).toContain('ridge-lift');
  expect((await pointAt(windy, wind({ min_wind_kmh: 19 }))).day).toMatchObject({ windows: [], kept_out: 'under-your-wind' });
  // The launch check and the hazards still hold.
  const turned = and(({ layers }) => { for (const layer of ['wind-10m-u', 'wind-10m-v'] as const) if (layers[layer]?.value) layers[layer].value *= -1; });
  expect((await pointAt(turned, wind({ min_wind_kmh: 10 }))).day).toMatchObject({ windows: [], kept_out: 'tailwind' });
  expect(spans(await pointAt(and(frame => { windy(frame, place); if (utcHour(frame) >= 12 && frame.layers['wind-gust-10m']) frame.layers['wind-gust-10m'].value = 16; }), wind({ min_wind_kmh: 10 })))[0]).toMatch(/-12:00$/);
  // From an unknown side the wind says nothing.
  const dune = { lat: 46.2, lon: 10.35 };
  // A tow field takes any wind: it has no face.
  vi.stubGlobal('fetch', siteFiles(section => { const { wind: sectors } = section as { wind?: number[] }; if (sectors) section.wind = sectors.map(() => 0xaaaa); }));
  const tow = { ...options, appOrigin: release() }, { lat, lon } = await languard(), field = { lat, lon, model: 'gfs', date: near.date, days: 1, ...wind({ min_wind_kmh: 10 }) } as const;
  expect(await pointForecast(api(windy).client, field, tow)).toMatchObject({ days: [{ windows: [], kept_out: 'direction-not-known' }] });
  // Given a side by the pilot, it is judged by that alone, and says so.
  expect(await pointForecast(api(windy).client, { ...field, limits: { min_wind_kmh: 10, wind_from_deg: 180, wind_to_deg: 270 } }, tow)).toMatchObject({ launch_wind_direction: 'your_directions', not_assessed: expect.arrayContaining(['launch-fit']), days: [{ windows: [{ launch_fit: 'not_checked' }] }] });
  expect(await findLaunches(api(windy).client, { ...near, days: 1, goal: 'wind', limits: { min_wind_kmh: 10, wind_from_deg: 180, wind_to_deg: 270 } }, tow)).toMatchObject({ days: [], reason: 'no_launch_with_known_direction' });
  expect((await pointAt(windy, { ...dune, ...wind({ min_wind_kmh: 10 }) })).day).toMatchObject({ windows: [], kept_out: 'direction-not-known' });
  expect((await pointAt(windy, { ...dune, ...wind({ min_wind_kmh: 10, wind_from_deg: 180, wind_to_deg: 270 }) })).day.windows).toHaveLength(1);
});

it('ranks steady wind first, names the hour nearest to enough of it, and agrees with point', async () => {
  const request = { goal: 'wind', limits: { min_wind_kmh: 15 } } as const;
  const steady = and((frame, { lat }) => { if (frame.layers['wind-gust-10m']) frame.layers['wind-gust-10m'].value = lat > 46.489 && lat < 46.49 || utcHour(frame) === 11 ? 5.2 : 7.5; }), { day } = await find(steady, request), [best] = day.groups[0]!.launches as unknown as { name: string; lat: number; lon: number; windows: unknown[] }[];
  expect(best).toMatchObject({ name: 'Alp Languard-2550' });
  expect((await pointAt(steady, { lat: best!.lat, lon: best!.lon, ...request })).day.windows).toEqual(best!.windows);
  // Low cumulus over the hill costs rank; low lift does not.
  const scored = async (edit: Edit) => (await find(edit, request)).day.groups[0]!.launches.map(({ name }) => name);
  expect(await scored(and((frame, { lat }) => { if (frame.layers['thermal-velocity']) frame.layers['thermal-velocity'].support = SUPPORT_CUMULUS; if (frame.layers['surface-lcl-msl']) frame.layers['surface-lcl-msl'].value = lat > 46.489 && lat < 46.49 ? 2600 : 4000; }))).not.toContain('Alp Languard-2550');
  // Steady is the gust over the mean, not the least gust.
  const rising = and(frame => { const more = utcHour(frame) === 12 ? 1.4 : 1; for (const layer of ['wind-10m-u', 'wind-10m-v'] as const) if (frame.layers[layer]?.value) frame.layers[layer].value *= more; if (frame.layers['wind-gust-10m']) frame.layers['wind-gust-10m'].value = more > 1 ? 7.2 : 6.5; });
  expect((await pointAt(rising, request)).day.windows).toMatchObject([{ best_hour: '13:00' }]);
  const weak = and(frame => { for (const layer of ['wind-10m-u', 'wind-10m-v'] as const) if (frame.layers[layer]?.value) frame.layers[layer].value *= utcHour(frame) === 13 ? 0.8 : 0.6; });
  expect((await find(weak, request)).day.groups[0]).toMatchObject({ launches: [], closest_hour: { local_time: '14:00', kept_out: 'under-your-wind' } });
});

it('judges a place of no known launch by the wind\'s strength, and says what it did not check', async () => {
  const away = { lat: 46.2, lon: 10.35 }, quiet = await pointAt(good, away);
  expect(quiet.answer).toMatchObject({ launch: { none_within_100_m: true, nearest: { name: expect.any(String), distance_km: expect.any(Number) } }, launch_wind_direction: 'not_checked' });
  expect(quiet.answer.not_assessed).toContain('launch-fit');
  expect(quiet.day).toMatchObject({ launch_height: 'model_ground', windows: [{ launch_fit: 'not_checked' }] });
  const windy = await pointAt(and(frame => { if (frame.layers['wind-10m-u']) frame.layers['wind-10m-u'].value = 8.5; }), away);
  expect(windy.day).toMatchObject({ windows: [], kept_out: 'wind-over-launch-limit' });
  expect((await pointAt(good, { ...away, launch_altitude_msl_m: 4200 })).day).toMatchObject({ launch_height: 'given', windows: [], kept_out: expect.stringMatching(/below-launch$/) });
});

it('judges an outlook day by the launch and the limits, as find does', async () => {
  const outlook = { date: '2026-11-01' }, { answer } = await find(good, outlook), launch = (answer.days[0] as { groups: { launches: { lat: number; lon: number; early_look: unknown }[] }[] }).groups[0]!.launches[0]!;
  expect((await pointAt(good, { ...outlook, lat: launch.lat, lon: launch.lon })).day).toMatchObject({ kind: 'outlook', early_look: launch.early_look });
  const over = (await pointAt(good, { ...outlook, limits: { max_wind_kmh: 10 } })).day;
  expect(over).toMatchObject({ kept_out: 'over-your-wind' });
  expect(over).not.toHaveProperty('early_look');
});

it('says over several days what the eye would see: fog, side wind, gusts, and visibility nobody read', async () => {
  const foggy = await pointAt(and(frame => { if (frame.layers.visibility) frame.layers.visibility.value = 300; if (utcHour(frame) === 12 && frame.layers['wind-gust-10m']) frame.layers['wind-gust-10m'].value = 9; }), { days: 2 });
  expect(foggy.day).toMatchObject({ windows: [{ min_visibility_m: 300, gusty_hours: ['13:00'] }], low_visibility_hours: expect.arrayContaining(['12:00']) });
  expect(foggy.day).not.toHaveProperty('visibility_unread');
  expect((await pointAt(and(frame => { if (frame.layers.visibility) Object.assign(frame.layers.visibility, { value: null, status: 'unavailable' }); }), { days: 2 })).day).toMatchObject({ visibility_unread: true });
});

it('keeps surface visibility in its measured warning band across point, launch tiles, instructions and glossary', async () => {
  const { veryLow, reduced } = SURFACE_VISIBILITY_BANDS_M;
  const table: readonly (readonly [raw: number | null, shown: number | undefined])[] = [
    [0, 0],
    [1480, 1480],
    [1486, 1480],
    [1499, 1490],
    [1500, 1500],
    [4951, 4950],
    [4999, 4990],
    [5000, undefined],
    [null, undefined]
  ];
  const { lat, lon } = await languard();
  const baseCalls = (await (async () => {
    const { client, calls } = api(good);
    await pointForecast(client, { lat, lon, model: 'gfs', date: near.date, days: 1 }, options);
    return calls.length;
  })());
  const oneLaunch = { leaveOut: (_run: PinnedBuild, launch: NearLaunch) => launch.name !== 'Alp Languard-2550' };
  const baseFind = await find(good, {}, oneLaunch);
  const baseFindCalls = baseFind.calls.length;
  const baseStars = (baseFind.day.groups[0]!.launches[0] as unknown as { windows: { stars: number }[] }).windows[0]!.stars;

  for (const [raw, shown] of table) {
    const edit = and(frame => {
      if (!frame.layers.visibility) return;
      if (raw === null) Object.assign(frame.layers.visibility, { value: null, status: 'unavailable' });
      else Object.assign(frame.layers.visibility, { value: raw, status: 'valid' });
    });
    const pointApi = api(edit);
    const point = await pointForecast(pointApi.client, { lat, lon, model: 'gfs', date: near.date, days: 1 }, options);
    expect(pointApi.calls.length, `point calls raw=${raw}`).toBe(baseCalls);
    const day = point.days[0] as Extract<(typeof point.days)[number], { kind: 'map' | 'outlook' }>;
    const hour = day.hours!.find(h => h.local_time === '12:00')! as { visibility_m?: number; stars: number | null };
    const [win] = day.windows as { min_visibility_m?: number; stars: number }[];
    expect(hour.visibility_m, `point hour raw=${raw}`).toBe(shown);
    expect(win!.min_visibility_m, `point window raw=${raw}`).toBe(shown);
    expect(win!.stars, `point stars raw=${raw}`).toBe(baseStars);
    if (raw !== null && raw < veryLow) {
      expect(hour.visibility_m!).toBeLessThan(veryLow);
      expect(win!.min_visibility_m!).toBeLessThan(veryLow);
    }
    if (raw !== null && raw < reduced) {
      expect(hour.visibility_m!).toBeLessThan(reduced);
      expect(win!.min_visibility_m!).toBeLessThan(reduced);
      expect(day.low_visibility_hours).toContain('12:00');
      expect(day).not.toHaveProperty('visibility_unread');
    } else {
      expect(day.low_visibility_hours).toEqual([]);
      if (raw === null) expect(day).toMatchObject({ visibility_unread: true });
      else expect(day).not.toHaveProperty('visibility_unread');
    }

    // Launch-tile round trip (`find`): exact same band & min_visibility_m, preserving stars and request counts.
    const found = await find(edit, {}, oneLaunch);
    expect(found.calls.length, `find calls raw=${raw}`).toBe(baseFindCalls);
    const group = found.day.groups[0]!;
    const launch = group.launches.find(item => item.name === 'Alp Languard-2550')! as unknown as {
      windows: { min_visibility_m?: number; stars: number }[];
      low_visibility_hours: string[];
    };
    expect(launch.windows[0]!.min_visibility_m, `find window raw=${raw}`).toBe(shown);
    expect(launch.windows[0]!.stars, `find stars raw=${raw}`).toBe(baseStars);
    if (raw === null) expect(group).toMatchObject({ visibility_unread: true });
    else expect(group).not.toHaveProperty('visibility_unread');
    if (raw !== null && raw < reduced) expect(launch.low_visibility_hours).toContain('12:00');
    else expect(launch.low_visibility_hours).toEqual([]);
  }

  // Raw-value ranking: 1,499 m counts as foggy and yields best_hour to a clearer hour; 1,500 m does not.
  for (const [vis, bestHour] of [[1499, '12:00'], [1500, '11:00']] as const) {
    const ranked = await pointAt(and(frame => {
      if (frame.layers['star-rating']) frame.layers['star-rating'].value = ({ 10: 4.5, 11: 4 } as Record<number, number>)[utcHour(frame)] ?? 3;
      if (utcHour(frame) === 10 && frame.layers.visibility) frame.layers.visibility.value = vis;
    }));
    expect((ranked.day.windows as { best_hour: string }[])[0]!.best_hour, `ranking vis=${vis}`).toBe(bestHour);
  }

  // Instructions and glossary quote the exact same shared thresholds.
  expect(INSTRUCTIONS).toContain(`under ${reduced / 1000} km; under ${veryLow} m`);
  const glossary = (await catalogAnswer(api(good).client, { place: null, words: ['visibility_m', 'windows', 'launch_hours'] }, options)).glossary!;
  expect(glossary.visibility_m).toContain(`under ${reduced / 1000} km; under ${veryLow} m`);
  expect(glossary.windows).toContain(`under ${veryLow} m`);
  expect(glossary.windows).toContain(`under ${reduced / 1000} km`);
  expect(glossary.launch_hours).toContain(`under ${reduced / 1000} km`);
});

it('counts the windows it leaves out, and opens none past the hourly map or after sunset', async () => {
  const broken = and(frame => { if ([9, 11, 13].includes(utcHour(frame)) && frame.layers['wind-gust-10m']) frame.layers['wind-gust-10m'].value = 16; });
  const { day } = await pointAt(broken);
  expect(day).toMatchObject({ windows: [{}, {}], more_windows: 2 });
  const { day: found } = await find(broken);
  expect(found.groups[0]!.launches[0]).toMatchObject({ more_windows: 2 });
  expect((await pointAt(good, {}, Date.parse(`${near.date}T18:00:00Z`))).day).toMatchObject({ windows: [], kept_out: 'no-daylight-left' });
});

it('keeps a tile restriction with pilot directions and excludes the site from ranking', async () => {
  const { lat, lon } = await languard();
  vi.stubGlobal('fetch', siteFiles(section => { section.shut = (section.name as string[]).map((_, i) => i); }));
  const here = { ...options, appOrigin: release() };
  const { client } = api(good);
  const point = await pointForecast(client, { lat, lon, model: 'gfs', days: 1, limits: { wind_from_deg: 180, wind_to_deg: 270 } }, here);
  expect(point).toMatchObject({ launch: { restriction: 'unspecified', no_direction: true }, launch_wind_direction: 'your_directions' });
  expect(await compareForecast(client, { lat, lon, days: 1 }, here)).toMatchObject({
    launch: { name: 'Alp Languard-2550', restriction: 'unspecified' }, attribution: expect.stringContaining('ParaglidingEarth')
  });
  expect(await findLaunches(client, { ...near, days: 1 }, here)).toMatchObject({ reason: 'no_launch_with_known_direction' });
});

it('matches a restriction to its own name at coincident coordinates and preserves legacy gaps', async () => {
  const names = ['Field', 'Tow', 'Slope', 'Bare'];
  const sites = names.map(name => ({ name, lat: 0, lon: 0 }));
  vi.stubGlobal('fetch', async () => Response.json({
    pge: { name: names.slice(0, 3), lat: [0, 0, 0], lon: [0, 0, 0], wind: [0, 2, 0], shut: [0] },
    osm: { name: ['Field', 'Bare'], lat: [0, 0], lon: [0, 0], wind: [8, 0] }
  }));
  const winds = await launchWinds(release(), sites, signal);
  expect(sites.map(winds.get)).toEqual([{ restriction: 'unspecified' }, { wind: 2 }, undefined, { restriction: 'unknown' }]);
});

it('says when a launch has no direction, could not be read, or is only guessed', async () => {
  const { lat, lon } = await languard(), ask = async (request = {}) => pointForecast(api(good).client, { lat, lon, model: 'gfs', date: near.date, days: 1, ...request }, { ...options, appOrigin: release() });
  vi.stubGlobal('fetch', siteFiles(section => { delete section.wind; delete section.est; }));
  expect(await ask()).toMatchObject({ launch: { name: 'Alp Languard-2550', no_direction: true }, launch_wind_direction: 'not_checked', not_assessed: expect.arrayContaining(['launch-fit']) });
  // The catalogue has sectors for this one, yet its name says no paragliding.
  vi.stubGlobal('fetch', siteFiles(() => {}));
  const funston = (await catalogue(options.appOrigin, signal)).sites.find(site => site.name.startsWith('Fort Funston'))!;
  expect(await launchAt(release(), funston, signal)).toMatchObject({ launch: { name: funston.name }, facingUnread: false });
  expect((await launchAt(release(), funston, signal)).launch).not.toHaveProperty('wind');
  // Its tile lost, the launch keeps its name and height.
  vi.stubGlobal('fetch', siteFiles(() => {}, true));
  expect(await ask()).toMatchObject({ launch: { name: 'Alp Languard-2550', altitude_msl_m: 2550, direction_unread: true }, days: [{ launch_height: 'catalogue' }] });
  // A facing guessed as north-east: the pilot's own directions outrank it.
  vi.stubGlobal('fetch', siteFiles(section => { const { wind } = section as { wind?: number[] }; if (wind) { section.wind = wind.map(() => 2 << 2); section.est = wind.map(() => 1); } }));
  expect(await ask()).toMatchObject({ launch_wind_direction: 'estimated_from_terrain', days: [{ windows: [] }] });
  // Over find's many launches they only filter: the guess still counts.
  expect((await findLaunches(api(good).client, { ...near, days: 1, limits: { wind_from_deg: 180, wind_to_deg: 270 } }, { ...options, appOrigin: release() })).days[0]).toMatchObject({ groups: [{ launches_with_window: 0 }] });
  expect(await ask({ limits: { wind_from_deg: 180, wind_to_deg: 270 } })).toMatchObject({ launch_wind_direction: 'your_directions', days: [{ windows: [{ launch_fit: 'not_checked' }] }] });
});

it.each([false, true])('reads one cold tile for four colocated launches, even on failure (%s)', async fail => {
  const get = siteFiles(() => {}, fail);
  vi.stubGlobal('fetch', get);
  const place = { lat: 26.9355, lon: 54.3869 };
  const found = await launchAt(release(), place, signal);
  expect(found).toMatchObject({ launch: { name: 'Kuh Sefid', ...place }, facingUnread: fail });
  expect(found.also.map(site => site.lat)).toEqual([26.93554, 26.93559, 26.93563]);
  expect([found.launch!, ...found.also].map(site => site.wind)).toEqual(fail ? Array(4).fill(undefined) : [6800, 27300, 27300, 27300]);
  expect(get.mock.calls.filter(([url]) => !url.endsWith('/index.json'))).toHaveLength(1);
});

it('uses the clamped weather column for sectors at the eastern edge of the date line', async () => {
  const keys: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    keys.push(new URL(url).pathname.split('/').at(-1)!);
    return Response.json({ pge: { name: ['edge'], lat: [0], lon: [0] } });
  });
  await launchWinds(release(), [-180, 180].map(lon => ({ name: 'edge', lat: 0, lon })), signal);
  expect(keys.sort()).toEqual(['32.json', '4064.json']);
});

it('limits sector reads to four and finishes the last batch after a failure', async () => {
  const sites = [0, 10, 20, 30, 40].map(lon => ({ name: 'launch', lat: 0, lon }));
  let active = 0, peak = 0;
  const get = vi.fn(async (url: string) => {
    peak = Math.max(peak, ++active);
    await new Promise<void>(resolve => setImmediate(resolve));
    active--;
    return url.endsWith('/2080.json') ? new Response(null, { status: 503 }) : Response.json({ pge: { name: [], lat: [], lon: [] } });
  });
  vi.stubGlobal('fetch', get);
  await launchWinds(release(), [], signal);
  const winds = await launchWinds(release(), sites, signal);
  expect(winds.read(sites[0]!)).toBe(false);
  expect(sites.slice(1).every(site => winds.read(site))).toBe(true);
  expect(get).toHaveBeenCalledTimes(5);
  expect(peak).toBe(4);
});

it('prefers surveyed sectors at a shared spot and distinguishes no direction from a failed neighbouring tile', async () => {
  const site = { name: 'Launch', lat: 0, lon: 0 }, blank = { ...site, lon: 0.1 }, failed = { ...site, lon: -0.1 };
  const same = { name: [site.name], lat: [0], lon: [0] };
  const get = vi.fn(async (url: string) => url.endsWith('/2080.json')
    ? Response.json({ osm: { ...same, wind: [8], est: [1] }, pge: { ...same, wind: [2] } })
    : new Response(null, { status: 503 }));
  vi.stubGlobal('fetch', get);
  const winds = await launchWinds(release(), [site, blank, failed], signal);
  expect(winds.get(site)).toEqual({ wind: 2 });
  expect([winds.get(blank), winds.read(blank)]).toEqual([undefined, true]);
  expect([winds.get(failed), winds.read(failed)]).toEqual([undefined, false]);
  expect(get).toHaveBeenCalledTimes(2);
});

it('keeps catalogue order at equal distances in point and radius searches', async () => {
  const middle = { lat: 40.2754, lon: 9.59492 };
  const { launches } = await nearbyLaunches(options.appOrigin, middle, 0.1, 'IT', signal);
  expect(launches[0]!.distanceKm).toBe(launches[1]!.distanceKm);
  expect(launches.map(site => site.name)).toEqual(['Cala Gonone', 'Monte Bardia Paragliding Take-Off']);
  const { launch, also } = await launchAt(options.appOrigin, middle, signal);
  expect([launch, ...also]).toEqual(launches);
});

it('stops looking for the nearest launch after three tiles without a direction', async () => {
  const get = siteFiles(section => { delete section.wind; });
  vi.stubGlobal('fetch', get);
  expect(await nearbyLaunches(release(), place, 0, undefined, signal)).toEqual({ launches: [], nearest: null });
  expect(get.mock.calls.filter(([url]) => !url.endsWith('/index.json'))).toHaveLength(3);
});

it('caps nearbyLaunches site-tile fetches at 4 concurrent requests and propagates errors fail-fast', async () => {
  const indexOf = (url: string) => readFileSync(new URL(`../../preview/public${new URL(url).pathname}`, import.meta.url));
  let inFlight = 0, maxInFlight = 0, tileCalls = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/index.json')) return new Response(indexOf(url));
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    tileCalls++;
    await new Promise(resolve => setTimeout(resolve, 10));
    inFlight--;
    return Response.json({ pge: { name: ['A'], lat: [0], lon: [0], wind: [2] } });
  }));
  const found = await nearbyLaunches(release(), place, 500, undefined, signal);
  expect(found.launches.length).toBeGreaterThan(0);
  expect(tileCalls).toBeGreaterThan(4);
  expect(maxInFlight).toBe(4);

  // A failed tile rejects fail-fast with SiteIndexUnavailable and stops dequeuing further tiles.
  let failCalls = 0, aborted = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/index.json')) return new Response(indexOf(url));
    const n = ++failCalls;
    if (n === 1) return new Response('', { status: 503 });
    return await new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => { aborted++; reject(init.signal?.reason ?? new Error('aborted')); }, { once: true });
    });
  }));
  await expect(nearbyLaunches(release(), place, 500, undefined, signal)).rejects.toThrow(SiteIndexUnavailable);
  expect(failCalls).toBeLessThanOrEqual(4);
  expect(aborted).toBe(failCalls - 1);
});

it('takes a place for a launch within 100 m only, and the one with its very coordinates first', async () => {
  const { lat, lon } = await languard();
  expect((await launchAt(options.appOrigin, { lat: lat + 0.0008, lon }, signal)).launch).toMatchObject({ name: 'Alp Languard-2550' });
  expect(await launchAt(options.appOrigin, { lat: lat + 0.0012, lon }, signal)).toMatchObject({ launch: null, nearest: { name: 'Alp Languard-2550' } });
});

it('refuses limits and hours that make no sense', async () => {
  const { client } = api(good), handler = createMcpHandler(() => createServer({ appOrigin: options.appOrigin, now: () => now, gate: async work => ({ value: await work(client) }) }), { responseMode: 'json', maxSubscriptions: 0, keepAliveMs: 0 });
  for (const [args, said] of [
    [{ limits: {} }, 'at least one limit'], [{ limits: { wind_from_deg: 90 } }, 'together'], [{ limits: { wind_from_deg: 0, wind_to_deg: 360 } }, 'same direction'], [{ limits: { max_gust: 3 } }, 'Unknown argument max_gust'],
    [{ between: { from: '17:00', to: '09:00' } }, 'from must be before to'], [{ between: { from: '9:00', to: '17:00' } }, 'HH:MM'],
    [{ goal: 'wind' }, 'goal wind needs limits.min_wind_kmh'], [{ goal: 'mellow', limits: { min_wind_kmh: 15 } }, 'give max_wind_kmh too'], [{ limits: { min_wind_kmh: 20, max_wind_kmh: 15 } }, 'above max_wind_kmh']
  ] as const) for (const name of ['point', 'find']) {
    const response = await handler.fetch(new Request('https://mcp.test/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { ...place, ...args } } }) }));
    expect(await response.text(), `${name} ${JSON.stringify(args)}`).toContain(said);
  }
});

it('answers without the site catalogue', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
  // Another release of the app, so nothing is held from an earlier call.
  const answer = await pointForecast(api(good).client, { lat: 46.2, lon: 10.35, model: 'gfs', date: near.date, days: 1 }, { ...options, appOrigin: 'https://other.test' });
  expect(answer).toMatchObject({ launch: { lookup_failed: true }, launch_wind_direction: 'not_checked', days: [{ launch_height: 'not_checked', launch_wind_uncertain: true, windows: [{ launch_fit: 'not_checked' }] }] });
});

describe('past days', () => {
  // Two days on: the run of Oct 30 is kept, not live.
  const later = now + 2 * 86_400_000;
  const names = (day: unknown) => (day as { groups: { launches: { name: string; windows: unknown }[] }[] }).groups[0]!.launches.map(({ name, windows }) => ({ name, windows }));

  it('ranks the last coincident launch for live and kept files, and reads the first for a past point', async () => {
    const { client } = api(good, { kept: [build] }), { lat, lon } = await languard();
    const bytes = launchBytes(build, { lat, lon });
    const read = vi.spyOn(client, 'launchTile').mockImplementation(() => launchFile.decodeLaunchTile(bytes));
    const request = { lat, lon, days: 1, date: near.date };
    for (const at of [now, later]) {
      const answer = await findLaunches(client, { ...request, radius_km: 0.01 }, { ...options, now: () => at });
      expect(answer.days[0]).toMatchObject({ groups: [{ closest_hour: { model_ground_m: 2300, name: 'Alp Languard-2550' } }] });
    }
    const point = await pointForecast(client, request, { ...options, now: () => later });
    expect(point.runs).toMatchObject({ [build.manifest.buildId]: { model_ground_m: 1400 } });
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('answers a past day from the run kept for it, as that run gave it', async () => {
    const { answer, calls } = await find(good, {}, { kept: [build] }, later), live = await find(good);
    expect(answer).toMatchObject({ basis: 'forecast_not_observed', model: 'gfs', model_reason: 'finest_with_every_day', radius_km: 13, kept_since: '2026-10-30',
      runs: { [build.manifest.buildId]: { cycle: build.manifest.cycle, created: build.manifest.createdAt } } });
    expect(answer.days[0]).toMatchObject({ date: '2026-10-30', kind: 'map', basis: 'forecast_not_observed', run: build.manifest.buildId, lead_hours: 12 });
    // The same judgement as on the day, without a map link to a run the app no longer opens.
    expect(names(answer.days[0])).toEqual(names(live.day));
    expect(JSON.stringify(answer)).not.toContain('windmark.app/v1/?');
    expect(calls.filter(path => path.includes('/launches/'))).toEqual([expect.stringMatching(/^\/v1\/history\/gfs\/runs\/.+\/launches\/8\/135\/90$/)]);
    expect(calls.some(path => path.endsWith('/latest'))).toBe(false);
  });

  it('over more than 3 days lists each day\'s best launch and the launches with a window most days', async () => {
    const { answer } = await find(good, { date: '2026-10-28', days: 4 }, { kept: [build] }, later);
    expect(answer.days.map(day => day.kind)).toEqual(['not_kept', 'not_kept', 'map', 'no_run']);
    expect(answer).toMatchObject({ model_reason: 'most_days' });
    const best = (answer.days[2] as unknown as { best_launch: { name: string; window: object } }).best_launch;
    expect(answer.days[2]).not.toHaveProperty('groups');
    expect(best).toMatchObject({ name: 'Alp Languard-2550', lat: expect.any(Number), lon: expect.any(Number), window: { from: '07:00', to: '17:00', hours: 11, stars: 3 } });
    // Nothing empty is listed.
    expect(best).not.toHaveProperty('hazard_hours');
    expect(JSON.stringify(answer.days).length).toBeLessThan(1600);
    const top = (answer as unknown as { top_launches: Record<string, unknown>[] }).top_launches;
    expect(top[0]).toMatchObject({ name: best.name, days_with_window: 1, days_read: 1, median_best_stars: 3, window_hours: 11 });
    expect(top[0]).not.toHaveProperty('sunset');
    // One of each 3 km cluster.
    for (const [i, a] of top.entries()) for (const b of top.slice(i + 1)) expect(distanceKm(a as { lat: number; lon: number }, b as { lat: number; lon: number })).toBeGreaterThan(3);
  });

  it('reads two kept runs at a time with two tiles each', async () => {
    const mapped = fixtureProfileBuild({ frameHours: Array.from({ length: 72 }, (_, i) => i + 1), mapFrameCount: 72 });
    mapped.manifest.mapData = build.manifest.mapData;
    const runs = [build,
      copy({ buildId: '20261031T040000Z-00000000-0000-4000-8000-000000000000', createdAt: '2026-10-31T04:00:00.000Z' }, mapped),
      copy({ buildId: '20261101T040000Z-00000000-0000-4000-8000-000000000000', createdAt: '2026-11-01T04:00:00.000Z' }, mapped)
    ];
    const { client } = api(good, { runs, kept: runs }), active = new Map<string, number>(), peak = new Map<string, number>();
    let total = 0;
    vi.spyOn(client, 'launchTile').mockImplementation(async ({ manifest: { buildId } }) => {
      active.set(buildId, (active.get(buildId) ?? 0) + 1);
      total = Math.max(total, [...active.values()].reduce((a, b) => a + b, 0));
      peak.set(buildId, Math.max(peak.get(buildId) ?? 0, active.get(buildId)!));
      await new Promise<void>(resolve => setImmediate(resolve));
      active.set(buildId, active.get(buildId)! - 1);
      return 'none';
    });
    const answer = await findLaunches(client, { ...near, days: 3, radius_km: 100 }, { ...options, now: () => later + 86_400_000 });
    expect(answer.days.map(day => day.date)).toEqual(['2026-10-30', '2026-10-31', '2026-11-01']);
    expect([...peak.values()]).toEqual([2, 2, 2]);
    expect(total).toBe(4);
  });

  it('preserves best_launch.xc, winning afternoon window, and lat/lon over 5 past days', async () => {
    // Two windows on the same day: a weaker 2-star morning (08:00-09:00 local) and a stronger 4-star afternoon (12:00-14:00 local).
    const split: Edit = and(frame => {
      const hour = utcHour(frame);
      if (frame.layers['star-rating']) frame.layers['star-rating'].value = hour === 7 || hour === 8 ? 2 : hour >= 11 && hour <= 13 ? 4 : 0;
    });
    const { answer } = await find(split, { date: '2026-10-26', days: 5, goal: 'xc' }, { kept: [build] }, later);
    const day = answer.days.find(row => row.kind === 'map')! as unknown as { best_launch: { name: string; lat: number; lon: number; window: Record<string, unknown>; xc?: Record<string, unknown>; other_windows?: number } };
    const { lat, lon } = await languard();
    expect(day.best_launch).toMatchObject({
      name: 'Alp Languard-2550', lat, lon,
      window: { from: '12:00', to: '14:00', hours: 3, stars: 4 },
      xc: { score: 9, start: '12:00', end: '14:00', good: { from: '12:00', to: '14:00', hours: 3 }, ended_by: 'no-soarable-lift' },
      other_windows: 1
    });
    expect(day.best_launch.window).not.toHaveProperty('xc');
    expect(JSON.stringify(day).length).toBeLessThan(750);
    // <= FULL_DAYS keeps full groups with chronological windows unchanged.
    const shortRange = await find(split, { date: '2026-10-28', days: 3, goal: 'xc' }, { kept: [build] }, later);
    const fullDay = shortRange.answer.days.find(row => row.kind === 'map')! as unknown as { groups: { launches: { windows: { from: string }[]; xc?: Record<string, unknown> }[] }[] };
    expect(fullDay).not.toHaveProperty('best_launch');
    expect(fullDay.groups[0]!.launches[0]!.windows.map(w => w.from)).toEqual(['08:00', '12:00']);
    expect(fullDay.groups[0]!.launches[0]!.xc).toEqual(day.best_launch.xc);
  });

  it('keeps a long range short, and a past date alone reads three days or up to yesterday', async () => {
    const daily = Array.from({ length: 14 }, (_, i) => { const at = new Date(Date.parse('2026-10-17T04:00:00Z') + i * 86_400_000).toISOString(); return copy({ buildId: `${at.slice(0, 10).replaceAll('-', '')}T040000Z-00000000-0000-4000-8000-000000000000`, createdAt: at }); });
    const runs = [build, ...daily.reverse()], { answer } = await find(good, { date: '2026-10-18', days: 14, radius_km: 20 }, { runs, kept: runs }, later);
    expect(answer.days).toHaveLength(14);
    // About 11 kB for 14 map days: each under 650 bytes, the rest under 2.5 kB.
    const day = answer.days.find(row => row.kind === 'map')!, { days: _days, ...rest } = answer;
    expect(JSON.stringify(day).length).toBeLessThan(650);
    expect(JSON.stringify(rest).length).toBeLessThan(2500);
    expect((await find(good, { date: '2026-10-31', days: undefined }, { kept: [build] }, later)).answer.days.map(day => day.date)).toEqual(['2026-10-31']);
  });

  it('reads a coming day as the run made days before gave it, once that run is made', async () => {
    const tomorrow = now + 86_400_000, { answer } = await find(good, { date: '2026-10-31', issued_days_before: 1 }, { kept: [build] }, tomorrow);
    expect(answer).toMatchObject({ issued_days_before: 1, days: [{ date: '2026-10-31', run: build.manifest.buildId }] });
    await expect(find(good, { date: '2026-11-01', issued_days_before: 1 }, { kept: [build] }, tomorrow)).rejects.toThrow('is not kept yet: ask dates up to 2026-10-31');
    // Asked without days, the range stops at the last day that run can speak for.
    expect((await find(good, { date: '2026-10-31', issued_days_before: 1, days: undefined }, { kept: [build] }, tomorrow)).answer.days.map(day => day.date)).toEqual(['2026-10-31']);
  });

  it('shortens only the default overnight range at the last retained issue date', async () => {
    const { lat, lon } = await languard();
    const { client, calls } = api(good, { kept: [build] });
    const at = { ...options, now: () => Date.parse('2026-10-31T12:00Z') };
    const night = { lat, lon, model: 'gfs', date: '2026-10-31', issued_days_before: 1, include_night: true };
    await expect(pointForecast(client, { ...night, days: 2 }, at)).rejects.toThrow('ask dates up to 2026-10-31');
    expect(calls).toHaveLength(0);
    const one = await pointForecast(client, night, at);
    expect(one.days.map(day => day.date)).toEqual(['2026-10-31']);
    expect(one.days).toEqual((await pointForecast(client, { ...night, days: 1 }, at)).days);
    expect(one.days[0]).toMatchObject({ hours: expect.arrayContaining([expect.objectContaining({ local_time: '22:00' })]) });
    const day = await pointForecast(client, { ...night, include_night: false }, at);
    expect(day.days.map(d => d.date)).toEqual(['2026-10-31']);
    const two = await pointForecast(client, { ...night, issued_days_before: 2 }, at);
    expect(two.days.map(d => d.date)).toEqual(['2026-10-31', '2026-11-01']);
    const last = await pointForecast(client, { ...night, issued_days_before: 2, date: '2026-11-01' }, at);
    expect(last.days.map(d => d.date)).toEqual(['2026-11-01']);
    // At 02:00 UTC on Oct 31 it is still Oct 30 at Woodstock.
    const west = await pointForecast(client, { ...night, lat: 38.8706, lon: -78.45, date: '2026-10-30' },
      { ...options, now: () => Date.parse('2026-10-31T02:00Z') });
    expect(west.days.map(d => d.date)).toEqual(['2026-10-30']);
  });

  it('gives a past day at a named launch from its kept launch file, as find judged it', async () => {
    const { client, calls } = api(good, { kept: [build] }), { answer } = await find(good, {}, { kept: [build] }, later);
    const best = (answer.days[0] as { groups: { launches: { name: string; lat: number; lon: number; windows: unknown }[] }[] }).groups[0]!.launches[0]!;
    const point = await pointForecast(client, { lat: best.lat, lon: best.lon, date: '2026-10-30', days: 1 }, { ...options, now: () => later });
    expect(point).toMatchObject({ basis: 'forecast_not_observed', model: 'gfs', kept_since: '2026-10-30', not_kept_fields: expect.arrayContaining(['cloud_mid_pct', 'column']),
      runs: { [build.manifest.buildId]: { model: 'gfs', basis: 'forecast_not_observed' } }, days: [{ date: '2026-10-30', kind: 'map', run: build.manifest.buildId, basis: 'forecast_not_observed', lead_hours: 12 }] });
    const [day] = point.days as unknown as { windows: { from: string; to: string; stars: number }[]; hours: { wind_750m_above_model_ground: unknown; past?: boolean }[]; app_url?: string }[];
    expect(day!.windows[0]).toMatchObject((best.windows as { from: string; to: string; stars: number }[])[0]!);
    // The 750 m wind is in the launch file; no hour is "over".
    expect(day!.hours.every(hour => hour.wind_750m_above_model_ground !== null && !hour.past)).toBe(true);
    expect(day).not.toHaveProperty('app_url');
    expect(calls.filter(path => /\/(sample|profile|series|latest)/.test(path))).toEqual([]);
  });

  it('reads find\'s partial-day run in point as find did, from its first hour', async () => {
    const noon = copy({ buildId: '20261030T110000Z-00000000-0000-4000-8000-000000000000', createdAt: '2026-10-30T11:00:00.000Z' });
    const setup = { runs: [noon], kept: [noon] }, { answer } = await find(good, {}, setup, later), { client } = api(good, setup);
    const best = (answer.days[0] as { groups: { launches: { lat: number; lon: number; windows: { from: string; to: string }[] }[] }[] }).groups[0]!.launches[0]!;
    for (const by of [{}, { model: 'gfs' as const, run: noon.manifest.buildId }]) {
      const point = await pointForecast(client, { lat: best.lat, lon: best.lon, date: '2026-10-30', days: 1, ...by }, { ...options, now: () => later });
      const [day] = point.days as unknown as { partial_day: boolean; hourly_from: string; windows: { from: string; to: string }[]; hours: { local_time: string; past?: boolean }[]; summary: object }[];
      expect(day).toMatchObject({ partial_day: true, hourly_from: '12:00' });
      expect(day!.windows[0]).toMatchObject({ from: best.windows[0]!.from, to: best.windows[0]!.to });
      expect(day!.hours.every(hour => hour.local_time >= '12:00' && !hour.past)).toBe(true);
      // Cu and capping are not in the launch file: unknown, so not listed as none.
      expect(day!.summary).not.toHaveProperty('cu_hours');
    }
  });

  it('reads a past day at the nearest named launch within 3 km and says which; further off it names the nearest', async () => {
    const { client, calls } = api(good, { kept: [build] }), { launches } = await nearbyLaunches(options.appOrigin, place, 20, undefined, signal), launch = launches[0]!;
    // About a kilometre north of the launch: a house below it.
    const near = await pointForecast(client, { lat: launch.lat + 0.009, lon: launch.lon, date: '2026-10-30', days: 1 }, { ...options, now: () => later });
    // Another launch may be nearer still: the answer names the one it read, and how far it is.
    expect(near).toMatchObject({ read_at_launch: { name: expect.any(String), distance_km: expect.any(Number) }, days: [{ date: '2026-10-30', kind: 'map' }] });
    expect((near as unknown as { read_at_launch: { distance_km: number } }).read_at_launch.distance_km).toBeLessThanOrEqual(1.1);
    calls.length = 0;
    const far = await pointForecast(client, { lat: launch.lat + 0.2, lon: launch.lon + 0.4, date: '2026-10-30', days: 1 }, { ...options, now: () => later });
    expect(far).toMatchObject({ reason: 'past_days_kept_at_named_launches', nearest_launch: { name: expect.any(String), distance_km: expect.any(Number) }, days: [{ date: '2026-10-30', kind: 'not_kept' }] });
    expect(far).not.toHaveProperty('read_at_launch');
    expect(calls).toEqual([]);
  });

  it('names the other launches near a house, and takes the hours of a few past days a call', async () => {
    const { client } = api(good, { kept: [build] }), { launches } = await nearbyLaunches(options.appOrigin, place, 20, undefined, signal), launch = launches[0]!;
    const house = { lat: launch.lat + 0.009, lon: launch.lon };
    const near = await pointForecast(client, { ...house, date: '2026-10-30', days: 1 }, { ...options, now: () => later }) as unknown as { read_at_launch: { name: string }; other_launches_within_3_km?: { name: string; lat: number; lon: number; distance_km: number }[] };
    const within = (await nearbyLaunches(options.appOrigin, house, 3, undefined, signal)).launches;
    // The launch read is not among the others; each of them can be asked by its own coordinates.
    expect(near.other_launches_within_3_km ?? []).toHaveLength(Math.min(within.length - 1, 5));
    for (const other of near.other_launches_within_3_km ?? []) expect(other).toMatchObject({ lat: expect.any(Number), lon: expect.any(Number), distance_km: expect.any(Number) });
    // Hour by hour, a long stretch would be hundreds of kB.
    await expect(pointForecast(client, { lat: launch.lat, lon: launch.lon, date: '2026-10-20', days: 8, detail: 'hours' }, { ...options, now: () => later })).rejects.toThrow('Hours for up to 7 days a call');
    await expect(pointForecast(client, { lat: launch.lat, lon: launch.lon, date: '2026-10-20', days: 8, include_night: true }, { ...options, now: () => later })).rejects.toThrow('Hours for up to 7 days a call');
    expect((await pointForecast(client, { lat: launch.lat, lon: launch.lon, date: '2026-10-28', days: 3, detail: 'hours' }, { ...options, now: () => later })).days).toHaveLength(3);
  });

  it('says a past point day is unread for want of requests, newest days read first', async () => {
    const runs = [build, ...dayRuns('2026-10-20', 8)], { client } = api(good, { runs, kept: runs }), { launches } = await nearbyLaunches(options.appOrigin, place, 20, undefined, signal), launch = launches[0]!;
    const read = client.launchTile.bind(client);
    let left = 3;
    client.launchTile = async (...args) => left-- > 0 ? read(...args) : Promise.reject(new UpstreamLimitError());
    const { days } = await pointForecast(client, { lat: launch.lat, lon: launch.lon, date: '2026-10-20', days: 8 }, { ...options, now: () => later }) as unknown as { days: { kind: string; unread_reason?: string }[] };
    expect(days.slice(5).map(day => day.kind)).toEqual(['map', 'map', 'map']);
    expect(days.slice(0, 5).map(day => [day.kind, day.unread_reason])).toEqual(Array.from({ length: 5 }, () => ['unread', 'budget']));
  });

  it('refuses more past days than one call reads, with the days that fit, and reads no day past the request cap', async () => {
    // A run kept each of 99 days, at a launch: the months' lists for each model leave fewer than 99 days of requests.
    const daily = dayRuns('2026-07-24', 99);
    const runs = [build, ...daily], { launches } = await nearbyLaunches(options.appOrigin, place, 20, undefined, signal), launch = launches[0]!;
    let mock = api(good, { runs, kept: runs });
    const point = (days: number) => pointForecast((mock = api(good, { runs, kept: runs })).client, { lat: launch.lat, lon: launch.lon, date: '2026-07-24', days }, { ...options, now: () => later });
    const refusal = await point(99).catch((error: Error) => error.message), fit = Number(/^Too many past days for one call: ask (\d+) days at a time$/.exec(refusal as string)![1]);
    expect(fit).toBeLessThan(99);
    // Every day that fits is read, each from its own run, inside the request cap.
    expect((await point(fit)).days.map(day => day.kind)).toEqual(Array.from({ length: fit }, () => 'map'));
    expect(mock.calls.length).toBeLessThanOrEqual(200);
  }, 30_000);

  it('keeps the nearer of two launches as far away in different tiles, and names days that are then taken', async () => {
    // Above Courmayeur: launches at 5.748 and 5.750 km, either side of a tile edge; a metre north they are as far to the metre.
    const runs = [build, ...dayRuns('2026-07-24', 99)];
    for (const lat of [45.79965, 45.79963405910499]) {
      const ask = (days: number) => find(good, { lat, lon: 7.007845, radius_km: undefined, days, date: '2026-07-24' }, { runs, kept: runs }, later);
      const refusal = await ask(99).catch((error: Error) => error.message), fewer = Number(/^Too many past days for one call here: ask (\d+) days at a time$/.exec(refusal as string)![1]);
      expect(fewer).toBeLessThan(99);
      const { answer, calls } = await ask(fewer);
      // Each day's run is read (the fixture's tile holds no row for these launches).
      expect(answer.days.map(day => day.kind)).toEqual(Array.from({ length: fewer }, () => 'not_kept'));
      expect(calls.length).toBeLessThanOrEqual(200);
      // To the metre where a tenth of a kilometre would drop the nearer one, which fits.
      if (lat === 45.79965) expect(answer).toMatchObject({ radius_km: 5.75, launches_in_radius: 1 });
    }
  }, 60_000);

  it('refuses more past days than fit around a place, as days, and reads every day of what fits', async () => {
    const runs = [build, ...dayRuns('2026-07-24', 99)];
    // Without a radius: said as days, never as a model that covers nothing.
    const found = await find(good, { radius_km: undefined, days: 99, date: '2026-07-24' }, { runs, kept: runs }, later).catch((error: Error) => error.message);
    const fewer = Number(/^Too many past days for one call here: ask (\d+) days at a time$/.exec(found as string)![1]);
    expect(fewer).toBeLessThan(99);
    const long = await find(good, { radius_km: undefined, days: fewer, date: '2026-07-24' }, { runs, kept: runs }, later);
    expect(long.answer.days.map(day => day.kind)).toEqual(Array.from({ length: fewer }, () => 'map'));
    expect(long.answer.radius_km).toBeGreaterThanOrEqual(5);
    expect(long.calls.length).toBeLessThanOrEqual(200);
  }, 30_000);

  it('where no model has every day: a day another model kept is no_run, and the days a refusal names are taken', async () => {
    // A finer model kept from day 2, the coarser ones' last run on day 9, which leaves them without day 12: the finer has as many days and is chosen.
    const daily = dayRuns('2026-07-24', 12).reverse(), fine = daily.slice(1).map(run => copy({ model: 'icon-ch1' }, run)), coarse = daily.slice(0, 9);
    const runs = [build, ...[...coarse, ...fine, ...coarse.map(run => copy({ model: 'icon-eu' }, run))].reverse()], setup = { runs, kept: runs };
    const { answer } = await find(good, { radius_km: 13, days: 12, date: '2026-07-24' }, setup, later);
    expect(answer).toMatchObject({ model: 'icon-ch1', model_reason: 'most_days', kept_since: '2026-07-24' });
    expect(answer.days.map(day => day.kind)).toEqual(['no_run', ...Array.from({ length: 11 }, () => 'map')]);
    // Near Nice at 300 km the finer model covers fewer tiles than the one fewer days choose: the days named are for that one.
    const ask = (days: number) => find(good, { lat: 43.75, lon: 7.3, radius_km: 300, days, date: '2026-07-24' }, setup, later);
    const refusal = await ask(12).catch((error: Error) => error.message), named = Number(/ask (\d+) days at a time/.exec(refusal as string)![1]);
    expect((await ask(named)).answer.days).toHaveLength(named);
  }, 30_000);

  it('asks the API only for the runs that can speak for the days, however far back', async () => {
    const { calls, answer } = await find(good, { date: '2026-10-30' }, { kept: [build] }, later + 200 * 86_400_000);
    expect(answer.days[0]).toMatchObject({ date: '2026-10-30', kind: 'map' });
    expect(calls.filter(path => path.endsWith('/runs')).length).toBeGreaterThan(0);
    // Only the month whose runs can reach the day.
    expect(new Set(queries)).toEqual(new Set(['month=2026-10']));
  });

  it('leaves the hour lists out of a long past stretch at a point, and keeps them for a few days', async () => {
    const { client } = api(good, { kept: [build] }), { launches } = await nearbyLaunches(options.appOrigin, place, 20, undefined, signal), launch = launches[0]!;
    const read = async (date: string, days: number) => (await pointForecast(client, { lat: launch.lat, lon: launch.lon, date, days }, { ...options, now: () => later })).days.find(day => day.kind === 'map') as unknown as { summary: Record<string, unknown> };
    const long = await read('2026-10-27', 4), short = await read('2026-10-29', 2);
    expect(short.summary).toHaveProperty('stars_by_hour');
    expect(long.summary).not.toHaveProperty('stars_by_hour');
    expect(long.summary).not.toHaveProperty('clear_hours');
    expect(long.summary).toMatchObject({ warning_hours: [], max_gust_mps: expect.any(Number) });
    expect(JSON.stringify(long).length).toBeLessThan(900);
  });

  it('ranks up to 20 launches across days and counts the rest', async () => {
    const { answer } = await find(good, { date: '2026-10-27', days: 4 }, { kept: [build] }, later);
    const { top_launches: top, places_with_a_window: all } = answer as unknown as { top_launches: unknown[]; places_with_a_window: number };
    // The count is of 3 km clusters, as the rows are: with under 20 of them, every one is listed.
    expect(top.length).toBeGreaterThan(1);
    expect(all).toBe(top.length);
    expect(answer.days.find(day => day.kind === 'map')).toHaveProperty('best_launch');
  });

  it('judges a run made during the day only from its first hour', async () => {
    const noon = copy({ buildId: '20261030T110000Z-00000000-0000-4000-8000-000000000000', createdAt: '2026-10-30T11:00:00.000Z' });
    const { answer } = await find(good, {}, { runs: [noon], kept: [noon] }, later);
    expect(answer.days[0]).toMatchObject({ kind: 'map', partial_day: true, hourly_from: '12:00' });
    for (const { windows } of names(answer.days[0])) for (const window of windows as { from: string }[]) expect(window.from >= '12:00').toBe(true);
  });

  it('says what a launch missing from an older catalogue\'s file is, and keeps it out of the counts', async () => {
    const { answer } = await find(good, {}, { kept: [build], leaveOut: (_run, launch) => launch.name === 'Muottas Muragl' }, later);
    expect(answer.days[0]).toMatchObject({ launches_not_kept: 1 });
    expect(answer.days[0]).not.toHaveProperty('launches_unread');
  });

  it('takes the widest radius whose tiles fit, and refuses what no radius fits', async () => {
    const wide = await find(good, { radius_km: undefined }, { kept: [build] }, later);
    expect(wide.answer).toMatchObject({ radius_km: 200 });
    // A run kept each of 14 days.
    const daily = dayRuns('2026-10-18', 14);
    const runs = [build, ...daily.filter(run => run.manifest.createdAt !== build.manifest.createdAt)];
    const refusal = await find(good, { radius_km: 300, days: 14, date: '2026-10-18' }, { runs, kept: runs }, later).catch((error: Error) => error.message);
    const [, fewer, narrower] = /^Too many launches over 14 past days at 300 km: ask (\d+) days at a time, or radius_km ([\d.]+)$/.exec(refusal as string)!;
    // Without a radius the same days are answered in the widest circle that fits, and it says so.
    const fitted = await find(good, { radius_km: undefined, days: 14, date: '2026-10-18' }, { runs, kept: runs }, later);
    expect(fitted.answer.radius_km).toBeLessThan(200);
    expect(fitted.answer).toMatchObject({ radius_reason: expect.stringContaining('ask fewer days for a wider circle') });
    // The radius shown is the one applied: asked back, it gives the same launches, and one step wider is refused.
    const again = await find(good, { radius_km: fitted.answer.radius_km, days: 14, date: '2026-10-18' }, { runs, kept: runs }, later);
    expect(again.answer).toMatchObject({ radius_km: fitted.answer.radius_km, launches_in_radius: fitted.answer.launches_in_radius });
    expect(again.answer).not.toHaveProperty('radius_reason');
    await expect(find(good, { radius_km: Math.round(fitted.answer.radius_km * 10 + 1) / 10, days: 14, date: '2026-10-18' }, { runs, kept: runs }, later)).rejects.toThrow('Too many launches');
    // What a refusal names is accepted: its radius for these days, its days for that radius.
    expect((await find(good, { radius_km: Number(narrower), days: 14, date: '2026-10-18' }, { runs, kept: runs }, later)).answer.days).toHaveLength(14);
    expect((await find(good, { radius_km: 300, days: Number(fewer), date: '2026-10-18' }, { runs, kept: runs }, later)).answer.days).toHaveLength(Number(fewer));
    await expect(find(good, { radius_km: 300, days: Number(fewer) + 1, date: '2026-10-18' }, { runs, kept: runs }, later)).rejects.toThrow('Too many launches');
    // Every day is read from its own run, and every tile planned: none is left unread for want of requests.
    expect(fitted.answer.days.map(day => day.kind)).toEqual(Array.from({ length: 14 }, () => 'map'));
    expect(fitted.answer.days.every(day => !('launches_unread' in day))).toBe(true);
    expect(fitted.calls.length).toBeLessThanOrEqual(200);
    expect(fitted.calls.filter(path => path.includes('/launches/')).length).toBeGreaterThan(100);
  }, 30_000);

  it('says how to ask what it cannot answer', async () => {
    // Any date can be asked: one before the first kept run says so, with when runs are kept from.
    expect((await find(good, { date: '2026-06-01', days: 2 }, { kept: [build] }, later)).answer).toMatchObject({ kept_since: '2026-10-30', days: [{ kind: 'not_kept' }, { kind: 'not_kept' }] });
    await expect(find(good, { days: 8 })).rejects.toThrow('Up to 7 coming days');
    await expect(find(good, { issued_days_before: 2, days: 3 })).rejects.toThrow('is not kept yet: ask dates up to 2026-10-31');
    // No run kept yet, and an API without the history routes.
    expect((await find(good, {}, { kept: [] }, later)).answer.days).toEqual([expect.objectContaining({ kind: 'not_kept' })]);
    expect((await find(good, {}, { kept: undefined }, later)).answer.days).toEqual([expect.objectContaining({ kind: 'unread' })]);
  });

  it('returns only a named 33-hour run’s issued hours while Auto and find keep the longer forecast', async () => {
    const ch1 = copy({ model: 'icon-ch1', buildId: '20261030T021201Z-00000000-0000-4000-8000-000000000000', createdAt: '2026-10-30T02:12:01.000Z' },
      fixtureProfileBuild({ frameHours: Array.from({ length: 33 }, (_, i) => i + 1), mapFrameCount: 33 }));
    const runs = [ch1, build], setup = { runs, kept: runs }, { lat, lon } = await languard();
    const request = { lat, lon, date: '2026-10-31', days: 1, issued_days_before: 1 };
    const clock = { ...options, now: () => later }, named = api(good, setup);
    const answer = await pointForecast(named.client, { ...request, model: 'icon-ch1' }, clock);
    expect(answer).toMatchObject({ model_reason: 'asked_model', days: [{ kind: 'map', run: ch1.manifest.buildId, partial: true }] });
    const day = answer.days[0]!;
    expect('hours' in day && day.hours?.map(hour => hour.local_time)).toEqual(['06:00', '07:00', '08:00', '09:00', '10:00']);
    const pinned = await pointForecast(named.client, { ...request, model: 'icon-ch1', run: ch1.manifest.buildId }, clock);
    expect(answer.days).toEqual(pinned.days);

    const auto = api(good, setup), point = await pointForecast(auto.client, request, clock);
    const found = await find(good, { date: request.date, issued_days_before: 1 }, setup, later);
    for (const result of [point, found.answer]) expect(result).toMatchObject({ model: 'gfs', days: [{ run: build.manifest.buildId }] });
    expect([...auto.calls, ...found.calls].filter(path => path.startsWith('/v1/history/icon-ch1/runs/'))).toEqual([]);
  });

  it('skips a finer truncated model for an eligible complete model consistently in find and point', async () => {
    const ch1 = copy({ model: 'icon-ch1', buildId: '20261030T050000Z-00000000-0000-4000-8000-000000000000', createdAt: '2026-10-30T05:00:00.000Z' });
    const mixed = { runs: [ch1, build], kept: [ch1, build], complete: (model: string) => model !== 'icon-ch1' };
    const { lat, lon } = await languard();

    // Both find and point choose the fully listed eligible model (gfs) and never read the truncated finer model's manifest or tiles.
    const found = await find(good, {}, mixed, later);
    const pointApi = api(good, mixed);
    const point = await pointForecast(pointApi.client, { lat, lon, date: '2026-10-30', days: 1 }, { ...options, now: () => later });
    expect(found.answer).toMatchObject({ basis: 'forecast_not_observed', model: 'gfs', model_reason: 'finest_with_every_day', days: [{ date: '2026-10-30', kind: 'map', run: build.manifest.buildId }] });
    expect(point).toMatchObject({ basis: 'forecast_not_observed', model: 'gfs', model_reason: 'finest_with_every_day', days: [{ date: '2026-10-30', kind: 'map', run: build.manifest.buildId }] });
    expect(found.calls.filter(path => path.startsWith('/v1/history/icon-ch1/runs/'))).toEqual([]);
    expect(pointApi.calls.filter(path => path.startsWith('/v1/history/icon-ch1/runs/'))).toEqual([]);

    // Same consistent choice when asking the next day with issued_days_before: 1 (same issue date 2026-10-30).
    const foundIssued = await find(good, { date: '2026-10-31', issued_days_before: 1 }, mixed, later);
    const pointIssuedApi = api(good, mixed);
    const pointIssued = await pointForecast(pointIssuedApi.client, { lat, lon, date: '2026-10-31', days: 1, issued_days_before: 1 }, { ...options, now: () => later });
    expect(foundIssued.answer).toMatchObject({ basis: 'forecast_not_observed', model: 'gfs', model_reason: 'finest_with_every_day', days: [{ date: '2026-10-31', run: build.manifest.buildId }] });
    expect(pointIssued).toMatchObject({ basis: 'forecast_not_observed', model: 'gfs', model_reason: 'finest_with_every_day', days: [{ date: '2026-10-31', run: build.manifest.buildId }] });
    expect(foundIssued.calls.filter(path => path.startsWith('/v1/history/icon-ch1/runs/'))).toEqual([]);
    expect(pointIssuedApi.calls.filter(path => path.startsWith('/v1/history/icon-ch1/runs/'))).toEqual([]);
  });

  it('emits no windows or rankings from unproven truncated days and keeps explicit point pins intact', async () => {
    const ch1 = copy({ model: 'icon-ch1', buildId: '20261030T050000Z-00000000-0000-4000-8000-000000000000', createdAt: '2026-10-30T05:00:00.000Z' });
    const truncatedOnly = { runs: [ch1], kept: [ch1], complete: () => false };
    const { lat, lon } = await languard();

    // When only the truncated model is present, find and point return unread with zero manifest/tile reads, no windows, and no rankings.
    const unreadFind = await find(good, { goal: 'xc' }, truncatedOnly, later);
    const unreadPointApi = api(good, truncatedOnly);
    const unreadPoint = await pointForecast(unreadPointApi.client, { lat, lon, date: '2026-10-30', days: 1, goal: 'xc' }, { ...options, now: () => later });
    expect(unreadFind.answer).toMatchObject({ basis: 'forecast_not_observed', model: 'icon-ch1', runs: {}, days: [{ date: '2026-10-30', kind: 'unread' }] });
    expect(unreadFind.answer).not.toHaveProperty('days_ranked');
    expect(unreadFind.answer.days[0]).not.toHaveProperty('groups');
    expect(unreadFind.calls.filter(path => path.startsWith('/v1/history/icon-ch1/runs/'))).toEqual([]);
    expect(unreadPoint).toMatchObject({ basis: 'forecast_not_observed', model: 'icon-ch1', runs: {}, days: [{ date: '2026-10-30', kind: 'unread' }] });
    expect(unreadPoint).not.toHaveProperty('days_ranked');
    expect(unreadPoint.days[0]).not.toHaveProperty('windows');
    expect(unreadPointApi.calls.filter(path => path.startsWith('/v1/history/icon-ch1/runs/'))).toEqual([]);

    // An empty truncated list also yields unread (never not_kept) with zero manifest reads.
    const emptyTruncated = await find(good, {}, { runs: [ch1], kept: [], complete: () => false }, later);
    expect(emptyTruncated.answer.days).toEqual([expect.objectContaining({ date: '2026-10-30', kind: 'unread' })]);
    expect(emptyTruncated.calls.filter(path => path.startsWith('/v1/history/icon-ch1/runs/'))).toEqual([]);

    // Explicit historical point run pins bypass list selection even when that model's list is truncated.
    const pinnedApi = api(good, truncatedOnly);
    const pinned = await pointForecast(pinnedApi.client, { lat, lon, date: '2026-10-30', days: 1, model: 'icon-ch1', run: ch1.manifest.buildId }, { ...options, now: () => later });
    expect(pinned).toMatchObject({ basis: 'forecast_not_observed', model: 'icon-ch1', model_reason: 'asked_run', days: [{ date: '2026-10-30', kind: 'map', run: ch1.manifest.buildId }] });
    expect((pinned.days[0] as unknown as { windows: unknown[] }).windows.length).toBeGreaterThan(0);
    expect(pinnedApi.calls.some(path => path.endsWith('/runs'))).toBe(false);
  });
});
