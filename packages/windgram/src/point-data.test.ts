import { expect, it } from 'vitest';
import { pointLiftExpectation, type PointFrame } from '@av/client';
import { fixtureProfileBuild, outlookPointBuild } from '../../../tests/client-point-fixture.ts';
import type { createPointForecast } from './from-av-profile.ts';
import { createPointDataSource } from './point-data.ts';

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
  })) as unknown as ReturnType<typeof createPointForecast>;
  const frame = (id: string, status: string, value: number) => ({ id, layers: { 'star-rating': { status, value } } }) as unknown as PointFrame;
  const derive = (status: string) => createPointDataSource(build, toForecast, pointLiftExpectation(build), () => 2)(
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
  })) as unknown as ReturnType<typeof createPointForecast>;
  const frame = (id: string, value: number) => ({ id, layers: { 'star-rating': { status: 'valid', value } } }) as unknown as PointFrame;
  const derive = createPointDataSource(build, toForecast, pointLiftExpectation(build), () => 2);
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
  })) as unknown as ReturnType<typeof createPointForecast>;
  const frame = (id: string, value: number | 'hazard') => ({ id, layers: { 'star-rating': value === 'hazard' ? { status: 'hazard', value: null } : { status: 'valid', value } } }) as unknown as PointFrame;
  // The 2 Nov 00:00 map frame and the whole stub day rate 5; map days rate 1; a 3 Nov storm names that day.
  const loaded = frames.map(({ id, validTime }, index) => frame(id, validTime.startsWith('2026-11-03T12') ? 'hazard' : index >= 39 ? 5 : 1));
  const data = createPointDataSource(build, toForecast, pointLiftExpectation(build), () => 2)({ frames: loaded, siteTerrain: undefined }, { totalFrames: frames.length });
  expect(data.bestDayKey).not.toBe('2026-11-02');
  expect(['2026-10-30', '2026-10-31', '2026-11-01']).toContain(data.bestDayKey);
  expect(data.outlookDays.get('2026-11-03')).toBe('storms');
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
  })) as unknown as ReturnType<typeof createPointForecast>;
  // Daylight hours: 2 on 31 Oct and 1 Nov, 3 on Monday 2 Nov (map to 13:00, tail at 16:00 and 19:00), 5 on outlook days.
  const stars = (index: number, validTime: string) => {
    const { day, hour } = local(validTime);
    if (hour < 9 || hour > 18) return 0;
    return day === '2026-11-02' ? 3 : index >= 40 ? 5 : 2;
  };
  const frame = (id: string, value: number) => ({ id, layers: { 'star-rating': { status: 'valid', value } } }) as unknown as PointFrame;
  const loaded = frames.map(({ id, validTime }, index) => frame(id, stars(index, validTime)));
  const derive = createPointDataSource(build, toForecast, pointLiftExpectation(build), () => 2);
  const all = derive({ frames: loaded, siteTerrain: undefined }, { totalFrames: frames.length });
  // 10:00-16:00 at 3 stars (9 h) beats 1 Nov's 10:00-16:00 at 2; map frames alone (10:00-13:00) would lose.
  expect(all.bestDayKey).toBe('2026-11-02');
  expect([...all.outlookDays.keys()]).toEqual(['2026-11-03', '2026-11-04', '2026-11-05']);
  // The part-day's afternoon is awaited: with its tail frames pending, no day is starred yet.
  const pending = new Set(frames.filter(({ validTime }, index) => index >= 40 && local(validTime).day === '2026-11-02').map(({ id }) => id));
  expect(pending.size).toBe(3);
  expect(derive({ frames: loaded.filter(({ id }) => !pending.has(id)), siteTerrain: undefined }, { totalFrames: frames.length }).bestDayKey).toBeNull();
});
