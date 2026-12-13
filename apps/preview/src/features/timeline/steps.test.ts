import { expect, it } from 'vitest';
import { stepDayIndex, stepFrameIndex } from './steps';

const frames = ['2026-11-13T12:00:00Z', '2026-11-13T15:00:00Z', '2026-11-14T12:00:00Z', '2026-11-15T13:00:00Z'].map((validTime, i) => ({ id: `f${i}`, validTime }));
const hourly = (from: string, hours: number, every = 1) => Array.from({ length: hours / every }, (_, i) => ({ id: `h${i}`, validTime: new Date(Date.parse(from) + i * every * 3_600_000).toISOString() }));
const at = (list: readonly { validTime: string }[], iso: string) => list.findIndex(frame => Date.parse(frame.validTime) === Date.parse(iso));

it('steps a frame within the run', () => {
  expect([stepFrameIndex(frames, 1, 1), stepFrameIndex(frames, 3, 1), stepFrameIndex(frames, 0, -1), stepFrameIndex(frames, -1, 1), stepFrameIndex([], 0, 1)]).toEqual([2, 3, 0, 0, -1]);
});

it('steps to the nearest frame at the same local clock a day away, and stays at the run ends', () => {
  expect([stepDayIndex(frames, 0, 1, 'UTC'), stepDayIndex(frames, 1, 1, 'UTC'), stepDayIndex(frames, 2, 1, 'UTC'), stepDayIndex(frames, 3, 1, 'UTC'), stepDayIndex(frames, 3, -1, 'UTC'), stepDayIndex(frames, 0, -1, 'UTC'), stepDayIndex(frames, -1, 1, 'UTC')])
    .toEqual([2, 2, 3, 3, 2, 0, -1]);
});

it('keeps the local hour across DST changes, as the day chips do', () => {
  const ny = 'America/New_York', march = hourly('2026-03-07T05:00:00Z', 72), fall = hourly('2026-10-31T04:00:00Z', 72);
  // 7 Mar 13:00 EST → 8 Mar 13:00 EDT (23 elapsed hours).
  expect(stepDayIndex(march, at(march, '2026-03-07T18:00:00Z'), 1, ny)).toBe(at(march, '2026-03-08T17:00:00Z'));
  // 31 Oct 13:00 EDT → 1 Nov 13:00 EST (25 elapsed hours), and back.
  expect(stepDayIndex(fall, at(fall, '2026-10-31T17:00:00Z'), 1, ny)).toBe(at(fall, '2026-11-01T18:00:00Z'));
  expect(stepDayIndex(fall, at(fall, '2026-11-01T18:00:00Z'), -1, ny)).toBe(at(fall, '2026-10-31T17:00:00Z'));
  // 1 Nov 00:00 EDT → 2 Nov 00:00 EST: +24 h would land on 1 Nov 23:00.
  expect(stepDayIndex(fall, at(fall, '2026-11-01T04:00:00Z'), 1, ny)).toBe(at(fall, '2026-11-02T05:00:00Z'));
});

it('picks the nearest frame on a three-hourly day and skips a day without frames', () => {
  const sparse = [...hourly('2026-12-09T00:00:00Z', 24), ...hourly('2026-12-11T00:00:00Z', 24, 3)];
  expect(stepDayIndex(sparse, at(sparse, '2026-12-09T13:00:00Z'), 1, 'UTC')).toBe(at(sparse, '2026-12-11T12:00:00Z'));
  expect(stepDayIndex(sparse, at(sparse, '2026-12-11T12:00:00Z'), -1, 'UTC')).toBe(at(sparse, '2026-12-09T12:00:00Z'));
});
