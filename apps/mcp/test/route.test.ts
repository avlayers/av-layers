import { afterEach, expect, it, vi } from 'vitest';
import { routeSampleValues, type RouteSampleValues } from '@av/client';
import { RouteForecast } from '@av/client/route/forecast';
import type { RouteSample } from '@av/client/route/model';
import { destinationPoint } from '@av/contracts/geometry';
import { STAR_CHECK_HAZARD_INPUT_MISSING } from '@av/soaring';
import { fixtureBuild } from '~tests/forecast-fixture';
import { starHour } from '~tests/hour-fixture';
import { departureBuild, northbound } from '~tests/route-flight-fixture';
import { readCorridor, readRoute } from '../src/route.ts';
import { utcMinute } from '../src/hours.ts';
import { LaunchClient } from '../src/upstream.ts';

const build = departureBuild;
const origin = northbound[0]!, startMs = Date.parse(build.manifest.frames[0]!.validTime);
const options = { appOrigin: 'https://app.test', signal: new AbortController().signal, now: () => startMs };
const input = { points: northbound, startMs, speedKmh: 30, speedBasis: 'ground' as const };
const api = new LaunchClient({ baseUrl: 'https://test', fetchImpl: async () => { throw new Error('unexpected network'); } });

function weather(update: (s: RouteSample) => Partial<RouteSampleValues>) {
  const clear = { ...routeSampleValues({ layers: {} }), covered: true, hazard: null, liftMslM: 2500, climbMps: 2, windFromDeg: 0, windMps: 0 };
  const value = (s: RouteSample) => s.frame ? { ...clear, ...update(s) } : null;
  vi.spyOn(RouteForecast.prototype, 'read').mockImplementation(async (_build, samples) => samples.map(value));
  vi.spyOn(RouteForecast.prototype, 'readIfLoaded').mockImplementation((_build, sample) => ({ hit: true as const, value: value(sample) }));
}

afterEach(() => { vi.restoreAllMocks(); });

it('times scheduled legs with dwell, separates still-air and ground pace, and offers cached previews', async () => {
  weather(() => ({ windMps: 10 / 3.6, cloudBaseM: 2800 }));
  const air = await readRoute(api, build, { ...input, speedBasis: 'still_air', detail: 'legs' }, options);
  expect(air).toMatchObject({ supported: true, timing_basis: 'still_air', legs: [{ leg: 1, ground_kmh: 20, min_ceiling_msl_m: 2500 }] });
  expect(air.turnpoints[0]?.weather).toMatchObject({
    ...origin, valid_utc: utcMinute(startMs), valid_local: '2026-03-30T10:00', lift_top_msl_m: 2500, cloudbase_msl_m: 2800,
    bl_mean_wind: { from_deg: 0, mps: 2.8 }
  });
  expect(air.previews?.map(s => s.id)).toEqual(['delay30', 'delay60', 'slower']);
  expect(air.previews?.[0]).toMatchObject({ available: true, start_utc: utcMinute(startMs + 1800000), start_local: '2026-03-30T10:30' });
  const ground = await readRoute(api, build, { ...input, landByMs: startMs + 10800000 }, options);
  expect(ground.turnpoints[0]?.weather).toBeUndefined();
  expect(ground.land_by_margin_min).toBeCloseTo(60, -1);
  expect(Date.parse(air.arrival_utc!) - Date.parse(ground.arrival_utc!)).toBeCloseTo(3600000, -4);
  const points = [origin, destinationPoint(origin, 0, 10000), destinationPoint(origin, 0, 30000)];
  const scheduled = await readRoute(api, build, { ...input, points, dwellS: 300, legSpeedsKmh: [20, 40] }, options);
  expect(Date.parse(scheduled.arrival_utc!) - startMs).toBeCloseTo(3900000, -1);
});

it('holds turnpoint and leg lift under cloudbase in both height references', async () => {
  weather(s => ({ liftAglM: 1500, cloudBaseM: s.atM > 10000 ? 1500 : 1600 }));
  const res = await readRoute(api, build, { ...input, detail: 'legs' }, options);
  expect(res.turnpoints[0]?.weather).toMatchObject({ lift_top_msl_m: 1600, lift_agl_m: 600, ceiling_is_cloudbase: true });
  expect(res.legs?.[0]).toMatchObject({ min_ceiling_msl_m: 1500, min_lift_agl_m: 500, min_peak_pg_climb_mps: 2 });
});

it('withholds leg minima across a no-lift gap', async () => {
  weather(s => s.atM > 10000 && s.atM < 45000
    ? { noLift: true, liftMslM: null, climbMps: null } : { liftAglM: 1500 });
  const res = await readRoute(api, build, { ...input, detail: 'legs' }, options);
  expect(res.legs?.[0]).toMatchObject({ min_ceiling_msl_m: null, min_lift_agl_m: null, min_peak_pg_climb_mps: null });
  expect(res.first_issue?.factor).toBe('no-lift');
});

it('keeps simultaneous warnings and checks trailing rain in its own interval', async () => {
  weather(s => s.frame === 'f0' ? { hazard: 'storm', stormLevel: 3, otherHazards: ['wind-low', 'rain'], cautions: ['wind-aloft'], advisories: ['unstable'] }
    : s.frame === 'f1' ? { hazard: 'rain' } : {});
  const res = await readRoute(api, build, { ...input, startMs: startMs + 60000 }, options);
  expect(res.hazards).toEqual(expect.arrayContaining([
    expect.objectContaining({ factor: 'storm', level: 3 }),
    expect.objectContaining({ factor: 'wind-low' }),
    expect.objectContaining({ factor: 'rain', first_valid_utc: utcMinute(startMs + 3600000), first_valid_local: '2026-03-30T11:00' })
  ]));
  expect(res.cautions[0]?.factor).toBe('wind-aloft');
  expect(res.advisories[0]?.factor).toBe('unstable');
  expect(res.supported).toBe(false);
  expect(res.arrival_utc).toBeUndefined();
  expect(res.assumed_arrival_utc).toBeDefined();
  expect(res.assumed_arrival_local).toBeDefined();
});

it('checks a fixed time along the whole line without generating ETAs', async () => {
  weather(s => s.frame === 'f0' && s.atM > 40000 ? { hazard: 'wind-low' } : {});
  const res = await readRoute(api, build, { ...input, fixed: true }, options);
  expect(res.hazards[0]?.factor).toBe('wind-low');
  expect(res.turnpoints.every(p => p.valid_utc === utcMinute(startMs) && p.valid_local === '2026-03-30T10:00' && !p.eta_utc)).toBe(true);
  expect(res.previews).toBeUndefined();
});

it('withholds ETAs and landing margins from the first unsupported stretch even after wind recovers', async () => {
  weather(s => s.atM > 12000 && s.atM < 30000 ? { windMps: null } : {});
  const res = await readRoute(api, build, { ...input, speedBasis: 'still_air', landByMs: startMs + 14400000 }, options);
  expect(res.unforecast_from_km).toBeGreaterThan(0);
  expect(res.unforecast_km).toBeGreaterThan(0);
  expect(res.turnpoints[0]?.eta_utc).toBeDefined();
  expect(res.turnpoints[1]?.assumed_eta_utc).toBeDefined();
  expect(res.land_by_margin_min).toBeUndefined();
});

it('withholds pickup when sunset comes after the last daylight snapshot and before arrival', async () => {
  weather(() => ({}));
  const points = [{ lat: 0, lon: 179.5 }, { lat: 0.1, lon: 179.5 }];
  const global = fixtureBuild({ model: 'gfs', frames: build.manifest.frames });
  const res = await readRoute(api, global, { ...input, points, landByMs: startMs + 3600000 }, options);
  expect(res.turnpoints[0]?.eta_utc).toBeDefined();
  expect(res).toMatchObject({ supported: false, first_issue: { factor: 'night' } });
  expect(res.land_by_margin_min).toBeUndefined();
});

it('stops at a wind block, excluding downstream weather and all downstream arrivals', async () => {
  weather(s => ({ windMps: 15, hazard: s.atM > 20000 ? 'storm' : null }));
  const res = await readRoute(api, build, { ...input, speedBasis: 'still_air', detail: 'legs' }, options);
  expect(res.turnpoints[1]?.weather).toBeUndefined();
  expect(res).toMatchObject({ supported: false, blocked_km: 0, hazards: [] });
  expect(res.assumed_arrival_utc).toBeUndefined();
});

it('uses the downwind bearing once, truncating a directional trial at the first no-lift gap', async () => {
  weather(s => ({ windFromDeg: 180, windMps: 5, noLift: s.atM > 25000 }));
  const trial = await readCorridor(api, build, { ...input, origin, bearing: 'downwind' }, options);
  expect(trial).toMatchObject({ available: true, bearing_deg: 0, first_issue: { factor: 'no-lift' } });
  expect(trial.checked_km).toBeGreaterThan(0);
  expect(trial.checked_km).toBeLessThanOrEqual(25);
  expect(trial.first_issue).toMatchObject({ first_km: 30 });
});

it('closes an isolated pack reader after failed calls and cancellation', async () => {
  const dispose = vi.spyOn(RouteForecast.prototype, 'dispose');
  const packs = vi.spyOn(api, 'routePack').mockRejectedValue(new Error('offline'));
  const res = await readRoute(api, build, input, options);
  expect(packs).toHaveBeenCalled();
  expect(res.supported).toBe(false);
  expect(res.unchecked.length).toBeGreaterThan(0);
  await expect(readRoute(api, build, input, { ...options, signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
  expect(dispose).toHaveBeenCalledTimes(2);
});

it('retains the child warning and withholds support if the forcing run cannot be checked', async () => {
  weather(() => ({ hazard: 'wind-aloft' }));
  const child = structuredClone(build);
  child.manifest.source.forcingModel = 'gfs';
  vi.spyOn(api, 'latest').mockRejectedValue(new Error('missing parent'));
  const res = await readRoute(api, child, input, options);
  expect(res.supported).toBe(false);
  expect(res.hazards[0]?.factor).toBe('wind-aloft');
  expect(res.unchecked).toContainEqual(expect.objectContaining({ factor: 'parent' }));
});

it.each([
  ['dry', 'rain'], ['rain', 'dry'], ['storm', 'rain'], ['dry', 'missing'], ['dry', 'gap'],
  ['dry', 'unreadable'], ['dry', 'incomplete'], ['expired-incomplete', 'dry'], ['incomplete', 'dry']
] as const)('checks the parent snapshot (%s) and trailing interval (%s) at ETA', async (current, next) => {
  weather(() => ({}));
  const child = structuredClone(build), parent = fixtureBuild({
    model: 'gfs', frames: build.manifest.frames.slice(0, next === 'gap' ? 1 : 2),
    layers: ['star-rating', 'star-rating-reason', 'wind-gust-10m', 'precip-rate', 'storm-level', 'cape-jkg']
  });
  child.manifest.source.forcingModel = 'gfs';
  child.manifest.source.forcingCycle = parent.manifest.cycle;
  vi.spyOn(api, 'latest').mockResolvedValue(parent);
  const samples = vi.spyOn(api, 'samples').mockImplementation(async (_, request) => {
    const frame = parent.manifest.frames.find(f => f.id === request.frames![0])!;
    if (frame.id === 'f1' && next === 'missing') throw new Error('unread');
    const state = frame.id === 'f0' ? current : next;
    const wet = state === 'rain' || state === 'expired-incomplete';
    const storm = state === 'storm', unreadable = state === 'unreadable';
    const checks = state.endsWith('incomplete') ? STAR_CHECK_HAZARD_INPUT_MISSING : 0;
    const hour = starHour(wet || storm || unreadable ? 'hazard' : 4, unreadable ? null : wet ? 'rain' : storm ? 'storm' : 'climb', 0,
      { 'precip-rate': wet ? 2 : 0, 'wind-gust-10m': 1, 'storm-level': storm ? 3 : 0, 'cape-jkg': 120 }, checks);
    return { points: request.points.map((_, index) => ({ index, sample: { frames: [{ ...hour, ...frame }] } })) } as Awaited<ReturnType<LaunchClient['samples']>>;
  });
  const result = await readRoute(api, child, { ...input, startMs: startMs + 300000, points: [origin, destinationPoint(origin, 0, 5000)] }, options);
  expect(samples).toHaveBeenCalledTimes(next === 'gap' ? 1 : 2);
  const supported = current === 'rain' && next === 'dry';
  expect(result.supported).toBe(supported);
  if (!supported) expect(result.arrival_utc).toBeUndefined();
  const rain = expect.objectContaining({ source: 'GFS', factor: 'rain', first_valid_utc: parent.manifest.frames[1] && utcMinute(Date.parse(parent.manifest.frames[1].validTime)), first_valid_local: '2026-03-30T11:00' });
  const storm = expect.objectContaining({ source: 'GFS', factor: 'storm', first_valid_utc: utcMinute(Date.parse(parent.manifest.frames[0]!.validTime)), first_valid_local: '2026-03-30T10:00' });
  expect(result.hazards).toEqual(current === 'storm' ? [storm, rain] : next === 'rain' ? [rain] : []);
  if (next === 'rain') expect(result.verdict).toMatchObject({ kind: 'parent-hazard', factor: current === 'storm' ? 'storm' : 'rain' });
  const unchecked = current === 'expired-incomplete' ? 'hazard-checks' : current === 'incomplete' ? 'parent'
    : next === 'rain' || next === 'dry' ? null : 'parent-interval';
  expect(result.unchecked.map(i => i.factor)).toEqual(unchecked ? [unchecked] : []);
});

it('declines to pick a downwind bearing in calm air', async () => {
  weather(() => ({ windMps: 0, windFromDeg: null }));
  const trial = await readCorridor(api, build, { ...input, origin, bearing: 'downwind' }, options);
  expect(trial).toEqual({ available: false, reason: 'no-direction' });
});
