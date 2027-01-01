import { describe, expect, it } from 'vitest';
import { clockAt } from './clock.ts';
import { LOADING } from './reading.ts';
import { zoneNameBeside } from './zone-name.ts';

describe('the zone name beside another clock', () => {
  const now = Date.UTC(2026, 7, 13, 8);
  const at = (zone: string) => clockAt(zone, now);
  it.each([
    ['Europe/London', 'Atlantic/Reykjavik', Date.UTC(2026, 7, 13, 12), 'GMT+1'],
    ['Europe/London', 'Atlantic/Reykjavik', Date.UTC(2026, 11, 13, 12), ''],
    ['Europe/London', 'Europe/Lisbon', Date.UTC(2026, 7, 13, 12), ''],
    ['America/New_York', 'America/Chicago', Date.UTC(2026, 7, 13, 18), 'EDT'],
    ['Pacific/Apia', 'Pacific/Pago_Pago', Date.UTC(2026, 7, 13, 0), 'GMT+13'],
    ['Nowhere/Unknown', 'Europe/Vienna', Date.UTC(2026, 7, 13, 12), ''],
    ['Europe/Vienna', 'Nowhere/Unknown', Date.UTC(2026, 7, 13, 12), '']
  ])('%s beside %s at %d: "%s"', (zone, other, ms, name) => {
    expect(zoneNameBeside(at(zone), at(other), ms)).toBe(name);
  });
  it('has none while either zone is unknown', () => {
    const ms = Date.UTC(2026, 7, 13, 12);
    const loading = { ...at('Europe/Vienna'), lack: LOADING };
    expect([
      zoneNameBeside(loading, at('Europe/London'), ms),
      zoneNameBeside(at('Europe/London'), loading, ms)
    ]).toEqual(['', '']);
  });
});
