import { describe, expect, it } from 'vitest';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { routeSampleValues, type RouteSampleValues } from '@av/client';
import { cumulativeM, type RouteSample } from '@av/client/route/model';
import { legWinds } from '@av/client/route/reading';
import { darkAt } from '@av/client/route/stop';
import { defaultStart, judge, modelGround, routeSlot, stretches } from '../src/route.ts';
import { createServer } from '../src/server.ts';
import { LaunchClient } from '../src/upstream.ts';

// 20 km due north from the Valais, flown at 36 km/h in calm air from 10:00 UTC on a June day.
const points = [{ lat: 46, lon: 8 }, { lat: 46.18, lon: 8 }];
const length = cumulativeM(points).at(-1)!, speed = 10, start = Date.parse('2026-06-14T10:00:00Z');
const frames = [{ id: 'f0', validMs: start, stepMs: 3_600_000 }];
const clear: RouteSampleValues = { ...routeSampleValues({ layers: {} }), covered: true, liftMslM: 2500, liftAglM: 1500, climbMps: 2, windMps: 0, windFromDeg: 0, hazard: null };

const NO_LIFT = { noLift: true, liftMslM: null, liftAglM: null };

function flown(value: (km: number) => Partial<RouteSampleValues> | null, startMs = start) {
  const samples: RouteSample[] = Array.from({ length: 21 }, (_, i) => {
    const atM = length * i / 20;
    return { atM, lat: 46 + 0.18 * i / 20, lon: 8, leg: 0, etaMs: startMs + atM / speed * 1000, frame: 'f0' };
  });
  const values = samples.map(sample => { const edit = value(sample.atM / 1000); return edit === null ? null : { ...clear, ...edit }; });
  const flight = { samples, values, legs: legWinds(points, samples, values), legSpeedMps: [speed], speedSpans: [{ startM: 0, endM: length, speedMps: speed }], blockedAtM: null, hazardSpans: [] };
  const judged = judge(points, modelGround(points, samples, values), flight, startMs, speed, 'air', frames, 'Europe/Zurich');
  return { ...judged, stretches: () => stretches(flight, judged, length, () => null) };
}

describe('route verdict', () => {
  it('reads a clear line to its goal with the lowest top of lift', () => {
    const judged = flown(() => ({}));
    expect(judged.verdict.verdict).toMatchObject({ kind: 'ceiling', lift_top_msl_m: 2500 });
    expect(judged.end).toEqual({ goal: { local_time: '12:35' } });
    expect(judged.verdict.covered_km).toBe(20);
  });

  it('stops where lift ends for 2 km and calls the line no_lift, never a goal time', () => {
    const judged = flown(km => km >= 12 ? NO_LIFT : {});
    expect(judged.verdict.verdict.kind).toBe('no_lift');
    // The stretch starts halfway between the last sample with lift and the first without.
    expect(judged.end).toMatchObject({ stop: { why: 'no_lift', km: 12 } });
    // Nothing past the stop counts as unforecast, even unread.
    const atLaunch = flown(km => km < 3 ? NO_LIFT : km >= 15 ? null : {});
    expect(atLaunch.end).toMatchObject({ stop: { why: 'no_lift', km: 0 } });
    expect(atLaunch.verdict.unforecast_km).toBe(0);
    // To goal, each sample speaks for its own span, the last one too.
    expect(flown(km => km >= 19.5 ? { windMps: null } : {}).verdict.unforecast_km).toBe(1);
    expect(flown(km => km >= 10 && km < 12 ? { windMps: null } : {}).verdict.unforecast_km).toBe(2);
  });

  it('gives a low lift top its height over the model ground, under 500 m, and where', () => {
    const judged = flown(km => km >= 8 && km < 12 ? { liftMslM: 1340, liftAglM: 345 } : {});
    expect(judged.verdict.verdict).toEqual({ kind: 'low_lift_top', lift_top_above_model_ground_m: 340, km: 8 });
  });

  it('gives each stretch its own lowest top and middle climb, and names what makes it weak, advisory or a hazard', () => {
    const lifted = (km: number) => ({ liftMslM: 2500 + km * 10, climbMps: 1 + km / 10 });
    const list = flown(km => km < 8 ? lifted(km) : km < 14 ? { ...lifted(km), overdeveloped: true } : km < 18 ? { ...lifted(km), weatherCap: 'gusts' as const } : { hazard: 'storm' as const }).stretches();
    expect(list).toEqual([
      { kind: 'good', from_km: 0, to_km: 8, local_time: null, lift_top_msl_m: 2500, climb_mps: 1.3 },
      { kind: 'weak', factor: 'overdeveloped', from_km: 8, to_km: 14, local_time: null, lift_top_msl_m: 2580, climb_mps: 2 },
      { kind: 'advisory', factor: 'gusts', from_km: 14, to_km: 18, local_time: null, lift_top_msl_m: 2640, climb_mps: 2.5 },
      { kind: 'hazard', factor: 'storm', from_km: 18, to_km: 20, local_time: null, lift_top_msl_m: 2500, climb_mps: 2 }
    ]);
  });

  it('keeps advisory past a short gap of no reads, and stops a weak line at an unknown stretch as partial', () => {
    const gusty = flown(km => km >= 8 && km < 10 ? null : { weatherCap: 'gusts' });
    expect(gusty.verdict.verdict).toMatchObject({ kind: 'advisory', factor: 'gusts' });
    const weak = flown(km => km >= 8 && km < 12 ? null : { climbMps: 0.2 });
    expect(weak.verdict.verdict).toEqual({ kind: 'partial', covered_to_km: 8, weak: true });
    expect(flown(km => km >= 8 && km < 12 ? null : {}).verdict.verdict).toEqual({ kind: 'partial', covered_to_km: 8 });
    expect(weak.end).toMatchObject({ stop: { why: 'unknown' } });
  });

  it('leaves at best unchecked where a check was not made, flagged three_hourly on 3-hourly frames', () => {
    expect(flown(km => Math.round(km) === 5 ? { hazardChecksIncomplete: true } : {}).verdict.verdict).toMatchObject({ kind: 'unchecked', lift_top_msl_m: 2500 });
    const coarse = [{ id: 'f0', validMs: start, stepMs: 3 * 3_600_000 }];
    const samples = Array.from({ length: 3 }, (_, i) => ({ atM: length * i / 2, lat: 46 + 0.09 * i, lon: 8, leg: 0, etaMs: start + length * i / 2 / speed * 1000, frame: 'f0' }));
    const values = samples.map(() => clear);
    const judged = judge(points, modelGround(points, samples, values), { samples, values, legs: legWinds(points, samples, values), legSpeedMps: [speed],
      speedSpans: [{ startM: 0, endM: length, speedMps: speed }], blockedAtM: null, hazardSpans: [] }, start, speed, 'air', coarse, 'Europe/Zurich');
    expect(judged.verdict.verdict).toMatchObject({ kind: 'unchecked', three_hourly: true });
    const incomplete = judge(points, modelGround(points, samples, values), { samples, values: values.map(() => ({ ...clear, hazardChecksIncomplete: true })), legs: legWinds(points, samples, values),
      legSpeedMps: [speed], speedSpans: [{ startM: 0, endM: length, speedMps: speed }], blockedAtM: null, hazardSpans: [] }, start, speed, 'air', coarse, 'Europe/Zurich');
    expect(incomplete.verdict.verdict).toMatchObject({ kind: 'unchecked', three_hourly: true });
  });

  it('names a storm on arrival before anything else, with where and when', () => {
    const judged = flown(km => km >= 15 && km < 17 ? { hazard: 'storm' } : {});
    expect(judged.verdict.verdict).toMatchObject({ kind: 'hazard', factor: 'storm', km: 15 });
  });

  it('names nothing past the stop: a storm beyond where lift ends never sets the verdict', () => {
    const judged = flown(km => km >= 6 && km < 9 ? NO_LIFT : km >= 15 ? { hazard: 'storm' } : {});
    expect(judged.verdict.verdict.kind).toBe('no_lift');
    expect(judged.end).toMatchObject({ stop: { why: 'no_lift', km: 6 } });
  });

  it('still names a storm read past a stop for missing data, and lands a line named no_lift where its short gaps add up', () => {
    const storm = flown(km => km >= 6 && km < 9 ? null : km >= 15 ? { hazard: 'storm' } : {});
    expect(storm.verdict.verdict).toMatchObject({ kind: 'hazard', factor: 'storm', beyond_stop: true });
    expect(storm.end).toMatchObject({ stop: { why: 'unknown', km: 6 } });
    // 1 km gaps add up to the app's 2 km at the second.
    const gaps = flown(km => [3, 7, 11, 15].includes(Math.round(km)) ? NO_LIFT : {});
    expect(gaps.verdict.verdict.kind).toBe('no_lift');
    expect(gaps.end).toMatchObject({ stop: { why: 'no_lift', km: 7 } });
    const dusk = flown(km => [3, 7, 11, 15].includes(Math.round(km)) ? NO_LIFT : {}, Date.parse('2026-06-14T18:55:00Z'));
    expect(dusk.end).toMatchObject({ stop: { why: 'no_lift' } });
  });

  it('reads no wind on a leg past the stop', () => {
    const bent = [points[0]!, { lat: 46.09, lon: 8 }, points[1]!];
    const samples = Array.from({ length: 21 }, (_, i) => ({ atM: length * i / 20, lat: 46 + 0.009 * i, lon: 8, leg: i < 10 ? 0 : 1, etaMs: start + length * i / 20 / speed * 1000, frame: 'f0' }));
    // Unread from km 4 to 10: the flight stops there, before the second leg's 12 m/s headwind.
    const values = samples.map((_, i) => i < 4 ? clear : i < 10 ? null : { ...clear, windMps: 12, windFromDeg: 0 });
    const judged = judge(bent, modelGround(bent, samples, values), { samples, values, legs: legWinds(bent, samples, values), legSpeedMps: [speed, speed],
      speedSpans: [{ startM: 0, endM: length, speedMps: speed }], blockedAtM: null, hazardSpans: [] }, start, speed, 'air', frames, 'Europe/Zurich');
    expect(judged.verdict.verdict.kind).toBe('partial');
  });

  it('names the headwind on a line the wind blocks at launch', () => {
    const samples = Array.from({ length: 21 }, (_, i) => ({ atM: length * i / 20, lat: 46 + 0.009 * i, lon: 8, leg: 0, etaMs: i ? Infinity : start, frame: 'f0' }));
    const values = samples.map(() => ({ ...clear, windMps: 12, windFromDeg: 0 }));
    const judged = judge(points, modelGround(points, samples, values), { samples, values, legs: legWinds(points, samples, values), legSpeedMps: [null],
      speedSpans: [{ startM: 0, endM: length, speedMps: null }], blockedAtM: 0, hazardSpans: [] }, start, speed, 'air', frames, 'Europe/Zurich');
    expect(judged.verdict.verdict.kind).toBe('headwind');
    // The wind that blocks, named at the stop, since a worse verdict can hide it.
    expect(judged.end).toMatchObject({ stop: { why: 'wind_blocks', km: 0, local_time: '12:00', tailwind_kmh: -43, crosswind_kmh: 0 } });
    expect(judged.verdict.covered_km).toBe(0);
  });

  it('names no hazard past a gap stop once the pilot would arrive after dark', () => {
    const samples = Array.from({ length: 21 }, (_, i) => ({ atM: length * i / 20, lat: 46 + 0.009 * i, lon: 8, leg: 0, etaMs: Date.parse('2026-06-14T19:05:00Z') + length * i / 20 / speed * 1000, frame: 'f0' }));
    // Sunset is about 19:27 UTC: km 18 is reached at 19:35.
    const values = samples.map(sample => sample.atM >= 2000 && sample.atM < 6000 ? null : clear);
    const judged = judge(points, modelGround(points, samples, values), { samples, values, legs: legWinds(points, samples, values), legSpeedMps: [speed],
      speedSpans: [{ startM: 0, endM: length, speedMps: speed }], blockedAtM: null, hazardSpans: [{ startM: 18_000, endM: 19_000, hazard: 'storm' } as never] }, start, speed, 'air', frames, 'Europe/Zurich');
    expect(judged.end).toMatchObject({ stop: { why: 'unknown' } });
    expect(judged.verdict.verdict.kind).not.toBe('hazard');
  });

  it('judges the forcing model unread at every hour when its check failed', () => {
    const samples = Array.from({ length: 21 }, (_, i) => ({ atM: length * i / 20, lat: 46 + 0.009 * i, lon: 8, leg: 0, etaMs: start + length * i / 20 / speed * 1000, frame: 'f0' }));
    const values = samples.map(() => clear);
    const judged = judge(points, modelGround(points, samples, values), { samples, values, legs: legWinds(points, samples, values), legSpeedMps: [speed],
      speedSpans: [{ startM: 0, endM: length, speedMps: speed }], blockedAtM: null, hazardSpans: [], parent: samples.map(() => undefined) }, start, speed, 'air', frames, 'Europe/Zurich');
    expect(judged).toMatchObject({ verdict: { verdict: { kind: 'unchecked' } }, flags: { parent_unread: true } });
    expect(judged.unchecked(3)).toBe(true);
  });

  it('names the wind where a block starts mid-line, not the stretch before it', () => {
    const samples = Array.from({ length: 21 }, (_, i) => ({ atM: length * i / 20, lat: 46 + 0.009 * i, lon: 8, leg: 0, etaMs: i <= 10 ? start + length * i / 20 / speed * 1000 : Infinity, frame: 'f0' }));
    const values = samples.map(() => clear), half = length / 2;
    const legs = [{ ...legWinds(points, samples, values)[0]!, parts: [[5, 0, half], [-12, -3, half]] as const, partBounds: [[0, half], [half, length]] as const }];
    const judged = judge(points, modelGround(points, samples, values), { samples, values, legs, legSpeedMps: [null],
      speedSpans: [{ startM: 0, endM: half, speedMps: speed }], blockedAtM: half, hazardSpans: [] }, start, speed, 'air', frames, 'Europe/Zurich');
    expect(judged.end).toMatchObject({ stop: { why: 'wind_blocks', tailwind_kmh: -43, crosswind_kmh: 11 } });
  });

  it('misses no forcing reading after dark, where the pack is unread too', () => {
    const samples = Array.from({ length: 21 }, (_, i) => ({ atM: length * i / 20, lat: 46 + 0.009 * i, lon: 8, leg: 0, etaMs: Date.parse('2026-06-14T19:05:00Z') + length * i / 20 / speed * 1000, frame: 'f0' }));
    // Sunset is about 19:27 UTC: neither model is read after dark.
    const dark = (i: number) => darkAt(samples[i]!);
    const values = samples.map((_, i) => dark(i) ? null : clear);
    const judged = judge(points, modelGround(points, samples, values), { samples, values, legs: legWinds(points, samples, values), legSpeedMps: [speed],
      speedSpans: [{ startM: 0, endM: length, speedMps: speed }], blockedAtM: null, hazardSpans: [], parent: samples.map((_, i) => dark(i) ? undefined : { state: 'clear' } as never) }, start, speed, 'air', frames, 'Europe/Zurich');
    expect(judged.end).toMatchObject({ stop: { why: 'night' } });
    expect(judged.flags).toEqual({});
  });

  it('has no lift once the pilot arrives after dark', () => {
    const judged = flown(() => ({}), Date.parse('2026-06-14T19:20:00Z'));
    expect(judged.verdict.verdict.kind).toBe('no_lift');
    expect(judged.end).toMatchObject({ stop: { why: 'night' } });
  });

  it('takes model ground from lift MSL minus lift AGL at the nearest sample with lift', () => {
    const samples = [0, 10_000, 20_000].map(atM => ({ atM, lat: 46, lon: 8, leg: 0, etaMs: start, frame: 'f0' }));
    const ground = modelGround(points, samples, [{ ...clear, liftMslM: 2000, liftAglM: 1000 }, null, { ...clear, liftMslM: 3000, liftAglM: 1000 }]);
    expect(ground.turnpointGround).toEqual([1000, 2000]);
    expect(ground.groundAt).toHaveLength(200);
  });
});

describe('route arguments and limits', () => {
  it('defaults the start to 11:00 local, the next whole hour later, and 11:00 tomorrow from 15:00', () => {
    const zone = 'Europe/Zurich';
    expect(new Date(defaultStart(Date.parse('2026-06-14T05:10:00Z'), zone)).toISOString()).toBe('2026-06-14T09:00:00.000Z');
    expect(new Date(defaultStart(Date.parse('2026-06-14T10:10:00Z'), zone)).toISOString()).toBe('2026-06-14T11:00:00.000Z');
    expect(new Date(defaultStart(Date.parse('2026-06-14T13:10:00Z'), zone)).toISOString()).toBe('2026-06-15T09:00:00.000Z');
    // A half-hour zone starts on its own whole hour.
    expect(new Date(defaultStart(Date.parse('2026-01-14T01:10:00Z'), 'Australia/Adelaide')).toISOString()).toBe('2026-01-14T01:30:00.000Z');
  });

  it('holds at most three route calls in one isolate', () => {
    const held = [routeSlot(), routeSlot(), routeSlot()];
    expect(routeSlot()).toBeNull();
    held[0]!(); held[0]!();
    const next = routeSlot();
    expect(next).not.toBeNull();
    for (const release of [next, held[1], held[2]]) release!();
  });

  it('refuses bad lines before reading anything', async () => {
    let reads = 0, reserved: number | undefined;
    const handler = createMcpHandler(() => createServer({ appOrigin: 'https://windmark.app', now: Date.now, gate: async (work, units) => {
      reserved = units;
      const client = new LaunchClient({ baseUrl: 'https://api.test', fetchImpl: async () => { reads++; return new Response('{}'); } }, { units: 0, closed: false, limit: units ?? 200 });
      return { value: await work(client) };
    } }), { responseMode: 'json', maxSubscriptions: 0, keepAliveMs: 0 });
    const call = async (args: object) => {
      const response = await handler.fetch(new Request('https://mcp.test/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'route', arguments: args } }) }));
      return await response.text();
    };
    const line = { points, speed_kmh: 25, speed_basis: 'still_air' };
    expect(await call({ ...line, points: [points[0]] })).toMatch(/too_small|at least 2|>=2/i);
    expect(await call({ ...line, points: [{ lat: 46, lon: 8 }, { lat: 51, lon: 8 }] })).toContain('longer than 500 km');
    expect(await call({ points, speed_kmh: 25 })).toContain('speed_basis');
    expect(await call({ ...line, run: 'x' })).toContain('run needs model');
    expect(await call({ ...line, toward_deg: 90 })).toContain('Unknown argument toward_deg');
    expect(reads).toBe(0);
    // With the isolate's three slots held, a valid line is told so; once they are free it reaches the API and gives its own slot back.
    const held = [routeSlot(), routeSlot(), routeSlot()];
    expect(await call({ ...line, model: 'gfs' })).toContain('route tool is busy');
    for (const release of held) release!();
    // A valid line reaches the gate, asking for route's 50 units.
    expect(await call({ ...line, model: 'gfs' })).not.toContain('busy');
    expect([reserved, reads > 0]).toEqual([50, true]);
    const free = [routeSlot(), routeSlot(), routeSlot()];
    expect(free.every(Boolean)).toBe(true);
    for (const release of free) release!();
  });
});
