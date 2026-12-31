import { describe, expect, it } from 'vitest';
import { solarDayIndex, solarDayWindow, xcDayIndex } from './xc-day.ts';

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

const DATE = { july: '2026-07-16', january: '2027-01-14' };
const LA = -8, NEW_YORK = -5, QUEENSTOWN = 11;
/** The clock place's zone, and noon there in UTC hours after 00:00 UTC of the date. */
const CLOCKS = [
  ['Annecy', 0, { july: 10, january: 11 }],
  ['Los Angeles', LA, { july: 19, january: 20 }],
  ['Tokyo', 9, { july: 3, january: 3 }],
  ['Queenstown', QUEENSTOWN, { july: 0, january: -1 }],
  ['Chatham', -12, { july: -0.75, january: -1.75 }],
  ['Apia', -11, { july: -1, january: -1 }],
  ['Kiritimati', -10, { july: -2, january: -2 }],
  ['Adak', -12, { july: 21, january: 22 }]
] as const;
const dayAt = (season: keyof typeof DATE, noon: number) => {
  const midnight = Date.parse(DATE[season]);
  return { date: midnight / 86_400_000, noonMs: midnight + noon * 3_600_000 };
};

describe.each(['july', 'january'] as const)('one chosen date in %s', season => {
  it.each(CLOCKS)('keeps the day of the clock place: %s', (_, zone, noon) => {
    const day = dayAt(season, noon[season]);
    expect(xcDayIndex(zone, day)).toBe(solarDayIndex(zone * 15, day.noonMs));
  });

  it.each(CLOCKS.slice(0, 3))('shows the chosen date far from %s', (_, _zone, noon) => {
    const day = dayAt(season, noon[season]);
    for (const zone of [LA, NEW_YORK, 0, 9, QUEENSTOWN]) expect(xcDayIndex(zone, day)).toBe(day.date);
  });

  it.each(CLOCKS)('gives both sides of ±180° one window: %s', (_, _zone, noon) => {
    const day = dayAt(season, noon[season]);
    expect(xcDayIndex(-12, day)).toBe(xcDayIndex(12, day) - 1);
  });
});
