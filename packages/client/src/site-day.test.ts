import { expect, it } from 'vitest';
import { comparisonInstant, expectedDaylight, siteDay } from './site-day.ts';
import type { PinnedBuild } from './client-types.ts';

it('includes long NZ evenings and excludes polar winter twilight', () => {
  const summer = siteDay('2026-12-16', 'Pacific/Auckland', { lat: -44.7, lon: 169.1 });
  expect(summer.daylight(Date.parse('2026-12-16T07:00Z'))).toBe(true);
  expect(summer.daylight(Date.parse('2026-12-16T11:00Z'))).toBe(false);
  const tromso = { lat: 69.65, lon: 18.95 };
  expect(siteDay('2026-12-21', 'Europe/Oslo', tromso).daylight(Date.parse('2026-12-21T11:00Z'))).toBe(false);
  expect(siteDay('2026-06-21', 'Europe/Oslo', tromso).daylight(Date.parse('2026-06-20T22:00Z'))).toBe(true);
});

it('keeps half-hour offsets, skips a nonexistent hour and preserves either instance of a repeated clock', () => {
  const adelaide = siteDay('2026-01-01', 'Australia/Adelaide', { lat: -34.9, lon: 138.6 });
  expect(adelaide.start).toBe(Date.parse('2025-12-31T13:30Z'));
  const zone = 'America/New_York', point = { lat: 40.7, lon: -74 };
  const spring = siteDay('2026-03-08', zone, point), autumn = siteDay('2026-11-01', zone, point);
  expect([spring.end - spring.start, autumn.end - autumn.start]).toEqual([23 * 3_600_000, 25 * 3_600_000]);
  expect(comparisonInstant('2026-03-08', Date.parse('2026-03-07T07:30Z'), zone)).toBeNaN();
  expect(comparisonInstant('2026-11-01', Date.parse('2026-10-31T05:30Z'), zone)).toBe(Date.parse('2026-11-01T05:30Z'));
  expect(comparisonInstant('2026-11-01', Date.parse('2026-11-02T06:30Z'), zone)).toBe(Date.parse('2026-11-01T06:30Z'));
});

it('counts a complete three-hour polar schedule across a cut-off horizon', () => {
  const day = siteDay('2026-06-21', 'UTC', { lat: 75, lon: 0 });
  const frames = Array.from({ length: 8 }, (_, i) => {
    const t = day.start + i * 10_800_000;
    return { validTime: new Date(t).toISOString(), intervalStart: new Date(t - 10_800_000).toISOString(), intervalEnd: new Date(t).toISOString() };
  });
  for (const available of [frames, frames.slice(1, 5)]) {
    const build = { manifest: { frames: available, model: 'gfs', cycle: frames[0]!.validTime } } as unknown as PinnedBuild;
    expect(expectedDaylight(day, build)).toBe(8);
  }
});
