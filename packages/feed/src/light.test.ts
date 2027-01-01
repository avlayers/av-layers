import { expect, it, vi } from 'vitest';
import { clockAt } from './clock.ts';
import { lightHours } from './light.ts';

const at = (zone: string, lat: number, lon: number, month: number) =>
  lightHours({ lat, lon }, clockAt(zone, Date.UTC(2026, month - 1, 21, 10)));
it.each([
  { place: 'Innsbruck in June', hours: at('Europe/Vienna', 47.1, 11.3, 6), expected: [5, 22] },
  { place: 'Innsbruck in December', hours: at('Europe/Vienna', 47.1, 11.3, 12), expected: [7, 17] },
  { place: 'Utah in June', hours: at('America/Denver', 40.5, -111.9, 6), expected: [5, 21] },
  { place: 'New Zealand in June', hours: at('Pacific/Auckland', -44.9, 168.7, 6), expected: [8, 18] },
  { place: 'Tromsø in June, when it stays light', hours: at('Europe/Oslo', 69.6, 19, 6), expected: [4, 22] },
  { place: 'the North Pole in December', hours: at('UTC', 90, 0, 12), expected: [9, 15] }
])('$place has the hours $expected', ({ hours, expected }) => {
  expect(hours).toEqual(expected);
});
it('has the same hours for places close together', () => {
  const clock = clockAt('Europe/Vienna', Date.UTC(2026, 7, 13, 10));
  const hours = [47, 47.2, 47.4, 48, 49].map(lat => lightHours({ lat, lon: 11 }, clock));
  expect(new Set(hours.map(String)).size).toBe(1);
});

it('reuses daylight calculations while a moving wing stays in its cell and clock', () => {
  const clock = clockAt('Europe/Vienna', Date.UTC(2026, 5, 21, 10));
  const ms = vi.spyOn(clock, 'ms');
  const same = lightHours({ lat: 47.1, lon: 11.1 }, clock);
  ms.mockClear();
  expect(lightHours({ lat: 47.2, lon: 11.2 }, clock)).toEqual(same);
  expect(ms).not.toHaveBeenCalled();
  lightHours({ lat: 48, lon: 11.2 }, clock);
  expect(ms).toHaveBeenCalled();
});
