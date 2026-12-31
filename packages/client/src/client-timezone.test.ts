import { describe, expect, it } from 'vitest';
import { mapClockTimeZone, resolveSiteTimeZone } from './client-timezone.ts';

const BORDER_LAUNCHES: readonly (readonly [name: string, lat: number, lon: number, zone: string])[] = [
  ['Llogara Antenna', 40.1988, 19.5727, 'Europe/Tirane'],
  ['Tarnica', 49.0750, 22.7266, 'Europe/Warsaw'],
  ['Larouco Sul', 41.8798, -7.7210, 'Europe/Lisbon'],
  ['Kazbegi', 42.6645, 44.6193, 'Asia/Tbilisi'],
  ['Merriam Crater', 35.3388, -111.2860, 'America/Phoenix']
];

describe('client-timezone', () => {
  it('resolves border launches to their exact civil time zone', () => {
    for (const [name, lat, lon, expected] of BORDER_LAUNCHES) {
      expect(resolveSiteTimeZone(lat, lon), name).toEqual({ timeZone: expected, isUtcFallback: false });
      expect(mapClockTimeZone(lat, lon), name).toBe(expected);
    }
  });

  it('applies border-launch overrides within 1 km and handles unwrapped longitudes', () => {
    // ~500 m north of Larouco Sul
    expect(resolveSiteTimeZone(41.8843, -7.7210).timeZone).toBe('Europe/Lisbon');
    // Unwrapped longitude for Larouco Sul
    expect(resolveSiteTimeZone(41.8798, -7.7210 + 360).timeZone).toBe('Europe/Lisbon');
  });

  it('keeps the base lookup away from listed border launches and over water', () => {
    // Far from any override: Zurich
    expect(resolveSiteTimeZone(47.3769, 8.5417)).toEqual({ timeZone: 'Europe/Zurich', isUtcFallback: false });
    // Mid-Atlantic offshore
    expect(resolveSiteTimeZone(30, -40)).toEqual({ timeZone: 'UTC', isUtcFallback: true });
    expect(mapClockTimeZone(30, -40)).toBe('Etc/GMT+3');
    // Invalid coordinates
    expect(resolveSiteTimeZone(Number.NaN, 0)).toEqual({ timeZone: 'UTC', isUtcFallback: true });
    expect(resolveSiteTimeZone(91, 0)).toEqual({ timeZone: 'UTC', isUtcFallback: true });
  });
});
