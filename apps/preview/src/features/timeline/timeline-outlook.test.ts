import { expect, it } from 'vitest';
import { getProduct } from '@av/contracts/models';
import { linkDay, localDayGroups } from './day-scale';
import { outlookChips } from './timeline-outlook';

/** `model`'s frames for a Wednesday 9 Dec 2026 `cycle`Z run. */
const frames = (model: string, cycle: string) => getProduct(model)!.frameHours.map(hour => ({ id: String(hour), validTime: new Date(Date.parse(`2026-12-09T${cycle}:00:00Z`) + hour * 3_600_000).toISOString() }));

// The day after the last one whose map holds a frame at or after 16:00. Review-2 rows: ICON-EU Zurich 12Z (Saturday 10
// and 13), ICON (NZ) Auckland 00Z (10, 13), RRFS New York 06Z (09-13) and Los Angeles 06Z (09, 10) and every 00Z run
// link Saturday. HRDPS (48 h) links Friday, a GFS map day.
it.each([
  ['icon-eu', 'Europe/Zurich', '00', '2026-12-12'], ['icon-eu', 'Europe/Zurich', '06', '2026-12-12'],
  ['icon-eu', 'Europe/Zurich', '12', '2026-12-12'], ['icon-eu', 'Europe/Zurich', '18', '2026-12-13'],
  ['icon', 'Pacific/Auckland', '00', '2026-12-12'], ['icon', 'Pacific/Auckland', '12', '2026-12-13'],
  ['rrfs', 'America/Denver', '00', '2026-12-12'], ['rrfs', 'America/Denver', '06', '2026-12-12'],
  ['rrfs', 'America/Denver', '12', '2026-12-13'], ['rrfs', 'America/Denver', '18', '2026-12-13'],
  ['rrfs', 'America/New_York', '00', '2026-12-12'], ['rrfs', 'America/New_York', '06', '2026-12-12'],
  ['rrfs', 'America/New_York', '12', '2026-12-13'], ['rrfs', 'America/New_York', '18', '2026-12-13'],
  ['rrfs', 'America/Los_Angeles', '06', '2026-12-12'],
  ['hrdps', 'America/Toronto', '00', '2026-12-11']
])('links %s in %s from a Wednesday %sZ run to %s', (model, timeZone, cycle, day) => {
  expect(linkDay(frames(model, cycle), timeZone)).toBe(day);
});

it('has no link without a covered afternoon', () => {
  expect(linkDay([], 'UTC')).toBeNull();
  expect(linkDay([{ id: 'a', validTime: '2026-12-09T15:00:00Z' }], 'UTC')).toBeNull();
  expect(linkDay([{ id: 'a', validTime: '2026-12-09T16:00:00Z' }], 'UTC')).toBe('2026-12-10');
});

it('keeps the outlook days when the map goes on past its hourly map, and lets them move the map (#1546)', () => {
  const all = frames('gfs', '12'), zone = 'Europe/Zurich';
  const chips = (mapped: number) => outlookChips(localDayGroups(all.slice(0, mapped), zone), all.slice(0, mapped), all.slice(mapped), zone, null, 72);
  const outlook = (list: ReturnType<typeof chips>) => list.filter(chip => chip.outlook).map(chip => chip.day);
  const before = chips(72), after = chips(103);
  expect(outlook(before).length).toBeGreaterThan(2);
  expect(outlook(after)).toEqual(outlook(before));
  // On the map, an outlook day keeps its map frames as `indices`; `tail` holds only what is past the map.
  const onMap = after.filter(chip => chip.outlook && chip.indices.length);
  expect(onMap.length).toBeGreaterThan(2);
  expect(onMap.every(chip => chip.tail.every(frame => all.findIndex(item => item.id === frame.id) >= 103))).toBe(true);
});
