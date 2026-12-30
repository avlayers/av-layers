import { expect, it } from 'vitest';
import { solarDayIndex, solarDayWindow } from './xc-day.ts';

it.each([
  [-180, '2027-01-01T15:00:00Z', '2027-01-02T00:00:00Z'],
  [-112.5, '2027-01-01T10:30:00Z', '2027-01-01T19:30:00Z'],
  [-72.75, '2027-01-01T07:51:00Z', '2027-01-01T16:51:00Z'],
  [-7.5, '2027-01-01T03:30:00Z', '2027-01-01T12:30:00Z'],
  [0, '2027-01-01T03:00:00Z', '2027-01-01T12:00:00Z'],
  [7.5, '2027-01-01T02:30:00Z', '2027-01-01T11:30:00Z'],
  [33.75, '2027-01-01T00:45:00Z', '2027-01-01T09:45:00Z'],
  [169.2, '2026-12-31T15:43:12Z', '2027-01-01T00:43:12Z'],
  [180, '2026-12-31T15:00:00Z', '2027-01-01T00:00:00Z']
] as const)('places 1 January 2027 and noon at longitude %s', (lon, start, noon) => {
  const startMs = Date.parse(start), noonMs = Date.parse(noon), endMs = startMs + 86_400_000;
  const day = { index: 20_819, startMs, noonMs, endMs };
  expect(solarDayIndex(lon, startMs - 1)).toBe(day.index - 1);
  for (const ms of [startMs, startMs + 1, noonMs - 1, noonMs, noonMs + 1, endMs - 1]) {
    expect(solarDayWindow(lon, ms)).toEqual(day);
  }
  expect(solarDayIndex(lon, endMs)).toBe(day.index + 1);
});

it('keeps map zones distinct from exact longitudes at the half-zone', () => {
  const ms = Date.parse('2027-01-01T02:10:00Z');
  expect(solarDayIndex(7.5, ms)).toBe(20_818);
  expect(solarDayIndex(15, ms)).toBe(20_819);
});
