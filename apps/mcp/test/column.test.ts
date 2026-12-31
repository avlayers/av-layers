import { describe, expect, it } from 'vitest';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { LaunchClient } from '../src/upstream.ts';
import type { PointFrame } from '@av/client';
import { fixtureLatest, fixtureManifestV5 } from '~tests/forecast-fixture';
import { fixturePointFetch, retainedProfileBuild } from '~tests/client-point-fixture';
import { dayColumn, freezingCrossings, hourColumn, inversionBreaks, inversionLayers, listed, spanHours, tempAt, type Layer } from '../src/column.ts';
import { createServer } from '../src/server.ts';

const level = (heightM: number | null, temperatureC: number | null, uWindMps = 0, vWindMps = 0) =>
  ({ pressureHpa: null, heightM, temperatureC, dewPointC: null, uWindMps, vWindMps, omegaPaS: null });

// ICON-CH1 near Interlaken, 2026-12-28 12:00, read live on 2026-12-27 (ground 577 m).
const INTERLAKEN = [[587, 7.4], [612, 7.7], [689, 8], [736, 7.8], [844, 6.9], [903, 6.4], [1034, 5.6], [1503, 2.9], [1977, -0.1], [2411, -2.4],
  [2647, -4], [2896, -5.7], [3158, -4.6], [3435, -5.5], [3727, -7.1], [4035, -8.8], [4360, -9.5]].map(([z, t]) => level(z!, t!));

describe('column derivations', () => {
  it('keeps single-interval inversions such as both of Interlaken\'s', () => {
    expect(inversionLayers(INTERLAKEN, 577).map(layer => [layer.base, layer.top, Math.round(layer.rise * 10) / 10, layer.strong]))
      .toEqual([[587, 689, 0.6, false], [2896, 3158, 1.1, true]]);
    // 1.1 °C over 600 m is under 0.2 °C/100 m.
    expect(inversionLayers([level(1000, 5), level(1600, 6.1)], 900)[0]!.strong).toBe(false);
  });

  it('drops tiny rises, does not join across a gap, and stops 4000 m above ground', () => {
    expect(inversionLayers([level(600, 5), level(700, 5.2)], 500)).toEqual([]);
    expect(inversionLayers([level(600, 5), level(700, 5.2), level(null, null), level(800, 5.4), level(900, 5.6)], 500)).toEqual([]);
    expect(inversionLayers([level(5000, 1), level(5100, 3)], 500)).toEqual([]);
  });

  it('lists the two lowest and the lowest strong one', () => {
    const weak = (base: number): Layer => ({ base, top: base + 100, rise: 0.4, strong: false });
    const strong: Layer = { base: 3000, top: 3100, rise: 2, strong: true };
    expect(listed([weak(600), weak(900), weak(1200), strong])).toEqual([weak(600), weak(900), strong]);
  });

  it('gives every freezing crossing, a warm layer aloft apart', () => {
    expect(freezingCrossings(INTERLAKEN).into.map(Math.round)).toEqual([1961]);
    const coldPool = [level(500, -2), level(700, 1), level(1500, 1), level(2000, -1)];
    expect(freezingCrossings(coldPool)).toEqual({ into: [1750], warm: [700 - 200 / 3] });
  });

  it('reads temperature between levels only', () => {
    expect(tempAt(INTERLAKEN, 600)).toBeCloseTo(7.556, 2);
    expect(tempAt(INTERLAKEN, 500)).toBeNull();
    expect(tempAt([level(500, 1), level(null, null), level(900, 3)], 700)).toBeNull();
  });

  it('tracks strong inversions topping 200 m above ground from when they hold two hours, through one missing hour', () => {
    const surface: Layer = { base: 600, top: 800, rise: 2, strong: true }, lid: Layer = { base: 2900, top: 3100, rise: 1.5, strong: true };
    const sliver: Layer = { base: 510, top: 530, rise: 1, strong: true }, flicker: Layer = { base: 1500, top: 1700, rise: 1.2, strong: true };
    const hour = (h: number, layers: Layer[] | null, top: number | null) => ({ time: `${h}:00`, ms: h * 3_600_000, layers, thermalTopM: top, groundM: 500 });
    const hours = [hour(7, [sliver, surface], null), hour(8, [sliver, { ...surface, base: 650 }, flicker], null), hour(9, [{ ...surface, base: 700 }, { ...flicker, rise: 0.4, strong: false }, lid], 650),
      hour(10, [lid], 900), hour(11, null, 1500), hour(12, [{ ...lid, rise: 0.2, strong: false }], 1800), hour(13, [{ ...lid, base: 2950 }], 2000), hour(14, [lid], 2100)];
    // The sliver tops 30 m above ground; the 1500 m layer is strong for one hour only; the lid misses 12:00 but is back at 13:00.
    expect(inversionBreaks(hours, 7 * 3_600_000, 100)).toEqual({ tracked_from: '7:00', rows: [[600, 800, '7:00', '10:00', '9:00'], [2900, 3100, '9:00', null, '14:00']] });
    expect(inversionBreaks(hours.slice(0, 6), 7 * 3_600_000, 100)!.rows[1]).toEqual([2900, 3100, '9:00', null, '10:00']);
    expect(inversionBreaks(hours, 8 * 3_600_000, 100)!.tracked_from).toBe('8:00');
    expect(inversionBreaks([hour(5, null, null)], 0, 100)).toBeNull();
  });

  it('defaults a day to daylight and clamps it to 18 hours', () => {
    const interlaken = { lat: 46.68, lon: 7.86 }, reykjavik = { lat: 64.15, lon: -21.94 }, tromso = { lat: 69.65, lon: 18.96 };
    expect(spanHours({}, '2026-12-28', 'Europe/Zurich', interlaken)).toMatchObject({ from: 8, to: 16, clamped: false, riseHour: 8 });
    expect(spanHours({}, '2027-06-21', 'Atlantic/Reykjavik', reykjavik)).toMatchObject({ from: 2, to: 19, clamped: true });
    expect(spanHours({}, '2026-12-28', 'Europe/Oslo', tromso)).toMatchObject({ from: 6, to: 21, riseHour: null });
    expect(spanHours({ from_local_hour: 2 }, '2027-06-21', 'Europe/Zurich', interlaken)).toMatchObject({ from: 2, to: 19, clamped: true });
    expect(spanHours({ from_local_hour: 20 }, '2026-12-28', 'Europe/Zurich', interlaken)).toMatchObject({ from: 20, to: 23 });
    expect(spanHours({ to_local_hour: 6 }, '2026-12-28', 'Europe/Zurich', interlaken)).toMatchObject({ from: 0, to: 6 });
  });
});

// The fixture run: GFS in the Alps, hourly on 2026-10-30, ground 1500 m, levels 1800-3600 m cooling with height.
const place = { lat: 46.5, lon: 10 };
const build = retainedProfileBuild(), now = Date.parse(build.manifest.createdAt) + 3_600_000;
build.manifest.mapData = fixtureManifestV5().mapData;
const options = { appOrigin: 'https://windmark.app', now: () => now, signal: new AbortController().signal };
function client(edit?: (frame: PointFrame) => void) {
  return new LaunchClient({ baseUrl: 'https://api.test', now: () => now, fetchImpl: async input => {
    const url = new URL(String(input));
    const body = url.pathname.endsWith('/catalog') ? { models: [{ model: 'gfs', available: true, cycle: build.manifest.cycle }] }
      : url.pathname.endsWith('/latest') ? fixtureLatest(build.manifest) : fixturePointFetch(build, url.href);
    if (edit && url.pathname.endsWith('/profile')) (body as { frames: PointFrame[] }).frames.forEach(edit);
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  } });
}

describe('column day', () => {
  it('answers a local day from one run with its legend and compact hours', async () => {
    const answer = await dayColumn(client(), { ...place, model: 'gfs', date: '2026-10-30', launch_msl_m: 2100, shear_agl_m: [10, 1500] }, options);
    if (!answer.available) throw new Error(answer.kind);
    expect(answer).toMatchObject({ wind_fields: ['from_deg', 'mps', 'temp_c'], wind_heights_agl_m: [500, 1000, 1500, 2000], utc_offset: '+01:00',
      basis: { model_ground_m: 1500, vertical: 'isobaric', lowest_level_agl_m: 300, level_spacing_m: 600 }, applied: { from_local_hour: 6, to_local_hour: 17 } });
    expect(answer.hours.map(hour => hour.local_time)).toEqual(['06:00', '07:00', '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00']);
    const first = answer.hours[0]! as { wind?: unknown[]; shear_mps?: number };
    // 2000 m: a third of the way from 1800 m (12 °C, u3 v4) to 2400 m (8 °C, u4 v5).
    expect(first.wind![0]).toEqual([218, 5.5, 10.7]);
    expect(first).toMatchObject({ at_launch: [218, 5.7, 10], inversions: 0, freezing_msl_m: [3600], thermal_top_msl_m: 2500 });
    expect(first.shear_mps).toBeGreaterThan(0);
    expect(answer).toMatchObject({ inversion_breaks: 0, tracked_from: '06:00', freezing_range_msl_m: [3600, 3600] });
    expect(answer).not.toHaveProperty('not_in_run');
    expect(new URL(answer.app_url!).searchParams.get('t')).toBe('2026-10-30T12:00:00.000Z');
  });

  it('gives only the status for an unread hour and says what a launch below ground lacks', async () => {
    const answer = await dayColumn(client(frame => {
      if (frame.validTime === '2026-10-30T09:00:00.000Z') frame.profile = { modelTerrainM: 1500, surfacePressureHpa: 900, status: 'unavailable', levels: [] };
    }), { ...place, model: 'gfs', date: '2026-10-30', launch_msl_m: 900, heights_agl_m: [100, 2500] }, options);
    if (!answer.available) throw new Error(answer.kind);
    expect(answer.hours.find(hour => hour.local_time === '10:00')).toEqual({ local_time: '10:00', profile_status: 'unavailable' });
    // 1600 m sits under the lowest level (1800 m): wind from the 10 m wind, no temperature; 4000 m is past the top level.
    expect(answer.hours[0]).toMatchObject({ launch_below_model_ground: true, wind: [[expect.any(Number), expect.any(Number), null], null] });
  });

  it('names why a day has no answer', async () => {
    expect(await dayColumn(client(), { ...place, model: 'gfs', date: '2026-10-29' }, options)).toMatchObject({ available: false, kind: 'past' });
    expect(await dayColumn(client(), { lat: -40, lon: 175, model: 'icon-ch1', date: '2026-10-30' }, options)).toMatchObject({ available: false, kind: 'not_covered' });
    expect(await dayColumn(client(), { ...place, model: 'gfs', date: '2026-10-30', from_local_hour: 0, to_local_hour: 0 }, options))
      .toMatchObject({ available: false, kind: 'no_hours_in_run' });
  });

  it('keeps the hour answer\'s fields and adds the facts beside them', async () => {
    const answer = await hourColumn(client(), { ...place, model: 'gfs', time: '2026-10-30T13:00' }, options);
    if (!answer.available) throw new Error(answer.reason);
    expect(answer).toMatchObject({ valid_utc: '2026-10-30T12:00:00.000Z', local_time: '13:00', profile_status: 'valid', inversions: 0, wind_fields: ['from_deg', 'mps', 'temp_c'] });
    expect(await hourColumn(client(), { ...place, model: 'gfs', time: '2026-12-30T13:00' }, options)).toMatchObject({ available: false, kind: 'outside_run' });
  });
});

describe('column arguments', () => {
  const handler = createMcpHandler(() => createServer({ appOrigin: 'https://windmark.app', now: () => now,
    gate: async work => ({ value: await work(client()) }) }), { responseMode: 'json', maxSubscriptions: 0, keepAliveMs: 0 });
  const call = async (args: object) => {
    const response = await handler.fetch(new Request('https://mcp.test/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'column', arguments: { ...place, model: 'gfs', ...args } } }) }));
    const text = await response.text(), body = response.headers.get('content-type')?.includes('text/event-stream') ? /^data: (.*)$/m.exec(text)![1]! : text;
    return (JSON.parse(body) as { result: { isError?: boolean; content: { text: string }[] } }).result;
  };
  const answer = async (args: object) => JSON.parse((await call(args)).content[0]!.text) as Record<string, unknown>;

  it('asks for an offset at a skipped or repeated local hour', async () => {
    for (const time of ['2026-03-08T02:30', '2026-11-01T01:30']) {
      const result = await call({ lat: 40.7, lon: -74, time });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain('offset');
    }
  });

  it('preserves the requested instant before selecting an hourly frame', async () => {
    const ny = { lat: 40.7, lon: -74 };
    for (const time of ['2026-11-02T01:30:45.125', '2026-11-02T01:30:45.125-05:00', '2026-11-02T06:30:45.125Z', '2026-11-02T12:15:45.125+05:45']) {
      expect(await answer({ ...ny, time })).toMatchObject({ requested_utc: '2026-11-02T06:30:45.125Z' });
    }
    expect(await answer({ ...ny, time: '2026-11-01T01:30-05:00' })).toMatchObject({ requested_utc: '2026-11-01T06:30:00.000Z' });
  });

  it('refuses levels with a date, both or neither of time and date, over 18 hours, and unknown arguments', async () => {
    for (const [args, words] of [[{ date: '2026-10-30', levels: true }, 'once per hour'], [{}, 'time for one hour'], [{ date: '2026-10-30', time: '2026-10-30T12:00' }, 'not both'],
      [{ date: '2026-10-30', from_local_hour: 4, to_local_hour: 22 }, 'split'], [{ date: '2026-10-30', height: 3 }, 'height']] as const) {
      const result = await call(args);
      expect(result.isError, JSON.stringify(args)).toBe(true);
      expect(result.content[0]!.text).toContain(words);
    }
  });

  it('keeps explicit zeros through the answer\'s empty-field stripping', async () => {
    const result = await call({ date: '2026-10-30' });
    expect(result.isError).toBeFalsy();
    const body = JSON.parse(result.content[0]!.text) as Record<string, unknown>;
    const hours = body.hours as Record<string, unknown>[];
    expect(hours[0]).toMatchObject({ inversions: 0 });
    expect(body).toMatchObject({ inversion_breaks: 0 });
    expect(result.content[0]!.text.length).toBeLessThan(4000);
  });
});
