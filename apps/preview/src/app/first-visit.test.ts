import { describe, expect, it } from 'vitest';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { mapClockTimeZone } from '@av/client/timezone';
import { firstVisitArea } from './first-visit';
import { firstVisitTime } from '../features/timeline/arrival-hour';

const at = (iso: string) => Date.parse(iso);
const area = (zone: string) => firstVisitArea(zone)!;
const inside = (model: string, lat: number, lon: number) => {
  const [west, south, east, north] = MODEL_OPTIONS.find(option => option.modelId === model)!.bounds;
  return lon >= west && lon <= east && lat >= south && lat <= north;
};

describe('firstVisitArea', () => {
  it('opens a zone on its own row or its alias\'s, else nowhere', () => {
    expect(area('Europe/London').lat).toBe(53.35);
    expect(area('America/Toronto')).toMatchObject({ zone: 'America/New_York', name: 'New York' });
    expect(area('Pacific/Auckland').name).toBe('Wānaka');
    expect(area('Europe/Amsterdam').zone).toBe('Europe/Paris');
    expect(area('America/Buenos_Aires').zone).toBe('America/Argentina/Buenos_Aires');
    expect(area('Asia/Calcutta').zone).toBe('Asia/Kolkata');
    for (const zone of ['Africa/Lagos', 'Europe/Moscow', 'America/Caracas', 'UTC', 'Not/AZone']) expect(firstVisitArea(zone), zone).toBeNull();
  });

  it('places every area inside its own zone, so the clock reads the visitor\'s', () => {
    const rows = ['Europe/Zurich', 'Europe/Paris', 'Europe/Berlin', 'Europe/Vienna', 'Europe/Rome', 'Europe/Ljubljana', 'Europe/Madrid', 'Europe/London',
      'Europe/Dublin', 'Europe/Lisbon', 'Europe/Bucharest', 'Europe/Sofia', 'Europe/Athens', 'Europe/Istanbul', 'Asia/Yerevan', 'Asia/Tbilisi', 'Asia/Kolkata',
      'Asia/Kathmandu', 'Asia/Almaty', 'Asia/Tokyo', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles',
      'America/Vancouver', 'America/Edmonton', 'America/Mexico_City', 'America/Bogota', 'America/Lima', 'America/Sao_Paulo', 'America/Argentina/Buenos_Aires',
      'America/Santiago', 'Africa/Johannesburg', 'Australia/Sydney', 'Australia/Melbourne', 'Australia/Brisbane', 'Australia/Adelaide', 'Australia/Perth',
      'Australia/Hobart', 'Pacific/Auckland', 'Pacific/Honolulu'];
    const offset = (zone: string) => new Date(at('2026-12-13T09:00:00Z')).toLocaleString('en-GB', { timeZone: zone });
    for (const zone of rows) {
      const { lat, lon, name } = area(zone);
      expect(name, zone).toBeTruthy();
      expect(offset(mapClockTimeZone(lat, lon)), zone).toBe(offset(zone));
    }
  });

  it('lands each region in its regional model', () => {
    for (const zone of ['Europe/Zurich', 'Europe/Paris', 'Europe/Berlin', 'Europe/Vienna', 'Europe/Rome', 'Europe/Madrid', 'Europe/London', 'Europe/Lisbon', 'Europe/Athens']) {
      const { lat, lon } = area(zone);
      expect(inside('icon-eu', lat, lon), zone).toBe(true);
    }
    for (const zone of ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Vancouver']) {
      const { lat, lon } = area(zone);
      expect(inside('rrfs', lat, lon), zone).toBe(true);
    }
    expect(inside('icon', area('Pacific/Auckland').lat, area('Pacific/Auckland').lon)).toBe(true);
    expect(inside('av-wrf', area('Asia/Yerevan').lat, area('Asia/Yerevan').lon)).toBe(true);
  });
});

describe('firstVisitTime', () => {
  const time = (zone: string, now: number) => { const { lat, lon } = area(zone); return firstVisitTime(lat, lon, zone, now); };
  it('opens on 13:00 today in the morning', () => {
    expect(time('Europe/Zurich', at('2026-12-13T09:00:00Z'))).toBe('2026-12-13T12:00:00Z');
  });
  it('keeps now while daylight is left', () => {
    expect(time('Europe/Zurich', at('2026-12-13T12:30:00Z'))).toBeNull();
  });
  it('opens on 13:00 tomorrow once under 2.5 h of daylight is left', () => {
    // Interlaken sets near 16:40 CET in December.
    expect(time('Europe/Zurich', at('2026-12-13T13:30:00Z'))).toBe('2026-12-14T12:00:00Z');
    expect(time('Europe/Zurich', at('2026-12-13T22:30:00Z'))).toBe('2026-12-14T12:00:00Z');
  });
  it('keeps a summer afternoon in the southern hemisphere', () => {
    // 16:00 NZDT at Wanaka, sunset near 21:40.
    expect(time('Pacific/Auckland', at('2026-12-13T03:00:00Z'))).toBeNull();
  });
  it('opens on 13:00 local across a DST change', () => {
    // 29 Mar 2026, 08:00 CEST: clocks went forward at 02:00, so 13:00 CEST is 11:00Z.
    expect(time('Europe/Zurich', at('2026-03-29T06:00:00Z'))).toBe('2026-03-29T11:00:00Z');
  });
  it('meets an hourly frame in a half-hour zone', () => {
    // 10:00 IST; 13:00 IST is 07:30Z.
    expect(time('Asia/Kolkata', at('2026-12-13T04:30:00Z'))).toBe('2026-12-13T08:00:00Z');
  });
});
