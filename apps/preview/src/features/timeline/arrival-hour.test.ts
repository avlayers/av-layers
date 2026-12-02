import { expect, it } from 'vitest';
import { arrivalFrameIndex, localMinuteOfDay } from './arrival-hour';

/** Hourly frames from `start` (UTC) for `hours`. */
const hourly = (start: string, hours: number) => Array.from({ length: hours }, (_, i) => ({ id: `f${i}`, validTime: new Date(Date.parse(start) + i * 3_600_000).toISOString() }));

it('moves to 13:00 on the selected day in the timeline zone, across the date line', () => {
  const frames = hourly('2026-12-01T12:00:00Z', 60);
  // Queenstown (UTC+13 in December): frame 6 is 07:00 local on 2 Dec; 13:00 local is 00:00 UTC, frame 12.
  expect(arrivalFrameIndex(frames, 6, 'Pacific/Auckland', Date.parse('2026-11-30T00:00:00Z'))).toBe(12);
  expect(frames[12]!.validTime).toBe('2026-12-02T00:00:00.000Z');
  // The same instants read in UTC: 13:00 on 1 Dec is frame 1.
  expect(arrivalFrameIndex(frames, 6, 'UTC', Date.parse('2026-11-30T00:00:00Z'))).toBe(1);
});

it('goes to the current hour when the selected day is today and 13:00 has passed, and keeps the hour without frames that day', () => {
  const frames = hourly('2026-12-01T00:00:00Z', 30);
  expect(arrivalFrameIndex(frames, 8, 'UTC', Date.parse('2026-12-01T15:30:00Z'))).toBe(16);
  expect(arrivalFrameIndex(frames, 8, 'UTC', Date.parse('2026-12-01T09:00:00Z'))).toBe(13);
  expect(arrivalFrameIndex(frames, 99, 'UTC', 0)).toBe(-1);
});

it('lands on the nearest frame at the end of the horizon and on a DST day', () => {
  // The run ends at 11:00 UTC on 3 Dec: 13:00 is not there, so the last frame of the day.
  expect(arrivalFrameIndex(hourly('2026-12-03T06:00:00Z', 6), 0, 'UTC', 0)).toBe(5);
  // 29 Mar 2026 in Europe/Berlin changes to UTC+2 at 01:00 UTC; 13:00 local is 11:00 UTC.
  const dst = hourly('2026-03-29T00:00:00Z', 20);
  expect(dst[arrivalFrameIndex(dst, 2, 'Europe/Berlin', 0)]!.validTime).toBe('2026-03-29T11:00:00.000Z');
  expect(localMinuteOfDay('2026-03-29T11:00:00Z', 'Europe/Berlin')).toBe(13 * 60);
});
