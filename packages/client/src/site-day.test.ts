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

it('finds a sunset after local midnight and keeps the light before sunrise (#2063)', () => {
  const reykjavik = siteDay('2026-06-21', 'Atlantic/Reykjavik', { lat: 64.13, lon: -21.9 }).sun!;
  expect(new Date(reykjavik.sunrise).toISOString().slice(0, 16)).toBe('2026-06-21T02:55');
  expect(new Date(reykjavik.sunset).toISOString().slice(0, 16)).toBe('2026-06-22T00:03');
  expect(siteDay('2026-06-21', 'Europe/Oslo', { lat: 69.65, lon: 18.95 }).sun).toBeNull();
  const zurich = siteDay('2026-06-21', 'Europe/Zurich', { lat: 47.37, lon: 8.54 }).sun!;
  expect([zurich.sunrise, zurich.sunset].map(ms => new Date(ms).toISOString().slice(11, 16))).toEqual(['03:29', '19:26']);
  // Nome: the last day's sunset is at 01:45, this one's sunrise at 04:20, and the day ends at midnight.
  const nome = siteDay('2026-06-16', 'America/Nome', { lat: 64.5, lon: -165.4 });
  expect([0, 1, 2, 3, 4].map(hour => nome.daylight(nome.start + hour * 3_600_000))).toEqual([true, true, false, false, false]);
  expect(nome.daylight(nome.end)).toBe(false);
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
