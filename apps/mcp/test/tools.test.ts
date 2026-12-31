import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { ApiError, ExpiredBuildError, siteDay } from '@av/client';
import { call, DEFAULT_LIMITS, facts, xy, type Spot } from '@av/pilot';
import { SITE_TILES } from '@av/client/site-version';
import { renderedFrames } from '@av/contracts/publication';
import { SUPPORT_CLOUD_CAPPED, SUPPORT_CUMULUS, SUPPORT_OVERDEVELOPED } from '@av/contracts/layers';
import type { PointFrame } from '@av/client';
import { reasonCode } from '~tests/hour-fixture';
import { fixtureLatest, fixtureManifestV5 } from '~tests/forecast-fixture';
import { fixturePointFetch, fixtureProfileBuild, fixturePointBuild, retainedPointBuild, retainedProfileBuild } from '~tests/client-point-fixture';
import { catalogAnswer, pointForecast } from '../src/forecast.ts';
import { hourColumn } from '../src/column.ts';
import { resolveName, resolveNear } from '../src/resolve.ts';
import { catalogue, SiteIndexUnavailable } from '../src/site-catalogue.ts';
import { LedgerUnavailableError, spendGate } from '../src/gate.ts';
import { MAX_INSTRUCTIONS_CHARS, MAX_TOOL_DESCRIPTION_CHARS, systemPrompt } from '../eval/assistant.ts';
import type { Case } from '../eval/cases.ts';
import type { Harness } from '../eval/harness.ts';
import { INSTRUCTIONS } from '../src/instructions.ts';
import { createServer } from '../src/server.ts';
import { LaunchClient, UpstreamLimitError, UpstreamUnreachableError } from '../src/upstream.ts';

// The Alps, UTC+1 in late October after the clock change.
const place = { lat: 46.5, lon: 10 };
const build = retainedProfileBuild(), now = Date.parse(build.manifest.createdAt) + 3_600_000;
build.manifest.mapData = fixtureManifestV5().mapData;

function client(calls: string[] = [], run = build, edit?: (frame: PointFrame) => void, atNow = now) {
  return new LaunchClient({ baseUrl: 'https://api.test', now: () => atNow, fetchImpl: async input => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    const body = url.pathname.endsWith('/catalog') ? { models: [{ model: run.manifest.model, available: true, cycle: run.manifest.cycle }] }
      : url.pathname.endsWith('/latest') ? fixtureLatest(run.manifest) : fixturePointFetch(run, url.href);
    if (edit && /\/(sample|profile)$/.test(url.pathname)) (body as { frames: PointFrame[] }).frames.forEach(edit);
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  } });
}
const options = { appOrigin: 'https://windmark.app', now: () => now, signal: new AbortController().signal };

describe('point', () => {
  it('keeps days and hours past the hourly map outlook when the map goes on into them (#1546)', async () => {
    const read = async (mapFrameCount: number) => {
      // GFS hourly to 72 h, then 3-hourly to 168 h.
      const frameHours = [...Array.from({ length: 72 }, (_, i) => i + 1), ...Array.from({ length: 32 }, (_, i) => 75 + i * 3)];
      const run = fixturePointBuild({ frameHours, mapFrameCount, sampleGroupFrames: 24 });
      run.manifest.mapData = fixtureManifestV5().mapData;
      const at = Date.parse(run.manifest.createdAt) + 3_600_000;
      const answer = await pointForecast(client([], run, undefined, at), { ...place, model: 'gfs', date: run.manifest.cycle.slice(0, 10), days: 7, detail: 'hours' }, { ...options, now: () => at });
      return answer.days.map(day => [day.kind, 'hours' in day ? day.hours?.map(hour => [hour.local_time, hour.checked, 'outlook' in hour]) : null]);
    };
    const hourly = await read(72);
    expect(hourly.map(([kind]) => kind)).toContain('outlook');
    expect(await read(103)).toEqual(hourly);
  });

  it('answers each local day with its basis, hours and app links, and skips the terrain read', async () => {
    const calls: string[] = [];
    const answer = await pointForecast(client(calls), { ...place, model: 'gfs', date: '2026-10-30', days: 7, detail: 'hours' }, options);
    expect(answer.place).toMatchObject({ time_zone: 'Europe/Zurich', today: '2026-10-30' });
    expect(answer.not_assessed).toContain('model-agreement');
    expect(calls.some(path => path.includes('/data/'))).toBe(false);
    const [first, ...rest] = answer.days;
    if (first?.kind !== 'map') throw new Error(`first day is ${first?.kind}`);
    expect(first.run).toBe(build.manifest.buildId);
    expect(answer.runs[build.manifest.buildId]).toMatchObject({ model: 'gfs', cycle_utc: build.manifest.cycle, model_ground_m: 1500,
      next_run_cycle_utc: '2026-10-30T06:00:00.000Z', age_hours: 1, late: false });
    const hours = first.hours!;
    expect(hours.every(hour => ['clear', 'warning', 'unknown'].includes(hour.checked))).toBe(true);
    expect(hours[0]).toMatchObject({ wind_10m: { mps: 5 } });
    expect(hours[0]).not.toHaveProperty('outlook');
    expect(first.summary).toMatchObject({ max_wind_10m_mps: 5, max_lift_top_msl_m: hours[0]!.lift_top_msl_m });
    expect(first.summary.unchecked_hours).toEqual(hours.filter(hour => hour.checked === 'unknown').map(hour => hour.local_time));
    expect(first.summary.clear_hours).toEqual(hours.filter(hour => hour.checked === 'clear' && !hour.dark && !hour.dusk).map(hour => hour.local_time));
    expect(first.summary.low_cloud_hours).toEqual(hours.filter(hour => hour.low_cloud).map(hour => hour.local_time));
    if (!first.app_url) throw new Error('missing mapped hour link');
    const link = new URL(first.app_url);
    const mapped = new Set(renderedFrames(build.manifest).map(f => f.validTime));
    for (const day of answer.days) {
      if (day.kind === 'outlook') expect(day).not.toHaveProperty('app_url');
      if ('app_url' in day && day.app_url) expect(mapped.has(new URL(day.app_url).searchParams.get('t')!)).toBe(true);
    }
    expect(Object.fromEntries(link.searchParams)).toMatchObject({ model: 'gfs', run: build.manifest.buildId, lat: '46.5000', lon: '10.0000' });
    // Daylight plus the 06:00-21:00 the day's stars cover, so a hazard after an early sunset is listed.
    expect(hours.map(hour => hour.local_time)).toEqual(Array.from({ length: 16 }, (_, i) => `${String(i + 6).padStart(2, '0')}:00`));
    expect(rest.some(day => day.kind === 'outlook')).toBe(true);
    const outlook = rest.find(day => day.kind === 'outlook');
    if (outlook?.kind !== 'outlook') throw new Error('no outlook day');
    // A 00Z run's map ends at 01:00 local: the outlook day keeps that night hour, then 3-hourly outlook hours.
    // Outlook hours skip the launch gust check, so none reads clear.
    const afternoon = outlook.hours!.find(hour => (hour.local_time ?? '') >= '12:00');
    expect(afternoon).toMatchObject({ outlook: true, checked: expect.not.stringMatching(/^clear$/), missing_checks: expect.arrayContaining(['launch-gust']) });
  });

  it('keeps an aloft warning above local lift separate from the 750 m wind (#1022)', async () => {
    const edit = ({ layers, profile, validTime }: PointFrame) => {
      const deep = new Date(validTime).getUTCHours() === 6;
      if (layers['usable-lift-msl']) {
        layers['usable-lift-msl'].value = deep ? 2500 : 2000;
        layers['usable-lift-agl']!.value = deep ? 1000 : 500;
      }
      if (!profile) return;
      Object.assign(layers['star-rating']!, { status: 'hazard', value: null });
      layers['star-rating-reason']!.value = reasonCode('wind-aloft', 0, 4);
      Object.assign(profile.levels[1]!, { uWindMps: 20, vWindMps: 0 });
    };
    const answer = await pointForecast(client([], build, edit), { ...place, model: 'gfs', date: '2026-10-30', days: 1 }, options);
    const day = answer.days[0];
    if (day?.kind !== 'map') throw new Error('no map day');
    const [shallow, deep] = day.hours!;
    expect(shallow).toMatchObject({ checked: 'warning', hazards: ['wind-aloft'], wind_750m_above_model_ground: { mps: 15.8 } });
    expect(shallow).not.toHaveProperty('wind_climb_band_peak');
    expect(deep).toMatchObject({ checked: 'warning', hazards: ['wind-aloft'], wind_climb_band_peak: { mps: 20, above_model_ground_m: 900 } });

    // Softened valid caution hour surfaces cautions + caution_hours without marking checked === 'warning'.
    const cautionEdit = ({ layers, profile, validTime }: PointFrame) => {
      if (new Date(validTime).getUTCHours() !== 6 || !profile) return;
      Object.assign(layers['star-rating']!, { status: 'valid', value: 0.5 });
      layers['star-rating-reason']!.value = reasonCode('wind-aloft', 0, 4);
      Object.assign(profile.levels[1]!, { uWindMps: 12, vWindMps: 0 });
    };
    const softened = await pointForecast(client([], build, cautionEdit), { ...place, model: 'gfs', date: '2026-10-30', days: 1 }, options);
    const softenedDay = softened.days[0];
    if (softenedDay?.kind !== 'map') throw new Error('no map day');
    const softenedHour = softenedDay.hours!.find(h => h.local_time === '07:00')!;
    expect(softenedHour).toMatchObject({ stars: 0.5, limit: 'wind-aloft', hazards: [], cautions: ['wind-aloft'] });
    expect(softenedDay.summary).toMatchObject({ caution_hours: { 'wind-aloft': ['07:00'] } });
  });

  it('shows the window of a hazard day in stars_by_hour', async () => {
    const edit = ({ layers, validTime }: PointFrame) => {
      if (!layers['star-rating']) return;
      const hazard = new Date(validTime).getUTCHours() === 6;
      Object.assign(layers['star-rating'], hazard ? { status: 'hazard', value: null } : { status: 'valid', value: 3 });
      if (hazard) layers['star-rating-reason']!.value = reasonCode('wind-aloft', 0, 4);
    };
    const answer = await pointForecast(client([], build, edit), { ...place, model: 'gfs', date: '2026-10-30', days: 1, detail: 'day' }, options);
    const day = answer.days[0];
    if (day?.kind !== 'map') throw new Error('no map day');
    expect(day.stars).toBe('hazard');
    expect(day.summary).toMatchObject({ hazard_hours: { 'wind-aloft': ['07:00'] } });
    const hourly = await pointForecast(client([], build, edit), { ...place, model: 'gfs', date: '2026-10-30', days: 1 }, options);
    const hours = hourly.days[0]?.kind === 'map' ? hourly.days[0].hours! : [];
    expect(hours.some(hour => hour.local_time === '07:00')).toBe(true);
    expect(day.summary.stars_by_hour).toEqual(Object.fromEntries(hours.filter(hour => hour.local_time !== '07:00').map(hour => [hour.local_time, 3])));
  });

  it('rounds stars_by_hour like the day: whole stars on outlook days only', async () => {
    const edit = ({ layers }: PointFrame) => { if (layers['star-rating']) Object.assign(layers['star-rating'], { status: 'valid', value: 2.5 }); };
    const answer = await pointForecast(client([], build, edit), { ...place, model: 'gfs', days: 7, detail: 'day' }, options);
    const rated = (kind: string) => answer.days.flatMap(day => day.kind === kind ? [day] : []).flatMap(day => 'summary' in day ? Object.values(day.summary.stars_by_hour) : []);
    expect(rated('map')).toContain(2.5);
    expect(rated('outlook').length).toBeGreaterThan(0);
    expect(rated('outlook').every(Number.isInteger)).toBe(true);
  });

  it('keeps Cu, OD and capping independent of the limiting factor and summarizes remaining hours only', async () => {
    const edit = ({ layers, validTime }: PointFrame) => {
      const hour = new Date(validTime).getUTCHours() + 1;
      if (hour === 7 && layers['wind-gust-10m']) layers['wind-gust-10m'].value = 16;
      if (layers['thermal-velocity']) layers['thermal-velocity'].support = hour <= 8 ? SUPPORT_CUMULUS : 0;
      if (layers['thermal-top-msl']) layers['thermal-top-msl'].support = hour <= 7 ? SUPPORT_OVERDEVELOPED : hour === 8 ? SUPPORT_CLOUD_CAPPED : 0;
      if (!layers['cape-jkg']) return;
      layers['cape-jkg'].value = hour === 6 ? 3000 : hour === 8 ? 950 : 0;
      layers['bl-convergence']!.value = hour === 6 ? 0.8 : hour === 7 ? -0.03 : -0.2;
      layers['cloud-cover-mid']!.value = hour === 8 ? 0.12 : 25;
      layers['cloud-cover-high']!.value = 70;
    };
    const request = { ...place, model: 'gfs' as const, date: '2026-10-30', days: 7, detail: 'hours' as const };
    const later = { ...options, now: () => Date.parse('2026-10-30T06:00:00Z') };
    const calls: string[] = [], dayCalls: string[] = [];
    const full = await pointForecast(client(calls, build, edit), request, later);
    const daily = await pointForecast(client(dayCalls, build, edit), { ...request, detail: 'day' }, later);
    expect(calls.toSorted()).toEqual(dayCalls.toSorted());
    expect(calls.map(path => path.split('/').at(-1)).sort()).toEqual(['latest', 'profile', 'profile', 'sample', 'sample']);
    const first = full.days[0];
    if (first?.kind !== 'map') throw new Error('missing map day');
    const [past, od, cu] = first.hours!;
    expect(past).toMatchObject({ past: true, cloud_regime: 'OD', cape_jkg: 3000 });
    expect(od).toMatchObject({ limit: 'gusts', checked: 'warning', cloud_regime: 'OD', cloud_low_pct: 0, cloud_mid_pct: 25, cloud_high_pct: 70, cape_jkg: 0, bl_convergence_mps: -0.03 });
    expect(od).not.toHaveProperty('cloud_capped');
    expect(cu).toMatchObject({ cloud_regime: 'Cu', cloud_capped: true, cloud_mid_pct: 0, cape_jkg: 950 });
    expect(first.summary).toMatchObject({ od_hours: ['07:00'], cu_hours: ['08:00'], cloud_capped_hours: ['08:00'], low_cloud_hours: [],
      max_cloud_low_pct: 0, max_cloud_mid_pct: 25, max_cloud_high_pct: 70, max_cape_jkg: 950, max_bl_convergence_mps: -0.03 });
    expect(daily.days[0]).toMatchObject({ summary: first.summary });
    expect(daily.days[0]).not.toHaveProperty('hours');
  });

  it('leaves unsupported bands and convergence absent, including a run without profiles', async () => {
    const request = { ...place, model: 'gfs' as const, date: '2026-10-30', days: 3, detail: 'hours' as const };
    const missing = ({ layers }: PointFrame) => {
      for (const id of ['cloud-cover-mid', 'cloud-cover-high', 'bl-convergence', 'cape-jkg']) {
        if (layers[id]) Object.assign(layers[id], { status: 'unavailable', value: null });
      }
      if (layers['thermal-top-msl']) Object.assign(layers['thermal-top-msl'], { status: 'unavailable', value: null, support: SUPPORT_OVERDEVELOPED });
    };
    for (const api of [client([], build, missing), client([], retainedPointBuild())]) {
      const answer = await pointForecast(api, request, options);
      expect(answer.days[0]).toMatchObject({ kind: 'map', hours: expect.arrayContaining([expect.objectContaining({ local_time: '06:00' })]) });
      expect(answer.days.some(day => day.kind === 'outlook')).toBe(true);
      for (const day of answer.days) {
        if (!('hours' in day)) continue;
        expect(day.summary.od_hours).toEqual([]);
        for (const field of ['max_cloud_mid_pct', 'max_cloud_high_pct', 'max_cape_jkg', 'max_bl_convergence_mps']) expect(day.summary).not.toHaveProperty(field);
        for (const hour of day.hours!) {
          for (const field of ['cloud_mid_pct', 'cloud_high_pct', 'cloud_regime', 'cloud_capped', 'cape_jkg', 'bl_convergence_mps']) expect(hour).not.toHaveProperty(field);
          expect(hour.checked).not.toBe('clear');
          if (hour.outlook) expect(hour.missing_checks).toContain('launch-gust');
        }
      }
    }
  });

  it('reads no live run for days before today, and marks days after the run out of horizon', async () => {
    const calls: string[] = [], answer = await pointForecast(client(calls), { ...place, model: 'gfs', date: '2026-10-29', days: 1 }, options);
    // Past days come from kept runs at a named launch; the site lookup is not served here.
    expect(answer).toMatchObject({ basis: 'forecast_not_observed', reason: 'launch_lookup_failed', days: [{ date: '2026-10-29', weekday: 'Thursday', kind: 'unread' }] });
    expect(calls).toEqual([]);
    const later = await pointForecast(client(), { ...place, model: 'gfs', date: '2026-11-20', days: 1 }, options);
    expect(later.days).toEqual([expect.objectContaining({ date: '2026-11-20', kind: 'out_of_horizon' })]);
  });

  it('reads Auto\'s days past the hourly map from the global model\'s outlook', async () => {
    const calls: string[] = [], answer = await pointForecast(client(calls), { ...place, date: '2026-10-30', days: 7 }, options);
    // The days are picked together, from one catalogue and one read of the run.
    for (const path of ['/catalog', '/latest']) expect(calls.filter(call => call.endsWith(path)), path).toHaveLength(1);
    expect(answer.days[0]).toMatchObject({ kind: 'map' });
    expect(answer.days.some(day => day.kind === 'outlook')).toBe(true);
  });

  it('says when the asked model does not cover the place', async () => {
    const answer = await pointForecast(client(), { lat: 40, lon: -77, model: 'icon-eu', days: 1 }, options);
    expect(answer.days).toEqual([expect.objectContaining({ kind: 'not_covered' })]);
  });

  it('marks hours before now past and leaves them out of the summary', async () => {
    const late = { ...options, now: () => Date.parse('2026-10-30T11:30:00Z') };
    const answer = await pointForecast(client(), { ...place, model: 'gfs', date: '2026-10-30', days: 1 }, late);
    const day = answer.days[0];
    if (day?.kind !== 'map') throw new Error('no map day');
    const past = day.hours!.filter(hour => hour.past).map(hour => hour.local_time);
    // 12:30 local: the 12:00 hour is still the one the pilot is in.
    expect(past.at(-1)).toBe('11:00');
    expect(day).toHaveProperty('stars_rest_of_day');
    expect([...day.summary.clear_hours, ...day.summary.unchecked_hours, ...day.summary.warning_hours].some(time => past.includes(time))).toBe(false);
  });

  it('lists hours for one day, and summaries for more unless asked', async () => {
    const listed = async (request: object) => (await pointForecast(client(), { ...place, model: 'gfs', date: '2026-10-30', ...request }, options)).days.map(day => 'hours' in day);
    expect(await listed({ days: 1 })).toEqual([true]);
    expect(await listed({ days: 1, detail: 'day' })).toEqual([false]);
    expect(await listed({ days: 2 })).toEqual([false, false]);
    expect(await listed({ days: 2, detail: 'hours' })).toEqual([true, true]);
  });

  it('marks dark hours, never calls one clear in the summary, and lists the night when asked', async () => {
    const stormyNight = ({ layers, validTime }: PointFrame) => {
      if (layers['sfc-temp-c']) layers['sfc-temp-c'].value = 3.46;
      if (new Date(validTime).getUTCHours() !== 22 || !layers['star-rating']) return;
      Object.assign(layers['star-rating'], { status: 'hazard', value: null });
      layers['star-rating-reason']!.value = reasonCode('storms', 0);
    };
    const request = { ...place, model: 'gfs' as const, date: '2026-10-30', days: 1 };
    const [day, night] = await Promise.all([request, { ...request, include_night: true }].map(async asked => (await pointForecast(client([], build, stormyNight), asked, options)).days[0]!));
    if (day?.kind !== 'map' || night?.kind !== 'map') throw new Error('no map day');
    expect(day).toMatchObject({ sunrise: expect.stringMatching(/^0[67]:/), sunset: expect.stringMatching(/^17:/) });
    const lit = (time: string | null) => time! >= day.sunrise! && time! <= day.sunset!;
    expect(day.hours!.length).toBe(16);
    // The run's first hour is 02:00 here.
    expect(night.hours!.length).toBe(22);
    for (const hour of night.hours!) expect(Boolean(hour.dark || hour.dusk), hour.local_time!).toBe(!lit(hour.local_time));
    expect(night.hours!.every(hour => hour.temp_c === 3.5)).toBe(true);
    expect(day.hours!.some(hour => hour.dark && hour.checked === 'clear')).toBe(true);
    expect(day.summary.clear_hours.length).toBeGreaterThan(0);
    expect(day.summary.clear_hours.every(lit)).toBe(true);
    expect(day.summary.max_temp_c).toBe(3.5);
    expect(night.summary).toEqual(day.summary);
    // The summary is the day's: the night's own warnings stand beside it.
    expect(night.night_warning_hours).toEqual(['23:00']);
    expect(night.night_unchecked_hours).toEqual([]);
    const early = (await pointForecast(client(), { ...request, date: '2026-11-02', include_night: true }, options)).days[0]!;
    if (early.kind !== 'outlook') throw new Error('no outlook day');
    // An outlook night is not checked, and says so; 06:00-21:00 stays the summary's.
    expect(early.night_unchecked_hours).toEqual(['01:00', '04:00', '22:00']);
    expect(day).not.toHaveProperty('night_warning_hours');
  });

  it('cuts off live windows at exact sunset in the Alpine fixture and handles polar day/night and fractional UTC offsets', async () => {
    const good = ({ layers }: PointFrame) => {
      const set = (layer: string, value: number) => { const cell = (layers as Record<string, { value: number | null }>)[layer]; if (cell && cell.value !== null) cell.value = value; };
      set('star-rating', 3); set('star-rating-reason', reasonCode('climb', 0)); set('storm-level', 0); set('cape-jkg', 100);
      set('precip-rate', 0); set('wind-gust-10m', 6); set('usable-lift-msl', 3500); set('usable-lift-agl', 2000);
      set('surface-lcl-msl', 4000); set('visibility', 20_000);
    };
    const sunset = siteDay('2026-10-30', 'Europe/Zurich', place).sun!.sunset;
    const at = async (clock: number, detail: 'hours' | 'day' = 'day') =>
      (await pointForecast(client([], build, good), { ...place, model: 'gfs', date: '2026-10-30', days: 1, detail }, { ...options, now: () => clock })).days[0]!;
    const before = await at(sunset - 1000, 'day');
    expect(before).toMatchObject({ kind: 'map', sunset: '17:08', windows: [{ from: '17:00', to: '17:00' }], summary: { clear_hours: ['17:00'] } });
    expect(before).not.toHaveProperty('kept_out');
    for (const clock of [sunset, sunset + 1000]) {
      const ended = await at(clock, 'day');
      expect(ended).toMatchObject({ kind: 'map', sunset: '17:08', windows: [], kept_out: 'no-daylight-left' });
    }

    const shifted = (model: 'icon-eu' | 'gfs', cycleIso: string, frameCount = 48) => {
      const base = fixtureProfileBuild({ frameHours: Array.from({ length: frameCount }, (_, i) => i + 1), mapFrameCount: frameCount });
      const copy = JSON.parse(JSON.stringify(base).replaceAll('builds/gfs/', `builds/${model}/`)) as typeof base, cycleMs = Date.parse(cycleIso);
      (copy.manifest as { model: string }).model = model;
      copy.manifest.source = { ...copy.manifest.source, model };
      copy.manifest.cycle = cycleIso;
      copy.manifest.createdAt = cycleIso;
      copy.manifest.expiresAt = new Date(cycleMs + 72 * 3_600_000).toISOString();
      copy.manifest.mapData = fixtureManifestV5().mapData;
      copy.manifest.frames = copy.manifest.frames.map((frame, i) => {
        const ms = cycleMs + (i + 1) * 3_600_000;
        return { ...frame, validTime: new Date(ms).toISOString(), intervalStart: new Date(ms - 3_600_000).toISOString(), intervalEnd: new Date(ms).toISOString() };
      });
      return copy;
    };

    // Polar day (Tromso 2026-06-21, covered by icon-eu): midnight-sun hours stay open after 18:00, and a short run is unchecked rather than no-daylight-left.
    const tromso = { lat: 69.65, lon: 18.95 };
    const polarNow = Date.parse('2026-06-21T17:30:00Z');
    const polarOpen = (await pointForecast(client([], shifted('icon-eu', '2026-06-21T00:00:00Z'), good, polarNow), { ...tromso, model: 'icon-eu', date: '2026-06-21', days: 1, detail: 'day' }, { ...options, now: () => polarNow })).days[0]!;
    expect(polarOpen).toMatchObject({ kind: 'map', windows: [{ from: '19:00', to: '23:00' }] });
    const polarShort = (await pointForecast(client([], shifted('icon-eu', '2026-06-21T00:00:00Z', 16), good, polarNow), { ...tromso, model: 'icon-eu', date: '2026-06-21', days: 1, detail: 'day' }, { ...options, now: () => polarNow })).days[0]!;
    expect(polarShort).toMatchObject({ kind: 'map', windows: [], kept_out: 'unchecked' });

    // Polar night (Tromso 2026-12-21): no daylight left.
    const polarNightNow = Date.parse('2026-12-21T10:00:00Z');
    const polarNight = (await pointForecast(client([], shifted('icon-eu', '2026-12-21T00:00:00Z'), good, polarNightNow), { ...tromso, model: 'icon-eu', date: '2026-12-21', days: 1, detail: 'day' }, { ...options, now: () => polarNightNow })).days[0]!;
    expect(polarNight).toMatchObject({ kind: 'map', windows: [], kept_out: 'no-daylight-left', summary: { clear_hours: [] } });

    // Fractional UTC offset (Australia/Adelaide, UTC+10:30 on 2026-10-30): 1s before sunset keeps the :30 window, at sunset cuts off.
    const adelaide = { lat: -34.9, lon: 138.6 };
    const adelaideSunset = siteDay('2026-10-30', 'Australia/Adelaide', adelaide).sun!.sunset;
    const adelaideBuild = shifted('gfs', '2026-10-29T12:00:00Z');
    const adelaideBefore = (await pointForecast(client([], adelaideBuild, good, adelaideSunset - 1000), { ...adelaide, model: 'gfs', date: '2026-10-30', days: 1, detail: 'day' }, { ...options, now: () => adelaideSunset - 1000 })).days[0]!;
    expect(adelaideBefore).toMatchObject({ kind: 'map', windows: [expect.objectContaining({ from: expect.stringMatching(/:30$/) })] });
    const adelaideAt = (await pointForecast(client([], adelaideBuild, good, adelaideSunset), { ...adelaide, model: 'gfs', date: '2026-10-30', days: 1, detail: 'day' }, { ...options, now: () => adelaideSunset })).days[0]!;
    expect(adelaideAt).toMatchObject({ kind: 'map', windows: [], kept_out: 'no-daylight-left' });
  });

  it('calls civil twilight dusk (Marginal) in v2 and MCP across five places, never In limits after sunset', async () => {
    const good = ({ layers }: PointFrame) => {
      const set = (layer: string, value: number) => { const cell = (layers as Record<string, { value: number | null }>)[layer]; if (cell && cell.value !== null) cell.value = value; };
      set('star-rating', 3); set('star-rating-reason', reasonCode('climb', 0)); set('storm-level', 0); set('cape-jkg', 100);
      set('precip-rate', 0); set('wind-gust-10m', 6); set('usable-lift-msl', 3500); set('usable-lift-agl', 2000);
      set('surface-lcl-msl', 4000); set('visibility', 20_000);
    };
    const shifted = (cycleIso: string, frameCount = 48) => {
      const base = fixtureProfileBuild({ frameHours: Array.from({ length: frameCount }, (_, i) => i + 1), mapFrameCount: frameCount });
      const copy = JSON.parse(JSON.stringify(base)) as typeof base, cycleMs = Date.parse(cycleIso);
      copy.manifest.cycle = cycleIso;
      copy.manifest.createdAt = cycleIso;
      copy.manifest.expiresAt = new Date(cycleMs + 72 * 3_600_000).toISOString();
      copy.manifest.mapData = fixtureManifestV5().mapData;
      copy.manifest.frames = copy.manifest.frames.map((frame, i) => {
        const ms = cycleMs + (i + 1) * 3_600_000;
        return { ...frame, validTime: new Date(ms).toISOString(), intervalStart: new Date(ms - 3_600_000).toISOString(), intervalEnd: new Date(ms).toISOString() };
      });
      return copy;
    };
    const calmHour = (at: number): Parameters<typeof facts>[0] => ({
      at, hour: 12, validAt: at, rough: null, ground: 1000, pressure: 900, temp: 20, dew: 5,
      u: 0, v: 0, gust: 2, rain: 0, storm: 0,
      risks: { storm: 0, grows: false, showers: 0, gust: 0, wind: 0, lowCloud: false },
      cape: 0, stars: 3, sight: 40_000,
      cover: { all: 0, low: 0, mid: 0, high: 0 }, bands: { low: 3400, mid: 7000 },
      lift: { top: 2900, climb: 2, base: null, cloudTop: null, clouds: 'none' },
      levels: [1100, 1500, 2100, 2800].map(z => ({ z, temp: 20 - (z - 1000) * 0.0065, dew: 2, up: 0, u: 0, v: 0 }))
    });
    const spotAt = (lat: number, lon: number): Spot => ({
      id: 'p', name: 'Site', area: '', lat, lon, at: xy(lat, lon), alt: 1050,
      sectors: [2, 2, 2, 2, 2, 2, 2, 2], guessed: false, flat: true, faces: null, kind: 'launch', closed: false
    });
    const places = [
      { name: 'Woodstock', lat: 38.88, lon: -78.51, date: '2026-06-21', cycle: '2026-06-20T18:00:00Z' },
      { name: 'Annecy', lat: 45.81, lon: 6.24, date: '2026-06-21', cycle: '2026-06-20T18:00:00Z' },
      { name: 'Voss summer', lat: 60.63, lon: 6.42, date: '2026-06-21', cycle: '2026-06-20T18:00:00Z' },
      { name: 'Voss winter', lat: 60.63, lon: 6.42, date: '2026-12-30', cycle: '2026-12-29T18:00:00Z' },
      { name: 'Bir', lat: 32.04, lon: 76.72, date: '2026-09-21', cycle: '2026-09-20T12:00:00Z' },
      { name: 'Coronet Peak', lat: -44.93, lon: 168.73, date: '2026-12-21', cycle: '2026-12-20T06:00:00Z' }
    ] as const;

    for (const { name, lat, lon, date, cycle } of places) {
      const run = shifted(cycle), atNow = Date.parse(cycle);
      const answer = await pointForecast(
        client([], run, good, atNow),
        { lat, lon, model: 'gfs', date, days: 1, detail: 'hours', include_night: true },
        { ...options, now: () => atNow }
      );
      const day = answer.days[0]!;
      if (day.kind !== 'map') throw new Error(`${name}: expected map day, got ${day.kind}`);
      const spot = spotAt(lat, lon);
      const light = siteDay(date, answer.place.time_zone, { lat, lon });
      const duskHours: string[] = [];
      for (const hour of day.hours!) {
        const ms = Date.parse(hour.valid_utc);
        const verdict = call(facts(calmHour(ms), spot), spot, DEFAULT_LIMITS, { airspace: null });
        if (light.sun && ms > light.sun.sunset) expect(verdict.verdict, `${name} ${hour.local_time}`).not.toBe('ok');
        if (hour.dusk) {
          duskHours.push(hour.local_time!);
          expect(verdict, `${name} ${hour.local_time}`).toMatchObject({ verdict: 'care', reason: 'dusk' });
          expect(hour.dark, `${name} ${hour.local_time}`).toBeUndefined();
          expect(day.summary.clear_hours, `${name} ${hour.local_time}`).not.toContain(hour.local_time);
        } else if (hour.dark) {
          expect(verdict, `${name} ${hour.local_time}`).toMatchObject({ verdict: 'no', reason: 'dark' });
          expect(day.summary.clear_hours, `${name} ${hour.local_time}`).not.toContain(hour.local_time);
        } else {
          expect(verdict, `${name} ${hour.local_time}`).toMatchObject({ verdict: 'ok', reason: null });
        }
      }
      expect(duskHours.length, `${name} should have at least one dusk hour`).toBeGreaterThan(0);
    }
  });
});

describe('catalog', () => {
  it('uses the same snapshot for Auto and the model list if availability changes between reads', async () => {
    const api = client();
    const catalog = vi.spyOn(api, 'catalog')
      .mockResolvedValueOnce([{ model: 'gfs', available: true, cycle: build.manifest.cycle }])
      .mockResolvedValue([{ model: 'gfs', available: false }]);
    const answer = await catalogAnswer(api, { place }, options);
    expect(answer.models!.find(row => row.model === 'gfs')).toMatchObject({ available: true, latest_cycle_utc: build.manifest.cycle });
    expect(answer.auto_pick_now).toBe('gfs');
    expect(catalog).toHaveBeenCalledOnce();
  });

  it('names the models covering a place, Auto\'s pick there now and the glossary\'s keys, small', async () => {
    const calls: string[] = [];
    const answer = await catalogAnswer(client(calls), { place }, options);
    expect(calls.filter(path => path === '/v1/catalog')).toHaveLength(1);
    expect(answer).toMatchObject({ auto_pick_now: 'gfs', glossary_keys: expect.arrayContaining(['launch_fit', 'windows', 'cloud_regime']) });
    expect(answer).not.toHaveProperty('glossary');
    expect(answer).not.toHaveProperty('fields');
    expect(answer.models!.find(row => row.model === 'gfs')).toMatchObject({ covers_place: true });
    expect(answer.models!.find(row => row.model === 'icon')).toMatchObject({ covers_place: false });
    expect(JSON.stringify(answer).length).toBeLessThan(4096);
  });

  it('explains only the words asked, by key or by a name an entry gives', async () => {
    const calls: string[] = [];
    const answer = await catalogAnswer(client(calls), { place: null, words: ['cloud_regime', 'cross_hours', 'Storm risk', 'not_read', 'flux'] }, options);
    expect(calls).toEqual([]);
    expect(Object.keys(answer)).toEqual(['now_utc', 'glossary', 'unknown_words']);
    expect(answer.glossary).toMatchObject({ cloud_regime: expect.stringContaining('OD'), windows: expect.stringContaining('cross_hours'),
      advisories: expect.stringContaining('storm-risk'), launch_fit: expect.stringContaining('not_read') });
    expect(answer.unknown_words).toEqual(['flux']);
    expect(JSON.stringify(answer).length).toBeLessThan(4096);
  });

  it('explains single-word verdicts, keeps a long list of words under 4 kB and ignores object internals', async () => {
    const verdicts = await catalogAnswer(client(), { place: null, words: ['cross', 'storm', 'Calm'] }, options);
    expect(Object.keys((await catalogAnswer(client(), { place: null, words: ['window'] }, options)).glossary!)).toEqual(['windows']);
    expect(Object.keys(verdicts.glossary!).sort()).toEqual(['hazards', 'launch_fit']);
    const many = await catalogAnswer(client(), { place: null, words: ['from_deg', 'storm_level', 'wind_10m', 'hazard_hours', 'windows', 'find', 'kept_out', 'hourly-forecast-ends', 'column', 'not_assessed', 'summary', 'dusk', 'dark'] }, options);
    expect(JSON.stringify(many).length).toBeLessThan(4096);
    expect(many.ask_again!.length).toBeGreaterThan(0);
    const values = await catalogAnswer(client(), { place: null, words: ['lee', 'unchecked', 'airspace'] }, options);
    expect(values).toMatchObject({ glossary: { not_assessed: expect.stringContaining('lee') } });
    expect(values).not.toHaveProperty('unknown_words');
        const internals = await catalogAnswer(client(), { place: null, words: ['constructor', '__proto__'] }, options);
    expect(internals).toMatchObject({ glossary: {}, unknown_words: ['constructor', '__proto__'] });
    expect(Object.getPrototypeOf(internals.glossary)).toBe(Object.prototype);
  });

  it('lists a model\'s runs still readable, newest first, without rolled-back or nearly expired ones', async () => {
    const run = retainedProfileBuild(), m = run.manifest, hour = 3_600_000, at = (ms: number) => new Date(ms).toISOString();
    const cycle = Date.parse(m.cycle), entry = (id: string, cycleMs: number, expiresMs: number) => ({ buildId: id, manifestKey: `builds/gfs/${id}/manifest.json`, cycle: at(cycleMs), expiresAt: at(expiresMs) });
    const older = Array.from({ length: 14 }, (_, i) => entry(`${m.buildId}-old${String(i).padStart(2, '0')}`, cycle - (i + 1) * 6 * hour, now + (20 - i) * hour));
    const pointer = { retained: [entry(m.buildId, cycle, Date.parse(m.expiresAt)), entry(`${m.buildId}-twin`, cycle, now + 9 * 60_000), entry(`${m.buildId}-undone`, cycle + 6 * hour, now + 40 * hour), ...older],
      rolledBackFrom: [`${m.buildId}-undone`] };
    const api = new LaunchClient({ baseUrl: 'https://api.test', now: () => now, fetchImpl: async input => {
      const url = new URL(String(input));
      const body = url.pathname.endsWith('/catalog') ? { models: [{ model: 'gfs', available: true, cycle: m.cycle }] } : (() => { const latest = fixtureLatest(m); Object.assign(latest.pointer!, pointer); return latest; })();
      return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    } });
    const answer = await catalogAnswer(api, { place: null, model: 'gfs' }, options);
    expect(answer.models).toHaveLength(1);
    expect(answer.runs![0]).toEqual({ run: m.buildId, cycle_utc: m.cycle, expires_utc: m.expiresAt, latest: true });
    expect(answer.runs!.map(row => row.run)).not.toContain(`${m.buildId}-undone`);
    expect(answer.runs!.map(row => row.run)).not.toContain(`${m.buildId}-twin`);
    expect(answer.runs).toHaveLength(12);
    expect(answer.truncated).toBe(true);
    expect(answer.runs![1]!.run).toBe(`${m.buildId}-old00`);
    const calls: string[] = [];
    expect(await catalogAnswer(client(calls), { place: null, model: 'icon' }, options)).toMatchObject({ models: [{ model: 'icon', available: false }], runs: [], truncated: false });
    expect(calls).toEqual(['/v1/catalog']);
    expect(JSON.stringify(answer).length).toBeLessThan(4096);

    // Catalog also excludes runs known withdrawn by the client (e.g. from /v1/catalog) before slicing MAX_RUNS, and honors ordered restoration.
    const catalogWithdrawnId = `${m.buildId}-old00`;
    const withdrawnApi = new LaunchClient({ baseUrl: 'https://api.test', now: () => now, fetchImpl: async input => {
      const url = new URL(String(input));
      const body = url.pathname.endsWith('/catalog')
        ? { models: [{ model: 'gfs', available: true, cycle: m.cycle, latestBuildId: m.buildId, rolledBackFrom: [catalogWithdrawnId], activation: [1, 2] }] }
        : (() => { const latest = fixtureLatest(m); latest.pointer!.retained = [entry(m.buildId, cycle, Date.parse(m.expiresAt)), ...older]; return latest; })();
      return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    } });
    const filtered = await catalogAnswer(withdrawnApi, { place: null, model: 'gfs' }, options);
    expect(filtered.runs!.map(row => row.run)).not.toContain(catalogWithdrawnId);
    expect(filtered.runs).toHaveLength(12);
    expect(filtered.runs![1]!.run).toBe(`${m.buildId}-old01`);

    withdrawnApi.rollbacks.observe({ model: 'gfs', latestBuildId: catalogWithdrawnId, rolledBackFrom: [m.buildId], activation: [1, 3] }, now);
    const restored = await catalogAnswer(withdrawnApi, { place: null, model: 'gfs' }, options);
    expect(restored.runs!.map(row => row.run)).toContain(catalogWithdrawnId);
  });
});

describe('column', () => {
  it('reads a local time without an offset as wall time at the place', async () => {
    const answer = await hourColumn(client(), { ...place, model: 'gfs', time: '2026-10-30T04:00' }, options);
    if (!answer.available) throw new Error(answer.reason);
    expect(answer.valid_utc).toBe('2026-10-30T03:00:00.000Z');
    expect(new URL(answer.app_url!).searchParams.get('t')).toBe(answer.valid_utc);
  });

  it('keeps an outlook sounding without linking to a different map hour', async () => {
    const time = build.manifest.frames.at(-1)!.validTime;
    const answer = await hourColumn(client(), { ...place, model: 'gfs', time }, options);
    expect(answer).toMatchObject({ available: true, valid_utc: time });
    expect(answer).not.toHaveProperty('app_url');
  });

  it('refuses a time past the run\'s last hour', async () => {
    const last = Date.parse(build.manifest.frames.at(-1)!.validTime);
    const answer = await hourColumn(client(), { ...place, model: 'gfs', time: new Date(last + 2 * 3_600_000).toISOString() }, options);
    expect(answer).toMatchObject({ available: false, reason: 'that time is outside this run' });
  });

  it('returns the sounding with wind from u and v', async () => {
    const time = build.manifest.frames[3]!.validTime;
    expect(await hourColumn(client(), { ...place, model: 'gfs', time }, options)).not.toHaveProperty('levels');
    const answer = await hourColumn(client(), { ...place, model: 'gfs', time, levels: true }, options);
    if (!answer.available) throw new Error(answer.reason);
    expect(answer.basis.model_ground_m).toBe(1500);
    expect(answer.levels![0]).toMatchObject({ pressure_hpa: 900, wind_mps: 5, wind_from_deg: 217 });
  });
});

describe('server', () => {
  const rpc = (body: object, headers: Record<string, string> = {}) => new Request('https://mcp.test/mcp', { method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) });
  const read = async (response: Response) => {
    const text = await response.text();
    return JSON.parse(response.headers.get('content-type')?.includes('text/event-stream') ? /^data: (.*)$/m.exec(text)![1]! : text);
  };
  const handler = (refuse = false) => createMcpHandler(() => createServer({ appOrigin: 'https://windmark.app', now: () => now,
    gate: async work => refuse ? { refused: 'allowance used up' } : { value: await work(client()) } }), { responseMode: 'json', maxSubscriptions: 0, keepAliveMs: 0 });

  it('lists read-only tools without output schemas to a 2025-era client without a handshake', async () => {
    const { result } = await read(await handler().fetch(rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })));
    expect(result.tools.map((tool: { name: string }) => tool.name).sort()).toEqual(['area', 'catalog', 'column', 'compare', 'find', 'point', 'reach', 'resolve', 'route', 'suggest']);
    expect(result.tools.every((tool: { annotations: { readOnlyHint: boolean } }) => tool.annotations.readOnlyHint)).toBe(true);
    expect(result.tools.every((tool: { outputSchema?: unknown }) => tool.outputSchema === undefined)).toBe(true);
  });

  it('fits instructions, lead safety rules and tool descriptions inside client limits (#1972)', async () => {
    expect(INSTRUCTIONS.length).toBeLessThanOrEqual(MAX_INSTRUCTIONS_CHARS);
    const lead = INSTRUCTIONS.slice(0, 512);
    expect(lead).toMatch(/\bhazard/i);
    expect(lead).toMatch(/\bunchecked\b|\bunknown\b/i);
    expect(lead).toMatch(/\bsafe\b/i);
    expect(lead).toMatch(/low[_ ]cloud/i);
    expect(lead).toMatch(/\bsunrise\b/i);
    expect(lead).toMatch(/\bsunset\b/i);
    expect(lead).toMatch(/\bairspace\b/i);
    expect(lead).toMatch(/\bnot_assessed\b/i);
    expect(INSTRUCTIONS.slice(0, 1024)).toMatch(/no_paragliding/);
    const { result } = await read(await handler().fetch(rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })));
    for (const tool of result.tools as { name: string; description: string }[]) {
      expect(tool.description.length, tool.name).toBeLessThanOrEqual(MAX_TOOL_DESCRIPTION_CHARS);
    }
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(42_500);
    const clipped = systemPrompt({ instructions: 'x'.repeat(MAX_INSTRUCTIONS_CHARS + 500) } as Harness,
      { user: { place: null, units: 'metric' } } as Case, now);
    expect(clipped.split('\n\nAbout the person asking')[0]).toHaveLength(MAX_INSTRUCTIONS_CHARS);
  });

  it.each([false, true])('serves XC tools with the modern protocol %s', async modern => {
    const version = '2026-07-28';
    const _meta = modern ? { 'io.modelcontextprotocol/protocolVersion': version, 'io.modelcontextprotocol/clientCapabilities': {},
      'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' } } : undefined;
    for (const [name, args] of Object.entries({
      reach: { ...place, date: '2099-10-30' }, suggest: { ...place, start: '2099-10-30T12:00' },
      route: { points: [place, { ...place, lon: 10.1 }], start: '2099-10-30T12:00Z', speed_basis: 'ground', speed_kmh: 25 }
    })) {
      const body = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { ...args, model: 'gfs' }, _meta } };
      const response = await read(await handler().fetch(rpc(body, modern ? {
        'mcp-protocol-version': version, 'mcp-method': 'tools/call', 'mcp-name': name, accept: 'application/json'
      } : {})));
      expect(JSON.parse(response.result.content[0].text), JSON.stringify(response)).toMatchObject({ kind: 'not_mapped', model: 'gfs' });
    }
  });

  it('refuses partial pace, fixed-hour deadlines and ambiguous XC inputs', async () => {
    for (const [name, args] of [
      ['reach', { ...place, speed_kmh: 25 }], ['suggest', { ...place, wing: 'pg-club', solver_speed_kmh: 45 }],
      ['route', { url: 'https://windmark.app', fixed_hour: true, land_by: '2026-10-30T17:00' }]
    ]) {
      const { result } = await read(await handler().fetch(rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })));
      expect(result.isError).toBe(true);
    }
  });

  it('sends the visibility warning in the comparison answer', async ({ onTestFinished }) => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')));
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const api = client([], build, frame => { if (frame.layers.visibility) frame.layers.visibility.value = 200; });
    const server = createMcpHandler(() => createServer({ ...options, appOrigin: 'https://test.invalid', gate: async work => ({ value: await work(api) }) }), { responseMode: 'json', maxSubscriptions: 0, keepAliveMs: 0 });
    const { result } = await read(await server.fetch(rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'compare', arguments: place } })));
    expect(JSON.parse(result.content[0].text).days[0].models).toContainEqual(expect.objectContaining({ model: 'gfs', min_visibility_m: 200, low_visibility_hours: expect.arrayContaining(['12:00']) }));
  });

  describe('resolve', () => {
    const path = `/sites/${SITE_TILES.version}/index.json`;
    const index = readFileSync(new URL(`../../preview/public${path}`, import.meta.url), 'utf8');
    const lookup = (args: object) => rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'resolve', arguments: args } });
    /** The app's site files: the index and its z6 tiles. */
    const files = async (url: string) => new Response(readFileSync(new URL(`../../preview/public${new URL(url).pathname}`, import.meta.url)));
    afterEach(() => { vi.unstubAllGlobals(); });

    it('meters cold and warm calls alike and keeps town and launch coordinates distinct', async () => {
      const get = vi.fn(files);
      vi.stubGlobal('fetch', get);
      const calls: string[] = [], settle = vi.fn(async () => {});
      const gate = spendGate({ appOrigin: options.appOrigin, caller: 'pilot', caps: { month: 1000, day: 500, ipShare: 1 },
        ledger: { reserve: async () => ({ hold: 'call' }), settle }, waitUntil: () => {} });
      const metered = createMcpHandler(() => createServer({ ...options, gate: work => gate(() => work(client(calls))) }));
      const { result } = await read(await metered.fetch(lookup({ name: 'Queenstown', country: 'nz' })));
      expect(JSON.parse(result.content[0].text)).toMatchObject({ candidates: [
        { name: 'Queenstown', kind: 'town', region: 'Otago', country: 'NZ', lat: -45.02267, lon: 168.72508 },
        { name: 'Queenstown - Crown Terrace', kind: 'launch', region: 'Otago', country: 'NZ', lat: -44.9806, lon: 168.861, altitude_msl_m: 600, wind_directions: { good: ['W'], possible: ['SW', 'NW'] } }
      ], truncated: false, similar: false, attribution: expect.stringMatching(/ParaglidingEarth.*CC BY-SA 3.0.*OpenStreetMap.*ODbL.*Natural Earth/) });
      const empty = (await read(await metered.fetch(lookup({ name: 'NeverNeverLandZZ' })))).result;
      expect(JSON.parse(empty.content[0].text)).toMatchObject({ candidates: [], truncated: false, similar: false });
      expect(get.mock.calls.filter(([url]) => url === options.appOrigin + path)).toEqual([[options.appOrigin + path, { signal: expect.any(AbortSignal), redirect: 'manual' }]]);
      expect(calls).toEqual([]);
      expect(settle).toHaveBeenCalledTimes(2);
      expect(settle).toHaveBeenCalledWith('pilot', 1, 'call', expect.any(Number));
    });

    it.each([
      ['Fort Funston (no PG)', 'no_paragliding'],
      ['6K - Haleakala Ranch (Closed)', 'closed']
    ])('carries the restriction of %s through name and radius lookups', async (name, restriction) => {
      vi.stubGlobal('fetch', files);
      const { result } = await read(await handler().fetch(lookup({ name })));
      const site = JSON.parse(result.content[0].text).candidates[0];
      expect(site).toMatchObject({ name, restriction, wind_directions: 'not_available' });
      const near = await resolveNear(options.appOrigin, { lat: site.lat, lon: site.lon, radius_km: 1 }, options.signal);
      expect(near.candidates[0]).toMatchObject({ ...site, distance_km: 0 });
      vi.stubGlobal('fetch', (url: string) => url.endsWith(path) ? files(url) : new Response(null, { status: 503 }));
      const named = await resolveName('https://tile-lost.test', { name }, options.signal);
      expect(named.candidates[0]).toMatchObject({ name, restriction, wind_directions: 'not_read' });
    });

    it('filters before capping launches and towns, folds accents, and leaves unknown areas absent', async () => {
      vi.stubGlobal('fetch', vi.fn(files));
      const find = async (name: string, country?: string) => JSON.parse((await read(await handler().fetch(lookup({ name, country })))).result.content[0].text);
      const broad = await find('Mont');
      expect(broad.truncated).toBe(true);
      expect(broad.candidates).toHaveLength(8);
      expect(await find('Mont', 'MX')).toMatchObject({ candidates: [{ name: 'Monterrey', kind: 'town' }, { name: 'Montemorelos', kind: 'town' }], truncated: false });
      expect((await find('Mont', 'NZ')).candidates.map((site: { country: string }) => site.country)).toEqual(Array(8).fill('NZ'));
      expect((await find('Zurich')).candidates[0]).toMatchObject({ name: 'Zürich', kind: 'town', country: 'CH' });
      expect((await find('Karpaz golden beach')).candidates[0]).toEqual({ name: 'karpaz golden beach', kind: 'launch', lat: 35.644, lon: 34.56,
        altitude_msl_m: 60, wind_directions: { good: ['S', 'SW'], possible: ['SE'] } });
      expect(await find('Coront Peak')).toMatchObject({ candidates: [{ name: 'Coronet Peak' }], similar: true });
    });

    it('rejects invalid inputs and respects refusals before fetching', async () => {
      const get = vi.fn();
      vi.stubGlobal('fetch', get);
      for (const args of [{}, { name: '  ' }, { name: 'a'.repeat(129) }, { name: 'Sion', country: 'Swiss' }, { name: 'Sion', url: 'https://other.test' },
        { lat: 46 }, { radius_km: 5, name: 'Sion' }, { name: 'Sion', lat: 46, lon: 7 }, { lat: 46, lon: 7, radius_km: 51 }]) {
        const { result } = await read(await handler().fetch(lookup(args)));
        expect(result.isError, JSON.stringify(args)).toBe(true);
      }
      expect((await read(await handler().fetch(lookup({ lat: 46 })))).result.content[0].text).toContain('give name, or lat and lon');
      expect((await read(await handler().fetch(lookup({ name: 'Sion', radius_km: 5 })))).result.content[0].text).toContain('radius_km goes with lat and lon');
      const { result } = await read(await handler(true).fetch(lookup({ name: 'Sion' })));
      expect(result).toMatchObject({ isError: true, content: [{ text: 'allowance used up' }] });
      expect(get).not.toHaveBeenCalled();
    });

    it('keeps cold catalogue requests independent and shares only the verified result', async () => {
      const origin = 'https://concurrent.test', first = new AbortController();
      const get = vi.fn(async (url: string, init: RequestInit) => {
        if (get.mock.calls.length > 1) return files(url);
        return new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)));
      });
      vi.stubGlobal('fetch', get);
      const stalled = catalogue(origin, first.signal), second = catalogue(origin, options.signal);
      first.abort();
      await expect(stalled).rejects.toThrow();
      const verified = await second;
      expect(verified.sites.length).toBeGreaterThan(0);
      expect(await catalogue(origin, options.signal)).toBe(verified);
      expect(get).toHaveBeenCalledTimes(2);
    });

    it('isolates failures, rejects stale index bytes and retries the next cold call', async () => {
      const server = createMcpHandler(() => createServer({ ...options, appOrigin: 'https://rollback.test', gate: async work => ({ value: await work(client()) }) }));
      const get = vi.fn(files)
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(Response.redirect('https://other.test'))
        .mockResolvedValueOnce(new Response('{'))
        .mockResolvedValueOnce(new Response(index.replace('Queenstown', 'Wrongstown')))
        .mockResolvedValueOnce(new Response(' '.repeat(1024 * 1024 + 1)));
      vi.stubGlobal('fetch', get);
      for (let i = 0; i < 5; i++) {
        const { result } = await read(await server.fetch(lookup({ name: 'Queenstown' })));
        expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('catalogue is unavailable') }] });
      }
      const forecast = await read(await server.fetch(rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'point', arguments: { ...place, model: 'gfs', days: 1 } } })));
      expect(JSON.parse(forecast.result.content[0].text).days[0].kind).toBe('map');
      const { result } = await read(await server.fetch(lookup({ name: 'Queenstown' })));
      expect(JSON.parse(result.content[0].text).candidates).toHaveLength(2);
      expect(get.mock.calls.filter(([url]) => url.endsWith('/index.json'))).toHaveLength(6);
    });

    it('answers a launch without its wind directions when its tile fails or is late, and the lookup still succeeds', async () => {
      const tile = (url: string) => /\/sites\/[^/]+\/\d+\.json$/.test(url);
      vi.stubGlobal('fetch', vi.fn(async (url: string) => tile(url) ? new Response(null, { status: 503 }) : files(url)));
      const failed = await resolveName('https://tile-fail.test', { name: 'Niesen' }, new AbortController().signal);
      expect(failed.candidates.map(launch => launch.kind === 'launch' && launch.wind_directions)).toEqual(['not_read', 'not_read', 'not_read']);
      expect(failed.candidates[0]).toMatchObject({ altitude_msl_m: 2250 });
      await expect(resolveNear('https://tile-fail.test', { lat: 46.65, lon: 7.65 }, options.signal)).rejects.toThrow(SiteIndexUnavailable);
      vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) => tile(url)
        ? new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))
        : files(url)));
      // Let the lookup deadline fire immediately, keeping the tile's own 5 s timeout.
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      const deadlines = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => timeout(ms === 1500 ? 1 : ms));
      const started = Date.now(), late = await resolveName('https://tile-late.test', { name: 'Niesen' }, new AbortController().signal);
      expect(late.candidates[0]).toMatchObject({ wind_directions: 'not_read' });
      expect(deadlines).toHaveBeenCalledWith(1500);
      expect(Date.now() - started).toBeLessThan(2500);
      deadlines.mockRestore();
      const caller = new AbortController();
      const cut = resolveName('https://tile-late.test', { name: 'Niesen' }, caller.signal);
      const asked = Date.now();
      setTimeout(() => caller.abort(), 50);
      await expect(cut).rejects.toThrow();
      expect(Date.now() - asked).toBeLessThan(1000);
    });

    it('lists the launches near a point, nearest first, and the nearest one beyond an empty radius', async () => {
      vi.stubGlobal('fetch', vi.fn(files));
      const { result } = await read(await handler().fetch(lookup({ lat: 46.65, lon: 7.65, radius_km: 50 })));
      const near = JSON.parse(result.content[0].text);
      expect(near).toMatchObject({ radius_km: 50, launches_in_radius: expect.any(Number), truncated: true, candidates: expect.any(Array) });
      expect(near.launches_in_radius).toBeGreaterThan(8);
      expect(near.candidates).toHaveLength(8);
      expect(near.candidates[0]).toMatchObject({ kind: 'launch', name: 'Startplatz Niesen SO-SW', altitude_msl_m: 2270, distance_km: 0.7, wind_directions: { good: ['SE', 'S', 'SW'] } });
      const distances = near.candidates.map((launch: { distance_km: number }) => launch.distance_km);
      expect(distances).toEqual([...distances].sort((a, b) => a - b));
      expect(result.content[0].text.length).toBeLessThan(2500);
      const sea = await resolveNear(options.appOrigin, { lat: 0, lon: -30 }, new AbortController().signal);
      expect(sea).toMatchObject({ radius_km: 10, candidates: [], truncated: false, nearest_launch: { name: 'Natal', country: 'BR' } });
      expect((await resolveNear(options.appOrigin, { lat: 46.65, lon: 7.65, country: 'it' }, new AbortController().signal)).candidates).toEqual([]);
    });

    it('gives a cold site index the caller\'s time in near mode, not the tiles\' deadline', async () => {
      const deadlines = vi.spyOn(AbortSignal, 'timeout');
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (url.endsWith('/index.json')) expect(deadlines).not.toHaveBeenCalledWith(1500);
        return files(url);
      }));
      const near = await resolveNear('https://cold-index.test', { lat: 46.65, lon: 7.65 }, new AbortController().signal);
      expect(deadlines).toHaveBeenCalledWith(1500);
      expect(near.candidates[0]).toMatchObject({ name: 'Startplatz Niesen SO-SW', wind_directions: { good: ['SE', 'S', 'SW'] } });
    });

    it('keeps 8 named candidates with heights and directions small', async () => {
      vi.stubGlobal('fetch', vi.fn(files));
      const { result } = await read(await handler().fetch(lookup({ name: 'Mont' })));
      expect(JSON.parse(result.content[0].text).candidates).toHaveLength(8);
      expect(result.content[0].text.length).toBeLessThan(2500);
    });

    it('cancels a stalled body on caller abort', async () => {
      const controller = new AbortController(), cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({ pull() { controller.abort(); }, cancel });
      vi.stubGlobal('fetch', async () => new Response(body));
      await expect(resolveName('https://abort.test', { name: 'Hill' }, controller.signal)).rejects.toThrow(SiteIndexUnavailable);
      expect(cancel).toHaveBeenCalledOnce();
    });
  });

  it('answers a call as text without structured content, and a spent allowance as a tool error', async () => {
    const call = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'point', arguments: { ...place, model: 'gfs', date: '2026-10-30', days: 1 } } };
    const { result } = await read(await handler().fetch(rpc(call)));
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    expect(result.structuredContent).toBeUndefined();
    expect(JSON.parse(result.content[0].text).days[0].kind).toBe('map');
    const refused = await read(await handler(true).fetch(rpc(call)));
    expect(refused.result).toMatchObject({ isError: true, content: [{ text: 'allowance used up' }] });
  });

  it('keeps a 7-day answer small enough to compare several places', async () => {
    const call = { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'point', arguments: { ...place, model: 'gfs', date: '2026-10-30', days: 7, detail: 'hours' } } };
    const { result } = await read(await handler().fetch(rpc(call)));
    // Bounded per listed hour, so summer days with more hourly-map days stay in proportion.
    const hours = JSON.parse(result.content[0].text).days.reduce((sum: number, day: { hours?: unknown[] }) => sum + (day.hours?.length ?? 0), 0);
    expect(result.content[0].text.length / hours).toBeLessThan(650);
    expect(result.content[0].text).not.toContain('null');
  });

  it('rejects a run without its model', async () => {
    const call = { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'point', arguments: { ...place, run: build.manifest.buildId } } };
    const { result } = await read(await handler().fetch(rpc(call)));
    expect(result).toMatchObject({ isError: true });
    expect(result.content[0].text).toContain('run needs model');
  });

  it('rejects arguments outside the schema, impossible dates included', async () => {
    for (const args of [{ lat: 95, lon: 0 }, { ...place, date: '2026-02-31' }]) {
      const { result } = await read(await handler().fetch(rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'point', arguments: args } })));
      expect(result.isError).toBe(true);
    }
    // compare weighs thermal and calm-air days only.
    const wind = await read(await handler().fetch(rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'compare', arguments: { ...place, goal: 'wind', limits: { min_wind_kmh: 20 } } } })));
    expect(wind.result.isError).toBe(true);
  });

  it('refuses an argument a tool does not take by name, with the ones it does', async () => {
    const cases = { point: { ...place, max_gust: 20 }, column: { ...place, time: '2026-10-30T13:00', height: 2000 }, catalog: { place: 'Woodstock' }, find: { ...place, limit: 3 }, resolve: { name: 'Annecy', near: 5 } };
    for (const [name, args] of Object.entries(cases)) {
      const { result } = await read(await handler().fetch(rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args } })));
      expect(result.isError, name).toBe(true);
      expect(result.content[0].text).toMatch(/Unknown argument (max_gust|height|place|limit|near): this tool takes /);
    }
    const both = await read(await handler().fetch(rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'catalog', arguments: { words: ['window'], model: 'gfs' } } })));
    expect(both.result.content[0].text).toContain('words and model: make two calls');
    const { result } = await read(await handler().fetch(rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'point', arguments: { ...place, include_night: true, detail: 'day' } } })));
    expect(result.content[0].text).toContain('leave out detail');
  });

  it('turns failures into words the assistant can act on, never internals', async () => {
    const cases: [unknown, string, object?][] = [
      [new ExpiredBuildError('2026-10-01T00:00:00Z'), 'Call again without run', { model: 'gfs', run: build.manifest.buildId }],
      // The latest run gone means publishing stalled: retrying without run would loop.
      [new ExpiredBuildError('2026-10-01T00:00:00Z'), 'busy or unreachable'],
      [new UpstreamLimitError(), 'at most 200 forecast requests'],
      [new UpstreamUnreachableError('Network connection lost'), 'busy or unreachable'],
      [new ApiError(503, 'unavailable', 'x'), 'busy or unreachable'],
      [new LedgerUnavailableError('Spend ledger unavailable'), 'busy or unreachable'],
      [new ApiError(429, 'rate_limited', 'x'), 'busy or unreachable'],
      [new ApiError(400, 'bad_request', 'secret detail'), 'could not be read'],
      [new Error('secret detail'), 'could not be read']
    ];
    for (const [error, words, extra = {}] of cases) {
      const failing = createMcpHandler(() => createServer({ appOrigin: 'https://windmark.app', now: () => now,
        gate: async () => { throw error; } }), { responseMode: 'json' });
      const { result } = await read(await failing.fetch(rpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'point', arguments: { ...place, ...extra } } })));
      expect(result, String(error)).toMatchObject({ isError: true, content: [{ text: expect.stringContaining(words) }] });
      expect(result.content[0].text).not.toContain('secret');
    }
  });

  it('rejects column times that are not on the clock or calendar', async () => {
    for (const time of ['2026-10-30T24:00', '2026-10-30T12:60', '2026-02-30T12:00', '2026-10-30T12:00+25:99']) {
      const { result } = await read(await handler().fetch(rpc({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'column', arguments: { ...place, time } } })));
      expect(result.isError, time).toBe(true);
    }
  });
});
