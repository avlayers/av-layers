import { expect, it } from 'vitest';
import { localDayGroups } from './day-scale';
import { buildHourScale, CAP_PX, hourAtWidth, hourFrame, localMs, msToX, type DayLight } from './hour-scale';

const hourly = (days: string[], timeZone = 'UTC') => days.flatMap(day => Array.from({ length: 24 }, (_, hour) => localMs(day, hour * 60, timeZone)));
const groupsOf = (ms: number[], timeZone = 'UTC') => localDayGroups(ms.map((at, i) => ({ id: String(i), validTime: new Date(at).toISOString() })), timeZone);
/** 06:00 to 18:00 local daylight. */
const light = (timeZone = 'UTC') => (day: string): DayLight => ({ sunrise: localMs(day, 360, timeZone), sunset: localMs(day, 1080, timeZone) });

it('opens the whole day when no sunrise is known and maps noon to the middle', () => {
  const ms = hourly(['2026-06-01']), groups = groupsOf(ms);
  const scale = buildHourScale(240, groups, 'UTC', () => null, ms, ms[12]!);
  expect(scale.day).toBe(0);
  expect(scale.spans.map(span => [span.kind, span.folded, span.x0, span.x1])).toEqual([['day', false, 0, 240]]);
  expect(msToX(scale, ms[0]!)).toBe(0);
  expect(msToX(scale, ms[12]!)).toBeCloseTo(120, 6);
  expect(hourFrame(scale, ms, groups[0]!.indices, 180, false)).toBe(18);
});

it('folds each night of the selected day to a cap and lets a tap pick the hour nearest daylight', () => {
  const ms = hourly(['2026-06-01', '2026-06-02']), groups = groupsOf(ms);
  const day = buildHourScale(400, groups, 'UTC', light(), ms, ms[12]!);
  expect(day.day).toBe(0);
  expect(day.spans.map(span => [span.kind, span.folded])).toEqual([['night', true], ['day', false], ['night', true]]);
  expect(day.spans[0]!.x1 - day.spans[0]!.x0).toBe(CAP_PX);
  expect(day.spans.at(-1)!.x1).toBe(400);
  // 03:00 unfolds the morning and leaves the evening a cap.
  const early = buildHourScale(400, groups, 'UTC', light(), ms, ms[3]!);
  expect(early.day).toBe(0);
  expect(early.spans.map(span => [span.kind, span.folded])).toEqual([['night', false], ['day', false], ['night', true]]);
  const morning = day.spans[0]!, evening = day.spans[2]!;
  expect(hourFrame(day, ms, groups[0]!.indices, morning.x0 + 1, true)).toBe(5);
  expect(hourFrame(day, ms, groups[0]!.indices, evening.x0 + 1, true)).toBe(18);
  expect(hourFrame(day, ms, groups[0]!.indices, evening.x1 - 1, false)).toBe(23);
});

it('keeps a tap in daylight on a daylight frame when the nearest frame is after sunset', () => {
  const ms = [0, 3, 6, 9, 12, 15, 18, 21].map(hour => localMs('2026-06-01', hour * 60, 'UTC'));
  const groups = groupsOf(ms), lit = (): DayLight => ({ sunrise: localMs('2026-06-01', 360, 'UTC'), sunset: localMs('2026-06-01', 1050, 'UTC') });
  const scale = buildHourScale(400, groups, 'UTC', lit, ms, ms[4]!);
  const daylight = scale.spans.find(span => span.kind === 'day')!;
  const index = hourFrame(scale, ms, groups[0]!.indices, msToX(scale, localMs('2026-06-01', 1020, 'UTC')), true);
  expect(new Date(ms[index]!).toISOString()).toBe('2026-06-01T15:00:00.000Z');
  expect(ms[index]!).toBeLessThan(daylight.endMs);
});

it('drops an empty daylight span when every frame is at night', () => {
  const ms = [0, 1, 22, 23].map(hour => localMs('2026-06-01', hour * 60, 'UTC'));
  const groups = groupsOf(ms);
  const scale = buildHourScale(400, groups, 'UTC', light(), ms, ms[0]!);
  expect(scale.spans.map(span => [span.kind, span.folded])).toEqual([['night', false], ['night', true]]);
});

it('reaches both repeated hours of a fall-back night', () => {
  const zone = 'America/New_York', start = Date.parse('2026-11-01T04:00:00Z');
  const ms = Array.from({ length: 25 }, (_, hour) => start + hour * 3_600_000), groups = groupsOf(ms, zone);
  expect(groups.map(group => group.indices.length)).toEqual([25]);
  const scale = buildHourScale(500, groups, zone, () => null, ms, ms[1]!);
  expect(hourFrame(scale, ms, groups[0]!.indices, msToX(scale, ms[1]!), false)).toBe(1);
  expect(hourFrame(scale, ms, groups[0]!.indices, msToX(scale, ms[2]!), false)).toBe(2);
});

it('keeps a spring-forward day continuous', () => {
  const zone = 'America/New_York', start = localMs('2026-03-08', 0, zone);
  const ms = Array.from({ length: 23 }, (_, hour) => start + hour * 3_600_000), groups = groupsOf(ms, zone);
  const scale = buildHourScale(460, groups, zone, () => null, ms, ms[5]!);
  expect(scale.spans[0]!.endMs - scale.spans[0]!.startMs).toBe(23 * 3_600_000);
  expect(msToX(scale, ms[22]!)).toBeCloseTo(440, 6);
});

it('keeps a frozen scale at a new width', () => {
  const ms = hourly(['2026-06-01']), groups = groupsOf(ms);
  const scale = buildHourScale(400, groups, 'UTC', light(), ms, ms[12]!);
  const wider = hourAtWidth(scale, 800);
  expect(wider.spans.map(span => span.folded)).toEqual(scale.spans.map(span => span.folded));
  expect(wider.day).toBe(scale.day);
  expect(wider.spans.at(-1)!.x1).toBe(800);
  expect(hourAtWidth(scale, 400.2)).toBe(scale);
});

it('starts a day whose midnight is skipped by DST at its first instant', () => {
  // Santiago skips 00:00-01:00 on 2026-09-06: the day starts at 01:00 -03, not at 23:00 the evening before.
  expect(new Date(localMs('2026-09-06', 0, 'America/Santiago')).toISOString()).toBe('2026-09-06T04:00:00.000Z');
  expect(new Date(localMs('2026-09-06', 60, 'America/Santiago')).toISOString()).toBe('2026-09-06T04:00:00.000Z');
  expect(new Date(localMs('2026-09-06', 720, 'America/Santiago')).toISOString()).toBe('2026-09-06T15:00:00.000Z');
});
