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
  expect(all.mapFrames).toEqual(new Set(map.map(({ id }) => id)));
  expect(all.dayKeys.length).toBeGreaterThan(4);
  expect(all.bestDayKey).toBe('2026-11-01');
  // Map frames loaded, tail pages pending: the best day is already set.
  expect(derive({ frames: mapped, siteTerrain: undefined }, { totalFrames: frames.length }).bestDayKey).toBe('2026-11-01');
  // A map frame pending: no best day yet.
  expect(derive({ frames: [...mapped.slice(1), ...tail], siteTerrain: undefined }, { totalFrames: frames.length }).bestDayKey).toBeNull();
});
