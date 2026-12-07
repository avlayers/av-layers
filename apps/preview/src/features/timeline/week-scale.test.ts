import { expect, it } from 'vitest';
import { localDayGroups } from './day-scale';
import { buildWeekScale, localMs, MOON_PX, msToX, nearestFrame, tapFrame, weekAtWidth, xToMs, type DayLight } from './week-scale';

const hourly = (days: string[], timeZone = 'UTC') => days.flatMap(day => Array.from({ length: 24 }, (_, hour) => localMs(day, hour * 60, timeZone)));
const groupsOf = (ms: number[], timeZone = 'UTC') => localDayGroups(ms.map((at, i) => ({ id: String(i), validTime: new Date(at).toISOString() })), timeZone);
/** 06:00 to 18:00 local daylight. */
const light = (timeZone = 'UTC') => (day: string): DayLight => ({ sunrise: localMs(day, 360, timeZone), sunset: localMs(day, 1080, timeZone) });

it.each([[326, 5], [356, 5], [568, 4], [326, 1]])('widens the selected day by the rule on a %i px rail with %i days', (width, count) => {
  const days = ['2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04', '2026-06-05'].slice(0, count), ms = hourly(days), groups = groupsOf(ms);
  const scale = buildWeekScale(width, groups, 'UTC', light(), ms, ms[12]!);
  const moons = scale.segments.filter(segment => segment.folded).length, open = width - moons * MOON_PX;
  const selected = count > 1 ? Math.max(open / count, Math.min(Math.max(150, 0.45 * width), open - (count - 1) * 28)) : open;
  const span = (day: number) => scale.segments.filter(segment => segment.day === day && !segment.folded).reduce((sum, segment) => sum + segment.x1 - segment.x0, 0);
  expect(moons).toBe(count + 1);
  expect(span(0)).toBeCloseTo(selected, 6);
  for (let day = 1; day < count; day++) expect(span(day)).toBeGreaterThanOrEqual(28 - 1e-9);
  expect(scale.segments.at(-1)!.x1).toBe(width);
});

it('folds each night to one moon across midnight and opens the night part that holds the selection', () => {
  const ms = hourly(['2026-06-01', '2026-06-02']), groups = groupsOf(ms);
  const day = buildWeekScale(400, groups, 'UTC', light(), ms, ms[12]!);
  expect(day.segments.map(segment => [segment.kind, segment.day, segment.folded])).toEqual([
    ['night', 0, true], ['day', 0, false], ['night', 0, true], ['day', 1, false], ['night', 1, true]]);
  const night = day.segments[2]!;
  expect([night.startMs, night.endMs]).toEqual([localMs('2026-06-01', 1080, 'UTC'), localMs('2026-06-02', 360, 'UTC')]);
  // 03:00 on the second day: its morning opens, the evening before stays a moon.
  const early = buildWeekScale(400, groups, 'UTC', light(), ms, ms[27]!);
  expect(early.selected).toBe(1);
  expect(early.segments.map(segment => [segment.kind, segment.day, segment.folded])).toEqual([
    ['night', 0, true], ['day', 0, false], ['night', 0, true], ['night', 1, false], ['day', 1, false], ['night', 1, true]]);
  expect(nearestFrame(ms, xToMs(early, msToX(early, ms[27]!)))).toBe(27);
});

it('reaches both repeated hours of a fall-back night and maps x and time both ways', () => {
  const zone = 'America/New_York', start = Date.parse('2026-11-01T04:00:00Z');
  const ms = Array.from({ length: 25 }, (_, hour) => start + hour * 3_600_000), groups = groupsOf(ms, zone);
  expect(groups.map(group => group.indices.length)).toEqual([25]);
  const scale = buildWeekScale(500, groups, zone, () => null, ms, ms[1]!);
  // 01:00 EDT and 01:00 EST are frames 1 and 2.
  expect([nearestFrame(ms, xToMs(scale, msToX(scale, ms[1]!))), nearestFrame(ms, xToMs(scale, msToX(scale, ms[2]!)))]).toEqual([1, 2]);
  expect(msToX(scale, ms[0]!)).toBe(0);
  expect(scale.segments).toHaveLength(1);
});

it('keeps a spring-forward day continuous', () => {
  const zone = 'America/New_York', start = localMs('2026-03-08', 0, zone);
  const ms = Array.from({ length: 23 }, (_, hour) => start + hour * 3_600_000), groups = groupsOf(ms, zone);
  const scale = buildWeekScale(460, groups, zone, () => null, ms, ms[5]!);
  expect(scale.segments[0]!.endMs - scale.segments[0]!.startMs).toBe(23 * 3_600_000);
  expect(msToX(scale, ms[22]!)).toBeCloseTo(440, 6);
});

it('opens a polar day whole and keeps a frozen scale at a new width', () => {
  const ms = hourly(['2026-06-01', '2026-06-02']), groups = groupsOf(ms);
  const scale = buildWeekScale(400, groups, 'UTC', day => day === '2026-06-01' ? null : light()(day), ms, ms[12]!);
  expect(scale.segments[0]).toMatchObject({ kind: 'day', day: 0, startMs: ms[0] });
  const wider = weekAtWidth(scale, 800);
  expect(wider.segments.map(segment => segment.folded)).toEqual(scale.segments.map(segment => segment.folded));
  expect(wider.selected).toBe(scale.selected);
  expect(wider.segments.at(-1)!.x1).toBe(800);
  expect(weekAtWidth(scale, 400.2)).toBe(scale);
});

it('sends a tap on a moon or an empty day to daylight on that side', () => {
  const ms = [...hourly(['2026-06-01']), ...hourly(['2026-06-03'])], groups = groupsOf(ms);
  const scale = buildWeekScale(400, groups, 'UTC', light(), ms, ms[12]!);
  const empty = scale.segments.find(segment => segment.kind === 'day' && segment.day === 1)!;
  expect(new Date(ms[tapFrame(scale, groups, ms, empty.x0 + 1)]!).toISOString()).toBe('2026-06-01T17:00:00.000Z');
  expect(new Date(ms[tapFrame(scale, groups, ms, empty.x1 - 1)]!).toISOString()).toBe('2026-06-03T06:00:00.000Z');
  const moon = scale.segments.find(segment => segment.folded && segment.day === 0 && segment.startMs > ms[0]!)!;
  expect(new Date(ms[tapFrame(scale, groups, ms, moon.x0 + 1)]!).toISOString()).toBe('2026-06-01T17:00:00.000Z');
});

it('starts a day whose midnight is skipped by DST at its first instant', () => {
  // Santiago skips 00:00-01:00 on 2026-09-06: the day starts at 01:00 -03, not at 23:00 the evening before.
  expect(new Date(localMs('2026-09-06', 0, 'America/Santiago')).toISOString()).toBe('2026-09-06T04:00:00.000Z');
  expect(new Date(localMs('2026-09-06', 60, 'America/Santiago')).toISOString()).toBe('2026-09-06T04:00:00.000Z');
  expect(new Date(localMs('2026-09-06', 720, 'America/Santiago')).toISOString()).toBe('2026-09-06T15:00:00.000Z');
});

it('keeps a tap in daylight on a daylight frame when the nearest frame is after sunset', () => {
  // 3-hourly frames; daylight 06:00-17:30: a tap at 17:00 must not take the 18:00 frame in the folded night.
  const days = ['2026-06-01', '2026-06-02'], ms = days.flatMap(day => [0, 3, 6, 9, 12, 15, 18, 21].map(hour => localMs(day, hour * 60, 'UTC')));
  const groups = groupsOf(ms), lit = (day: string): DayLight => ({ sunrise: localMs(day, 360, 'UTC'), sunset: localMs(day, 1050, 'UTC') });
  const scale = buildWeekScale(400, groups, 'UTC', lit, ms, ms[4]!);
  const index = tapFrame(scale, groups, ms, msToX(scale, localMs('2026-06-01', 1020, 'UTC')));
  expect(new Date(ms[index]!).toISOString()).toBe('2026-06-01T15:00:00.000Z');
});

it('keeps a last day holding only night frames in its moon', () => {
  const ms = [...hourly(['2026-06-01']), localMs('2026-06-02', 0, 'UTC'), localMs('2026-06-02', 60, 'UTC')], groups = groupsOf(ms);
  const scale = buildWeekScale(400, groups, 'UTC', light(), ms, ms[12]!);
  expect(scale.segments.filter(segment => segment.day === 1 && !segment.folded)).toEqual([]);
  expect(scale.segments.filter(segment => !segment.folded).reduce((sum, segment) => sum + segment.x1 - segment.x0, 0)).toBeCloseTo(400 - MOON_PX * scale.segments.filter(segment => segment.folded).length, 6);
});
