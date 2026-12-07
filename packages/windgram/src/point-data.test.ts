import { expect, it } from 'vitest';
import { pointLiftExpectation, type PointFrame } from '@av/client';
import { fixtureProfileBuild } from '../../../tests/client-point-fixture.ts';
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
