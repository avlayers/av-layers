import { describe, expect, it } from 'vitest';
import { localMs, zoneClock } from '@av/client';
import { clockAt, dayName } from './clock.ts';

describe('the clock of a place', () => {
  const vienna = clockAt('Europe/Vienna', Date.UTC(2026, 7, 13, 8, 6));
  it('counts hours from the midnight that began today', () => {
    expect(vienna.now).toBeCloseTo(10.1, 5);
    expect([vienna.date(0), vienna.date(-1), vienna.date(20)]).toEqual(['2026-08-13', '2026-08-12', '2026-09-02']);
    expect(new Date(vienna.ms(24 + 14)).toISOString()).toBe('2026-08-14T12:00:00.000Z');
    expect(vienna.t(vienna.ms(61.25))).toBeCloseTo(61.25, 9);
  });
  it('keeps two in the afternoon there when the clocks change', () => {
    const autumn = clockAt('Europe/Vienna', Date.UTC(2026, 9, 24, 8));
    expect([new Date(autumn.ms(14)).toISOString(), new Date(autumn.ms(38)).toISOString()]).toEqual([
      '2026-10-24T12:00:00.000Z',
      '2026-10-25T13:00:00.000Z'
    ]);
    expect(autumn.t(autumn.ms(38))).toBe(38);
  });
  it('knows the day on the other side of the world', () => {
    const auckland = clockAt('Pacific/Auckland', Date.UTC(2026, 7, 13, 14));
    expect(auckland.date(0)).toBe('2026-08-14');
    expect([auckland.day('2026-08-13'), auckland.day('2026-08-14'), auckland.day('2026-09-01')]).toEqual([-1, 0, 18]);
  });
});
it('agrees with the clock of the old app', () => {
  const zones = [
    'Europe/Vienna',
    'America/Denver',
    'Asia/Kolkata',
    'Asia/Kathmandu',
    'Australia/Lord_Howe',
    'America/Santiago',
    'America/St_Johns',
    'Africa/Cairo',
    'Pacific/Apia',
    'UTC',
    'Etc/UTC',
    'Nowhere/Land'
  ];
  const start = Date.UTC(2026, 0, 1, 3, 7);
  for (const zone of zones)
    for (let i = 0; i < 730; i++) {
      const now = start + i * 12.3 * 3_600_000;
      const clock = clockAt(zone, now);
      const here = zoneClock(now, zone)!;
      expect([clock.date(0), clock.now], `${zone} ${new Date(now).toISOString()}`).toEqual([
        here.day,
        here.minute / 60
      ]);
      for (const [day, minute] of [
        [0, 0],
        [0, 150],
        [1, 30],
        [1, 135],
        [6, 780],
        [-1, 1439]
      ] as const)
        expect(clock.ms(day * 24 + minute / 60), `${zone} ${clock.date(day)} ${minute}`).toBe(
          localMs(clock.date(day), minute, zone)
        );
    }
});
it('names a day', () => {
  expect(dayName('2026-08-13')).toEqual({ short: 'Thu', long: 'Thursday', number: 13, isWeekend: false });
  expect(['2026-08-14', '2026-08-15', '2026-08-16'].map(date => dayName(date).isWeekend)).toEqual([false, true, true]);
});
