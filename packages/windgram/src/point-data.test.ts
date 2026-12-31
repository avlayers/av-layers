import { expect, it, vi } from 'vitest';
import type { PointFrame } from '@av/client';
import { STAR_FLAG_STORM } from '@av/soaring';
import { fixtureProfileBuild, hourlyOutlookPointBuild, outlookPointBuild } from '~tests/client-point-fixture.ts';
import { fixture, merged, point, siteTerrain } from '~tests/windgram-harness.ts';
import * as profiles from './from-av-profile.ts';
import { createPointDataSource, preparePointData } from './point-data.ts';

const VALID_REASON = { status: 'valid', value: 3 };

it('leaves hours the star rating calls hazardous out of the best day', () => {
  const build = fixtureProfileBuild({ frameHours: [15, 39] });
  expect(build.manifest.layers).toContain('star-rating');
  const [first, second] = build.manifest.frames;
  // The first day climbs higher, but its only hour is a storm hazard.
  const hours = new Map([[first!.validTime, 3000], [second!.validTime, 2000]]);
  const toForecast = ((frames: typeof build.manifest.frames) => ({
    site: { timeZone: 'UTC' },
    hours: frames.map(({ validTime }) => ({ validAt: validTime, mapLift: { mslM: hours.get(validTime)! }, modelTerrainM: 0,
      thermalVelocityMps: 2, surface: { windSpeedMps: 3 }, levels: [] }))
  })) as unknown as ReturnType<typeof profiles.createPointForecast>;
  const frame = (id: string, status: string, value: number) => ({ id, layers: { 'star-rating': { status, value }, 'star-rating-reason': VALID_REASON } }) as unknown as PointFrame;
  const derive = (status: string) => createPointDataSource(build, toForecast, () => true, () => 2)(
    { frames: [frame(first!.id, status, 3.5), frame(second!.id, 'valid', 2)], siteTerrain: undefined }, {});
  expect(derive('valid').bestDayKey).toBe(first!.validTime.slice(0, 10));
  expect(derive('hazard').bestDayKey).toBe(second!.validTime.slice(0, 10));
});

it('ranks map days only and stars the best one before the outlook frames load', () => {
  const build = outlookPointBuild(), frames = build.manifest.frames, map = frames.slice(0, 40);
  // Every hour supported: 31 Oct and 1 Nov span 24 h each and 1 Nov rates higher; the outlook days span as long at 5 stars.
  const toForecast = ((shown: typeof frames) => ({
    site: { timeZone: 'UTC' },
    hours: shown.map(({ validTime }) => ({ validAt: validTime, mapLift: { mslM: 2000 }, modelTerrainM: 0, thermalVelocityMps: 2, surface: { windSpeedMps: 3 }, levels: [] }))
  })) as unknown as ReturnType<typeof profiles.createPointForecast>;
  const frame = (id: string, value: number) => ({ id, layers: { 'star-rating': { status: 'valid', value }, 'star-rating-reason': VALID_REASON } }) as unknown as PointFrame;
  const derive = createPointDataSource(build, toForecast, () => true, () => 2);
  const tail = frames.slice(40).map(({ id }) => frame(id, 5)), mapped = map.map(({ id, validTime }) => frame(id, validTime.startsWith('2026-11-01') ? 3 : 2));
  const all = derive({ frames: [...mapped, ...tail], siteTerrain: undefined }, { totalFrames: frames.length });
  // UTC site, map ending at midnight: 2 Nov holds only the 00:00 map frame, so it is an outlook stub; 6 Nov 00:00 is dropped.
  expect([...all.outlookDays]).toEqual([['2026-11-02', 'about 5 stars'], ['2026-11-03', 'about 5 stars'], ['2026-11-04', 'about 5 stars'], ['2026-11-05', 'about 5 stars']]);
  expect(all.dayKeys.length).toBeGreaterThan(4);
  expect(all.bestDayKey).toBe('2026-11-01');
  // Map frames loaded, tail pages pending: the best day is already set.
  expect(derive({ frames: mapped, siteTerrain: undefined }, { totalFrames: frames.length }).bestDayKey).toBe('2026-11-01');
  // A map frame pending: no best day yet.
  expect(derive({ frames: [...mapped.slice(1), ...tail], siteTerrain: undefined }, { totalFrames: frames.length }).bestDayKey).toBeNull();
});

it('never ranks an outlook stub, even when its night map frame rates highest', () => {
  const build = outlookPointBuild(), frames = build.manifest.frames;
  const toForecast = ((shown: typeof frames) => ({
    site: { timeZone: 'UTC' },
    hours: shown.map(({ validTime }) => ({ validAt: validTime, mapLift: { mslM: 2000 }, modelTerrainM: 0, thermalVelocityMps: 2, surface: { windSpeedMps: 3 }, levels: [] }))
  })) as unknown as ReturnType<typeof profiles.createPointForecast>;
  const frame = (id: string, value: number | 'hazard') => ({ id, layers: { 'star-rating': value === 'hazard' ? { status: 'hazard', value: null } : { status: 'valid', value }, 'star-rating-reason': VALID_REASON } }) as unknown as PointFrame;
  // The 2 Nov 00:00 map frame and the whole stub day rate 5; map days rate 1; a 3 Nov storm names that day.
  const loaded = frames.map(({ id, validTime }, index) => frame(id, validTime.startsWith('2026-11-03T12') ? 'hazard' : index >= 39 ? 5 : 1));
  const data = createPointDataSource(build, toForecast, () => true, () => 2)({ frames: loaded, siteTerrain: undefined }, { totalFrames: frames.length });
  expect(data.bestDayKey).not.toBe('2026-11-02');
  expect(['2026-10-30', '2026-10-31', '2026-11-01']).toContain(data.bestDayKey);
  expect(data.outlookDays.get('2026-11-03')).toBe('hazard');
});

it('ranks a map day on its afternoon tail frames when the map ends at local midday (Auckland, 00Z)', () => {
  const build = outlookPointBuild(), frames = build.manifest.frames, timeZone = 'Pacific/Auckland';
  const local = (validTime: string) => {
    const at = new Date(Date.parse(validTime) + 13 * 3_600_000).toISOString();
    return { day: at.slice(0, 10), hour: Number(at.slice(11, 13)) };
  };
  const toForecast = ((shown: typeof frames) => ({
    site: { timeZone },
    hours: shown.map(({ validTime }) => ({ validAt: validTime, mapLift: { mslM: 2000 }, modelTerrainM: 0, thermalVelocityMps: 2, surface: { windSpeedMps: 3 }, levels: [] }))
  })) as unknown as ReturnType<typeof profiles.createPointForecast>;
  // Daylight hours: 2 on 31 Oct and 1 Nov, 3 on Monday 2 Nov (map to 13:00, tail at 16:00 and 19:00), 5 on outlook days.
  const stars = (index: number, validTime: string) => {
    const { day, hour } = local(validTime);
    if (hour < 9 || hour > 18) return 0;
    return day === '2026-11-02' ? 3 : index >= 40 ? 5 : 2;
  };
  const frame = (id: string, value: number) => ({ id, layers: { 'star-rating': { status: 'valid', value }, 'star-rating-reason': VALID_REASON } }) as unknown as PointFrame;
  const loaded = frames.map(({ id, validTime }, index) => frame(id, stars(index, validTime)));
  const derive = createPointDataSource(build, toForecast, () => true, () => 2);
  const all = derive({ frames: loaded, siteTerrain: undefined }, { totalFrames: frames.length });
  // 10:00-16:00 at 3 stars (9 h) beats 1 Nov's 10:00-16:00 at 2; map frames alone (10:00-13:00) would lose.
  expect(all.bestDayKey).toBe('2026-11-02');
  expect([...all.outlookDays.keys()]).toEqual(['2026-11-03', '2026-11-04', '2026-11-05']);
  // The part-day's afternoon is awaited: with its tail frames pending, no day is starred yet.
  const pending = new Set(frames.filter(({ validTime }, index) => index >= 40 && local(validTime).day === '2026-11-02').map(({ id }) => id));
  expect(pending.size).toBe(3);
  expect(derive({ frames: loaded.filter(({ id }) => !pending.has(id)), siteTerrain: undefined }, { totalFrames: frames.length }).bestDayKey).toBeNull();
});

it('excludes storm-ring 1★ hours and missing checks from bestDayKey (#556)', () => {
  // Day 1 (hours 10–14): five 1★ storm-ring hours. Day 2 (hours 35–38): four clear 4★ hours.
  const build = fixtureProfileBuild({ frameHours: [10, 11, 12, 13, 14, 34, 35, 36, 37, 38] });
  const frames = build.manifest.frames;
  const day1 = frames[0]!.validTime.slice(0, 10), day2 = frames[5]!.validTime.slice(0, 10);
  const toForecast = ((shown: typeof frames) => ({
    site: { timeZone: 'UTC' },
    hours: shown.map(({ validTime }) => ({
      validAt: validTime, mapLift: { mslM: 2500 }, modelTerrainM: 0, thermalVelocityMps: 2, surface: { windSpeedMps: 3 }, levels: []
    }))
  })) as unknown as ReturnType<typeof profiles.createPointForecast>;
  const make = (id: string, layers: Record<string, { status: string; value: number | null }>) => ({ id, layers }) as unknown as PointFrame;
  const derive = createPointDataSource(build, toForecast, () => true, () => 2);

  // 4 clear 4★ hours on day 2 beat 5 1★ storm-ring hours on day 1.
  const stormRingReason = { status: 'valid', value: 13 + (STAR_FLAG_STORM << 5) };
  const stormVsClear = frames.map(({ id, validTime }) => validTime.startsWith(day1)
    ? make(id, { 'star-rating': { status: 'valid', value: 1 }, 'star-rating-reason': stormRingReason })
    : validTime.endsWith('T10:00:00.000Z')
      ? make(id, { 'star-rating': { status: 'valid', value: 0 }, 'star-rating-reason': VALID_REASON })
      : make(id, { 'star-rating': { status: 'valid', value: 4 }, 'star-rating-reason': VALID_REASON }));
  expect(derive({ frames: stormVsClear, siteTerrain: undefined }, {}).bestDayKey).toBe(day2);

  // Missing reason, hazard-data-missing factor (12), or unavailable storm check disqualifies hours; no day qualifies -> null.
  const missingChecks = frames.map(({ id, validTime }, index) => validTime.startsWith(day1)
    ? make(id, { 'star-rating': { status: 'valid', value: 4 } })
    : index % 2 === 0
      ? make(id, { 'star-rating': { status: 'valid', value: 3 }, 'star-rating-reason': { status: 'valid', value: 12 } })
      : make(id, { 'star-rating': { status: 'valid', value: 4 }, 'star-rating-reason': VALID_REASON, 'storm-level': { status: 'unavailable', value: null } }));
  expect(derive({ frames: missingChecks, siteTerrain: undefined }, {}).bestDayKey).toBeNull();
});

it('probes once per mount and reuses the calendar across scrub, frame and terrain updates', () => {
  const fix = fixture([14, 18, 22, 38, 42, 46]), frames = merged(fix);
  const original = profiles.createPointForecast;
  const calls: number[] = [];
  const factory = vi.spyOn(profiles, 'createPointForecast').mockImplementation((...params) => {
    const convert = original(...params);
    return (...args) => { calls.push(args[0].length); return convert(...args); };
  });
  try {
    const input = { frames: frames.slice(0, 2) }, options = { totalFrames: frames.length };
    const { derive, selection } = preparePointData(fix.build, input, { point, timeZone: 'America/New_York' });
    const data = derive(input, options);
    expect(derive({ frames: [...input.frames] }, options)).toBe(data);
    expect(selection.frame(data, 'f038')?.validTime).toBe(frames[3]!.validTime);
    expect(selection.step(data, null, 1)).toBeUndefined();
    expect(selection.step(data, 'f018', 1)).toBe('f022');
    expect(derive({ frames }, options).days).toBe(data.days);
    expect(derive({ frames, siteTerrain: siteTerrain(900) }, options).days).toBe(data.days);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([0, 6, 6, 6]);
  } finally {
    factory.mockRestore();
  }
});

it('ranks only the hourly days when the map goes on into the outlook (#1546)', () => {
  const derive = (mapFrameCount: number) => {
    const build = hourlyOutlookPointBuild();
    build.manifest.mapFrameCount = mapFrameCount;
    const frames = build.manifest.frames, hourly = frames.slice(0, 72);
    const toForecast = ((shown: typeof frames) => ({
      site: { timeZone: 'UTC' },
      hours: shown.map(({ validTime }) => ({ validAt: validTime, mapLift: { mslM: 2000 }, modelTerrainM: 0, thermalVelocityMps: 2, surface: { windSpeedMps: 3 }, levels: [] }))
    })) as unknown as ReturnType<typeof profiles.createPointForecast>;
    // The 3-hourly days rate as well as the best hourly day: equal weather must not hand them the best day.
    const frame = (id: string, value: number) => ({ id, layers: { 'star-rating': { status: 'valid', value }, 'star-rating-reason': VALID_REASON } }) as unknown as PointFrame;
    const best = hourly[30]!.validTime.slice(0, 10);
    const rated = frames.map(({ id, validTime }, i) => frame(id, i >= 72 || validTime.startsWith(best) ? 4 : 2));
    return createPointDataSource(build, toForecast, () => true, () => 2)({ frames: rated, siteTerrain: undefined }, { totalFrames: frames.length });
  };
  const before = derive(72), after = derive(103);
  expect(after.bestDayKey).toBe(before.bestDayKey);
  expect([...after.outlookDays]).toEqual([...before.outlookDays]);
  expect(after.outlookDays.size).toBeGreaterThan(2);
});
