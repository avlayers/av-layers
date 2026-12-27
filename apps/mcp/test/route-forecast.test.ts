import { describe, expect, it, vi } from 'vitest';
import { decodeRoutePack, encodeRoutePack, routePackCells, routePackDays, routePackNativeCells, routePackSurface, ROUTE_PACK_NULL } from '@av/contracts/route-pack';
import { finishStarRating, rateStarColumn, starReasonCode } from '@av/soaring';
import { thermalVelocityForNetClimb } from '@av/contracts/units';
import type { PinnedBuild } from '@av/client';
import { fixtureBuild } from '~tests/forecast-fixture';
import { starHour } from '~tests/hour-fixture';
import { RouteRefusal, routeForecast } from '../src/route.ts';
import type { LaunchClient } from '../src/upstream.ts';

// 22 km north over Armenia on the WRF grid, from 10:00 local (06:00Z) on hourly frames f005-f026.
const HOUR = 3_600_000, cycleMs = Date.parse('2026-10-30T00:00:00.000Z');
const hourly = (from: number, length: number) => Array.from({ length }, (_, i) => {
  const validTime = new Date(cycleMs + (i + from) * HOUR).toISOString();
  return { id: `f${String(i + from).padStart(3, '0')}`, validTime, intervalStart: new Date(cycleMs + (i + from - 1) * HOUR).toISOString(), intervalEnd: validTime };
});
const frames = hourly(5, 22);
const NATIVE = ['star-rating', 'star-rating-reason', 'wind-gust-10m', 'cape-jkg', 'precip-rate', 'storm-level'] as const;
const layers = ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'bl-mean-wind-u', 'bl-mean-wind-v', ...NATIVE] as const;
// A real daytime rating, so every weather check reads as made.
const rating = finishStarRating(rateStarColumn({
  daylight: true, terrainM: 1000, reliefM: 0, ridgeM: 1000, thermalTopM: 2400, thermalVelocityMps: thermalVelocityForNetClimb(2), effectiveCloudLimitM: 2400,
  surfaceLclM: 2400, mixedLayerLclM: 2600, saturatedLayerM: 0, thermalTopRhPercent: 45, surfacePressureHpa: 900, wind10mMps: 2, gust10mMps: 4,
  blMeanWindMps: 0, crestWindMps: 3, lowWindMps: 2, nearWindMps: 2, clearWindMps: 3, clearHazardWindMps: 3, windProfileMissing: false, capeJkg: 50, lowCloudPercent: 10
}, { convectionResolving: true, climbScale: 1, capeFactor: 1, gustWindowH: 0, lowCloudTopHpa: 642 }), 0, 0);
const points = [{ lat: 40.3, lon: 44.7 }, { lat: 40.5, lon: 44.7 }];
const request = { points, start: '2026-10-30T10:00', speed_kmh: 20, speed_basis: 'still_air' as const, model: 'av-wrf' as const };

const WEATHER = { 'wind-gust-10m': 4, 'precip-rate': 0, 'cape-jkg': 50, 'storm-level': 0 };
const STORMS = starReasonCode({ status: 'valid', stars: 2, factor: 'storms', checks: rating.checks, flags: 0 })!;
const gusts = starReasonCode({ status: 'hazard', stars: 0, factor: 'gusts', checks: rating.checks, flags: 0 })!;

/** A pack of 2400 m MSL lift 1400 m above ground, calm, with that rating everywhere; no lift reading at `unread` frames. */
function pack(build: PinnedBuild, block: readonly [number, number], day: number, unread: ReadonlySet<string> = new Set(), stormy: ReadonlySet<string> = new Set(), northerlyMps = 0) {
  const fine = routePackSurface(build.manifest.surfaces)!.grid, native = build.manifest.surfaces.find(s => s.kind === 'native')!.grid;
  const [first, count] = routePackDays(build.manifest.frames, fine)[day]!;
  const ids = build.manifest.frames.slice(first, first + count).map(f => f.id);
  const [columns, rows] = routePackCells(fine, block), size = columns * rows, cells = routePackNativeCells(fine, native, block);
  const fill = (perLayer: readonly number[], n: number) => Int16Array.from({ length: perLayer.length * ids.length * n }, (_, i) => perLayer[Math.floor(i / (ids.length * n))]!);
  const values = fill([2400, 1400, 250, 0, -northerlyMps * 100], size), nValues = fill([rating.stars! * 100, starReasonCode(rating)! * 100, 400, 5000, 0, 0], cells.length);
  ids.forEach((id, f) => {
    if (stormy.has(id)) nValues.fill(STORMS * 100, (ids.length + f) * cells.length, (ids.length + f + 1) * cells.length);
    if (unread.has(id)) for (const layer of [0, 1]) values.fill(ROUTE_PACK_NULL, (layer * ids.length + f) * size, (layer * ids.length + f + 1) * size);
  });
  return decodeRoutePack(encodeRoutePack({
    version: 2, buildId: build.manifest.buildId, block: [block[0], block[1]], columns, rows, frames: ids,
    layers: ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'bl-mean-wind-u', 'bl-mean-wind-v'], scales: [1, 1, 100, 100, 100], values, flags: new Uint8Array(values.length),
    native: { cells, layers: [...NATIVE], scales: [100, 100, 100, 100, 100, 100], values: nValues, flags: new Uint8Array(nValues.length) }
  }));
}

function call(build: PinnedBuild, options: { units?: number; lose?: boolean; start?: string; unread?: ReadonlySet<string>; speed?: number; now?: number; count?: boolean; northerlyMps?: number; basis?: 'ground_average'; parent?: PinnedBuild; gusty?: ReadonlySet<string>; stormy?: ReadonlySet<string> } = {}) {
  const meter = { units: options.units ?? 0, closed: false, limit: 50 };
  let first = true;
  // With `count`, each request is metered as the Worker's upstream client meters it.
  const metered = <A extends unknown[], R>(work: (...args: A) => R) => (...args: A) => { if (options.count) meter.units++; return work(...args); };
  const routePack = vi.fn(metered(async (pinned: PinnedBuild, block: readonly [number, number], day: number) => {
    if (options.lose && first) { first = false; throw new Error('lost'); }
    return pack(pinned, block, day, options.unread, options.stormy, options.northerlyMps);
  }));
  // Without `parent` the forcing model is never found and its check stays unread; with it, it warns of gusts at `gusty` frames.
  const latest = metered(async (model: string) => model === 'av-wrf' ? build : options.parent ?? Promise.reject(new Error('no parent')));
  const samples = vi.fn(metered(async (_: PinnedBuild, { points: asked, frames: [frame] }: { points: unknown[]; frames: string[] }) => ({
    points: asked.map((_, index) => ({ index, sample: { frames: [{ ...(options.gusty?.has(frame!) ? starHour('hazard', gusts, 0, WEATHER) : starHour(rating.stars!, starReasonCode(rating)!, 0, WEATHER)), id: frame! }] } }))
  })));
  const api = { latest, routePack, samples, meter } as unknown as LaunchClient;
  const answer = routeForecast(api, { ...request, ...(options.start ? { start: options.start } : {}), ...(options.speed ? { speed_kmh: options.speed } : {}), ...(options.basis ? { speed_basis: options.basis } : {}) }, { appOrigin: 'https://windmark.app', now: () => options.now ?? cycleMs + 5 * HOUR, signal: new AbortController().signal });
  return { answer: answer as Promise<Awaited<typeof answer> & { stretches: { kind: string }[] }>, routePack, samples, meter };
}

describe('route through the tool', () => {
  const plain = fixtureBuild({ model: 'av-wrf', frames, layers: [...layers] });
  // A nested run forced by GFS, and that GFS run kept past the fixture's expiry: new ones each test, since the forcing readings are cached by build.
  const nestedRun = (list = frames) => fixtureBuild({ model: 'av-wrf', frames: list, layers: [...layers], source: { model: 'av-wrf', provider: 'AV', forcingModel: 'gfs' } as never });
  const forcingRun = () => ({ ...fixtureBuild({ model: 'gfs', frames, layers: [...NATIVE] }), expiresAtMs: Infinity });

  it('reads a clear line on frozen packs to its goal', async () => {
    const { answer, routePack } = call(plain);
    const result = await answer;
    expect(result).toMatchObject({ verdict: { kind: 'ceiling', lift_top_msl_m: 2400 }, goal: { local_time: '11:05' }, length_km: 22 });
    expect(result.stretches).toEqual([{ kind: 'good', from_km: 0, to_km: 22, local_time: '10:00', lift_top_msl_m: 2400, climb_mps: 3.9 }]);
    // An hour earlier is flown too, and an alternative read in full carries no unforecast_km.
    expect(result.alternatives.start_minus_60_min).toEqual({ verdict: expect.objectContaining({ kind: 'ceiling' }), covered_km: 22, goal: { local_time: '10:05' } });
    // A later start reads new hours; a slower wing only the base's.
    expect(result.alternatives.start_plus_60_min).not.toHaveProperty('same_hours_read');
    expect(result.alternatives.speed_minus_5_kmh).toMatchObject({ same_hours_read: true });
    expect(JSON.stringify(result).length).toBeLessThan(6000);
    expect(routePack).toHaveBeenCalled();
  });

  it('never calls a line with a lost pack a clear one', async () => {
    const { answer, routePack } = call(plain, { lose: true });
    const result = await answer;
    // The line sits in one pack: nothing is read.
    expect(result.verdict.kind).toBe('no_forecast');
    // A failed pack is not asked for again in the same call.
    const asked = routePack.mock.calls.map(([, block, day]) => `${block.join()}:${day}`);
    expect(new Set(asked).size).toBe(asked.length);
  });

  it('leaves a nested run unchecked where the forcing model could not be read, in the verdict, stretches and alternatives', async () => {
    const result = await call(nestedRun()).answer;
    expect(result).toMatchObject({ verdict: { kind: 'unchecked' }, parent_unread: true });
    expect(result.stretches.map(stretch => stretch.kind)).toEqual(['unchecked']);
    expect(result.alternatives.start_plus_30_min).toMatchObject({ verdict: { kind: 'unchecked' } });
  });

  it('reads the hours an alternative flies into, and answers not_available past the budget', async () => {
    // From 03:00 local (23:00Z) the line ends on the 00Z frame; an hour later it reaches 01Z, in the next day's pack (from f025).
    const { answer, routePack } = call(plain, { start: '2026-10-31T03:00' });
    expect((await answer).alternatives.start_plus_60_min).not.toBe('not_available');
    expect(new Set(routePack.mock.calls.map(([, , day]) => day))).toEqual(new Set([0, 1]));
    const tight = await call(plain, { start: '2026-10-31T03:00', units: 42 }).answer;
    expect(tight.alternatives).toMatchObject({ start_plus_60_min: 'not_available', speed_minus_5_kmh: { covered_km: 0 } });
  });

  it('judges a later start on the ground any reading of the call gives', async () => {
    // At 60 km/h the base flight reads only the 06Z frame, which has no lift reading, so it gives no ground; an hour later it reads lift.
    const result = await call(plain, { unread: new Set(['f006']), speed: 60 }).answer;
    expect(result.verdict.kind).toBe('no_forecast');
    expect((result.alternatives.start_plus_60_min as { covered_km: number }).covered_km).toBe(22);
  });

  it('reads the forcing model at each flight\'s own arrivals', async () => {
    // The fixture's runs expire in 2026-11; this one is held as current.
    // At 60 km/h the base flight reads only the 06Z hour, where the forcing model warns of gusts; an hour later it reads 07Z, clear.
    const { answer, samples } = call(nestedRun(), { parent: forcingRun(), gusty: new Set(['f006']), speed: 60 });
    const result = await answer;
    expect(result.verdict).toMatchObject({ kind: 'parent_hazard', factor: 'gusts' });
    expect(result.alternatives.start_plus_60_min).toMatchObject({ verdict: { kind: 'ceiling' } });
    expect(samples.mock.calls.map(([, { frames: [frame] }]) => frame)).toEqual(expect.arrayContaining(['f006', 'f007']));
  });

  it('checks the forcing model for alternatives in daylight after a start in the dark', async () => {
    const result = await call(nestedRun(hourly(1, 26)), { start: '2026-10-30T06:30', speed: 60, now: cycleMs }).answer as Awaited<ReturnType<typeof call>['answer']> & { alternatives: Record<string, object> };
    expect(result).toMatchObject({ stop: { why: 'night' } });
    expect(result.alternatives.start_plus_60_min).toMatchObject({ verdict: { kind: 'unchecked' }, parent_unread: true });
  });

  it('applies no wind to a ground average, and says when the wind would not let it hold', async () => {
    // 22 km north at 20 km/h into a 6 m/s (22 km/h) northerly.
    const still = await call(plain, { northerlyMps: 6 }).answer;
    expect(still).toMatchObject({ verdict: { kind: 'headwind' }, stop: { why: 'wind_blocks', km: 0 } });
    expect(still).not.toHaveProperty('ground_average_unlikely');
    const ground = await call(plain, { northerlyMps: 6, basis: 'ground_average' }).answer;
    expect(ground).toMatchObject({ goal: { local_time: '11:05' }, ground_average_unlikely: { km: 0, tailwind_kmh: -22, crosswind_kmh: 0 } });
    expect(await call(plain, { northerlyMps: 3, basis: 'ground_average' }).answer).not.toHaveProperty('ground_average_unlikely');
  });

  it('lists the unknown stretch a line stops on whole, until dark', async () => {
    // Read again after dark: those samples are no-lift by the sun alone, and are not listed.
    const unread = new Set(['f013', 'f014']);
    const result = await call(plain, { start: '2026-10-30T16:30', speed: 8, unread }).answer;
    expect(result).toMatchObject({ stop: { why: 'unknown' }, turnpoints: [{ km: 0, arrival: '16:30' }, { km: 22, arrival: null }] });
    const last = result.stretches.at(-1)! as { kind: string; to_km: number };
    expect(last).toMatchObject({ kind: 'unknown' });
    expect(last.to_km).toBeGreaterThan(result.stop!.km);
    expect(last.to_km).toBeLessThan(22);
    // Unread to the goal, the stretch still ends at dark.
    const dark = await call(plain, { start: '2026-10-30T16:30', speed: 8, unread: new Set(frames.slice(8).map(frame => frame.id)) }).answer;
    expect((dark.stretches.at(-1)! as { kind: string; to_km: number }).to_km).toBeLessThan(22);
  });

  it('never reads past the budget: alternatives skip the forcing check it has no room for', async () => {
    const { answer, meter } = call(nestedRun(), { parent: forcingRun(), count: true, units: 37 });
    const result = await answer as Awaited<ReturnType<typeof call>['answer']> & { alternatives: Record<string, object> };
    expect(result).toMatchObject({ verdict: { kind: 'ceiling' } });
    expect(result.alternatives.start_plus_60_min).toMatchObject({ verdict: { kind: 'unchecked' }, parent_unread: true });
    expect(meter.units).toBeLessThanOrEqual(44);
  });

  it('reads nothing of the forcing model for a line flown wholly in the dark', async () => {
    const { answer, meter, routePack } = call(nestedRun(), { parent: forcingRun(), count: true, start: '2026-10-30T20:00' });
    expect(await answer).toMatchObject({ stop: { why: 'night' } });
    // One latest for the line's own model, then its packs.
    expect(meter.units).toBe(1 + routePack.mock.calls.length);
  });

  it('lists storm risk on course whatever the verdict', async () => {
    const result = await call(nestedRun(), { parent: forcingRun(), gusty: new Set(['f006']), stormy: new Set(['f006']), speed: 60 }).answer as Awaited<ReturnType<typeof call>['answer']> & { hazards_on_arrival: object[] };
    expect(result).toMatchObject({ verdict: { kind: 'parent_hazard' } });
    expect(result.hazards_on_arrival).toContainEqual(expect.objectContaining({ factor: 'storm-risk', advisory: true }));
    expect(result.stretches).toContainEqual(expect.objectContaining({ kind: 'unstable', factor: 'storm-risk' }));
  });

  it('reads the forcing model for no hour after dark', async () => {
    // Sunset in Yerevan on 30 October is about 17:40 local (13:40Z): from 17:00 local the line flies into the dark.
    const { answer, samples } = call(nestedRun(), { parent: forcingRun(), start: '2026-10-30T17:00' });
    const result = await answer;
    // The stop is the dark, and the forcing model was read for every daylight arrival.
    expect(result).toMatchObject({ stop: { why: 'night' } });
    expect(result).not.toHaveProperty('parent_unread');
    expect(samples.mock.calls.map(([, { frames: [frame] }]) => frame).every(frame => frame! <= 'f014')).toBe(true);
  });

  it('refuses a named model that reaches no turnpoint, rather than answer no_forecast', async () => {
    const api = { latest: async () => plain, meter: { units: 0, closed: false, limit: 50 } } as unknown as LaunchClient;
    const far = { ...request, points: [{ lat: 10, lon: 10 }, { lat: 10.2, lon: 10 }] };
    await expect(routeForecast(api, far, { appOrigin: 'https://windmark.app', now: () => cycleMs + 5 * HOUR, signal: new AbortController().signal }))
      .rejects.toThrow('av-wrf does not cover this line');
  });

  it('says a past start has passed, not that the forecast is missing', async () => {
    await expect(call(plain, { start: '2026-10-29T10:00' }).answer).rejects.toThrow(/^That start has passed/);
  });

  it('flies no earlier start that has passed, and refuses a date the calendar lacks or a line with no length', async () => {
    const result = await call(plain, { now: cycleMs + 6 * HOUR }).answer;
    expect(result.alternatives).toMatchObject({ start_minus_60_min: 'not_available', start_plus_60_min: { goal: { local_time: '12:05' } } });
    for (const start of ['2026-11-31T10:00', '2026-13-10T10:00', '2026-02-00T10:00Z']) await expect(call(plain, { start }).answer).rejects.toThrow('start is not a date on the calendar');
    const api = { latest: async () => plain, meter: { units: 0, closed: false, limit: 50 } } as unknown as LaunchClient;
    await expect(routeForecast(api, { ...request, points: [points[0]!, points[0]!] }, { appOrigin: 'https://windmark.app', now: () => cycleMs, signal: new AbortController().signal }))
      .rejects.toThrow('under 1 km');
  });

  it('refuses a line past the read budget before reading anything', async () => {
    const { answer, routePack } = call(plain, { units: 44 });
    await expect(answer).rejects.toBeInstanceOf(RouteRefusal);
    expect(routePack).not.toHaveBeenCalled();
  });
});
