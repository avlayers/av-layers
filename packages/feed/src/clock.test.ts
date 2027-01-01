import { describe, expect, it } from 'vitest';
import { localMs, zoneClock } from '@av/client';
import { clockAt, dayName } from './clock.ts';

describe('the clock of a place', () => {
  const vienna = clockAt('Europe/Vienna', Date.UTC(2026, 7, 13, 8, 6));
  it('counts hours from the midnight at the start of today', () => {
    expect(vienna.now).toBeCloseTo(10.1, 5);
    expect([vienna.date(0), vienna.date(-1), vienna.date(20)]).toEqual(['2026-08-13', '2026-08-12', '2026-09-02']);
    expect(new Date(vienna.ms(24 + 14)).toISOString()).toBe('2026-08-14T12:00:00.000Z');
    expect(vienna.t(vienna.ms(61.25))).toBeCloseTo(61.25, 9);
  });
  it('retains sub-minute arrivals for weather while showing whole minutes', () => {
    for (const ms of [20_000, 1_780_000]) {
      const instant = vienna.ms(10 + ms / 3_600_000);
      expect(instant).toBe(Date.UTC(2026, 7, 13, 8) + ms);
      expect(vienna.t(instant)).toBe(10 + Math.floor(ms / 60_000) / 60);
    }
  });
  it('handles daylight saving time', () => {
    const autumn = clockAt('Europe/Vienna', Date.UTC(2026, 9, 24, 8));
    expect([new Date(autumn.ms(14)).toISOString(), new Date(autumn.ms(38)).toISOString()]).toEqual([
      '2026-10-24T12:00:00.000Z',
      '2026-10-25T13:00:00.000Z'
    ]);
    expect(autumn.t(autumn.ms(38))).toBe(38);
  });
  it('picks the first occurrence on fall-back DST transitions in both UTC+ and UTC- zones', () => {
    // Europe/Zurich (UTC+2 -> UTC+1 at 2026-10-25T01:00Z): 02:00–02:59 occurs twice.
    const zurich = clockAt('Europe/Zurich', Date.UTC(2026, 9, 25, 10));
    expect(new Date(zurich.ms(2)).toISOString()).toBe('2026-10-25T00:00:00.000Z');
    expect(new Date(zurich.ms(2.5)).toISOString()).toBe('2026-10-25T00:30:00.000Z');
    expect(zurich.ms(2.5)).toBe(localMs('2026-10-25', 150, 'Europe/Zurich'));
    expect(new Date(zurich.ms(3)).toISOString()).toBe('2026-10-25T02:00:00.000Z');
    // Pacific/Auckland (UTC+13 -> UTC+12 at 2026-04-04T14:00Z): 02:00–02:59 occurs twice.
    const auckland = clockAt('Pacific/Auckland', Date.UTC(2026, 3, 5, 0));
    expect(auckland.date(0)).toBe('2026-04-05');
    expect(new Date(auckland.ms(2.5)).toISOString()).toBe('2026-04-04T13:30:00.000Z');
    expect(auckland.ms(2.5)).toBe(localMs('2026-04-05', 150, 'Pacific/Auckland'));
    expect(new Date(auckland.ms(3)).toISOString()).toBe('2026-04-04T15:00:00.000Z');
    // Australia/Lord_Howe (UTC+11 -> UTC+10:30 at 2026-04-04T15:00Z): 01:30–01:59 occurs twice.
    const lordHowe = clockAt('Australia/Lord_Howe', Date.UTC(2026, 3, 5, 0));
    expect(new Date(lordHowe.ms(1.75)).toISOString()).toBe('2026-04-04T14:45:00.000Z');
    expect(lordHowe.ms(1.75)).toBe(localMs('2026-04-05', 105, 'Australia/Lord_Howe'));
    // Europe/London (UTC+1 -> UTC+0 at 2026-10-25T01:00Z): 01:00–01:59 occurs twice.
    const london = clockAt('Europe/London', Date.UTC(2026, 9, 25, 10));
    expect(new Date(london.ms(1.5)).toISOString()).toBe('2026-10-25T00:30:00.000Z');
    expect(london.ms(1.5)).toBe(localMs('2026-10-25', 90, 'Europe/London'));
    // America/Denver (UTC-6 -> UTC-7 at 2026-11-01T08:00Z): 01:00–01:59 occurs twice.
    const denver = clockAt('America/Denver', Date.UTC(2026, 10, 1, 18));
    expect(new Date(denver.ms(1.5)).toISOString()).toBe('2026-11-01T07:30:00.000Z');
    expect(denver.ms(1.5)).toBe(localMs('2026-11-01', 90, 'America/Denver'));
  });
  it('handles spring-forward skipped hours in UTC+ and UTC- zones', () => {
    // Europe/Zurich (UTC+1 -> UTC+2 at 2026-03-29T01:00Z): 02:30 is skipped.
    const zurich = clockAt('Europe/Zurich', Date.UTC(2026, 2, 29, 10));
    expect(new Date(zurich.ms(2.5)).toISOString()).toBe('2026-03-29T00:30:00.000Z');
    expect(new Date(zurich.ms(3.5)).toISOString()).toBe('2026-03-29T01:30:00.000Z');
    // Pacific/Auckland (UTC+12 -> UTC+13 at 2026-09-26T14:00Z): 02:30 is skipped.
    const auckland = clockAt('Pacific/Auckland', Date.UTC(2026, 8, 27, 0));
    expect(new Date(auckland.ms(2.5)).toISOString()).toBe('2026-09-26T13:30:00.000Z');
    // America/Denver (UTC-7 -> UTC-6 at 2026-03-08T09:00Z): 02:30 is skipped.
    const denver = clockAt('America/Denver', Date.UTC(2026, 2, 8, 18));
    expect(new Date(denver.ms(2.5)).toISOString()).toBe('2026-03-08T08:30:00.000Z');
    // America/Santiago (UTC-4 -> UTC-3 at midnight 2026-09-06T04:00Z): stays on 2026-09-06.
    const santiago = clockAt('America/Santiago', Date.UTC(2026, 8, 6, 15));
    expect(new Date(santiago.ms(0.5)).toISOString()).toBe('2026-09-06T04:30:00.000Z');
  });
  it('knows the date on the other side of the world', () => {
    const auckland = clockAt('Pacific/Auckland', Date.UTC(2026, 7, 13, 14));
    expect(auckland.date(0)).toBe('2026-08-14');
    expect([auckland.day('2026-08-13'), auckland.day('2026-08-14'), auckland.day('2026-09-01')]).toEqual([-1, 0, 18]);
  });
});
it('has the same offsets as the clock of v1', () => {
  const zones = [
    'Europe/Vienna',
    'America/Denver',
    'Asia/Kolkata',
    'Asia/Kathmandu',
    'Australia/Lord_Howe',
    'Pacific/Auckland',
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
    for (let i = 0; i < 240; i++) {
      const now = start + i * 37.1 * 3_600_000;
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
it('has names for days', () => {
  expect(dayName('2026-08-13')).toEqual({ short: 'Thu', long: 'Thursday', number: 13, isWeekend: false });
  expect(['2026-08-14', '2026-08-15', '2026-08-16'].map(date => dayName(date).isWeekend)).toEqual([false, true, true]);
});
