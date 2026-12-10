import { expect, it, vi } from 'vitest';
import { createFrameWindow } from './timeline-frame-window';

const frames = ['2026-03-13T09:00:00Z', '2026-03-13T18:00:00Z', '2026-03-15T09:00:00Z'].map((validTime, index) => ({ id: `f${index}`, validTime }));

it('groups local days with gap days and keeps each frame instant', () => {
  const win = createFrameWindow({});
  win.setFrames(frames);
  expect(win.syncDays()).toBe(true);
  expect(win.syncDays()).toBe(false);
  expect(win.days.map(group => [group.day, group.indices])).toEqual([['2026-03-13', [0, 1]], ['2026-03-14', []], ['2026-03-15', [2]]]);
  win.selectedIndex = 1;
  expect(win.selectedMinute()).toBe(18 * 60);
  expect(win.framesMs).toEqual(frames.map(frame => Date.parse(frame.validTime)));
});

it('matches frames by id and valid time, and bumps the revision on replace', () => {
  const win = createFrameWindow({});
  expect(win.off()).toBe(true);
  win.setFrames(frames);
  expect(win.revision).toBe(1);
  expect(win.sameFrames(frames.map(frame => ({ ...frame })))).toBe(true);
  expect(win.sameFrames([...frames.slice(0, 2), { id: 'f2', validTime: '2026-03-15T12:00:00Z' }])).toBe(false);
  expect(win.off()).toBe(false);
  win.disabled = true;
  expect(win.off()).toBe(true);
});

it('ignores repeat offsets and centres that round to the same 0.01 degree', () => {
  const win = createFrameWindow({ latitude: 47.001, longitude: 8.002 });
  expect(win.centerKey()).toBe('47.00|8.00');
  expect(win.setCenter(47.004, 8.001)).toBe(false);
  expect(win.setCenter(91, 8)).toBe(false);
  expect(win.setCenter(47.02, 8)).toBe(true);
  expect(win.setTimeZone('UTC')).toBe(false);
  expect(win.setTimeZone('Etc/GMT-1')).toBe(true);
  expect(createFrameWindow({}).centerKey()).toBe('|');
  expect(createFrameWindow({}).dayLight('2026-03-13')).toBeNull();
});

it('gives sunrise and sunset as instants, and none for a polar day', () => {
  const win = createFrameWindow({ latitude: 0, longitude: 0, timeZone: 'UTC' });
  const light = win.dayLight('2026-03-20')!;
  expect(light.sunrise).toBeGreaterThan(Date.parse('2026-03-20T05:30:00Z'));
  expect(light.sunset).toBeLessThan(Date.parse('2026-03-20T18:30:00Z'));
  expect(createFrameWindow({ latitude: 78, longitude: 15, timeZone: 'UTC' }).dayLight('2025-12-21')).toBeNull();
});

it('adds outlook chips past the map, flags a stub, and gives a part-day map chip its tail frames', async () => {
  const hours = [...Array.from({ length: 24 }, (_, i) => i + 1), ...Array.from({ length: 48 }, (_, i) => 27 + i * 3)];
  const at = (cycle: string) => hours.map(hour => ({ id: `f${hour}`, validTime: new Date(Date.parse(`2026-12-09T${cycle}:00:00Z`) + hour * 3_600_000).toISOString() }));
  const chipsFor = async (cycle: string) => {
    const all = at(cycle), win = createFrameWindow({ timeZone: 'Europe/Zurich' });
    win.setFrames(all.slice(0, 40));
    const loaded = vi.fn();
    win.setOutlook(all.slice(40), loaded);
    await vi.dynamicImportSettled();
    win.syncDays();
    return win.chips.map(chip => [chip.day.slice(8), chip.indices.length, chip.outlook, chip.tail.map(frame => frame.id).join(',')]);
  };
  // 00Z: Saturday holds the 01:00 map frame (a stub) and its tail; the next Wednesday 01:00 gets no chip.
  expect(await chipsFor('00')).toEqual([['09', 22, false, ''], ['10', 9, false, ''], ['11', 8, false, ''], ['12', 1, true, 'f75,f78,f81,f84,f87,f90,f93'],
    ['13', 0, true, 'f96,f99,f102,f105,f108,f111,f114,f117'], ['14', 0, true, 'f120,f123,f126,f129,f132,f135,f138,f141'], ['15', 0, true, 'f144,f147,f150,f153,f156,f159,f162,f165']]);
  // 12Z: Saturday's map ends at 13:00; its 16:00, 19:00 and 22:00 tail frames stay on that map chip.
  expect((await chipsFor('12'))[3]).toEqual(['12', 5, false, 'f75,f78,f81']);
  expect((await chipsFor('12'))).toHaveLength(7);
  // No tail: the chips are the days.
  const win = createFrameWindow({ timeZone: 'Europe/Zurich' });
  win.setFrames(at('00').slice(0, 40));
  win.syncDays();
  expect(win.chips.map(chip => [chip.day, chip.indices, chip.outlook, chip.tail])).toEqual(win.days.map(day => [day.day, day.indices, false, []]));
});

it('keeps the map chips when the outlook code fails to load, and tries again with the next frames', async () => {
  vi.resetModules();
  vi.doMock('./timeline-outlook', () => { throw new Error('offline'); });
  const { createFrameWindow: fresh } = await import('./timeline-frame-window');
  const all = Array.from({ length: 60 }, (_, i) => ({ id: `f${i}`, validTime: new Date(Date.parse('2026-12-09T00:00:00Z') + i * 3 * 3_600_000).toISOString() }));
  const win = fresh({ timeZone: 'Europe/Zurich' }), loaded = vi.fn();
  win.setFrames(all.slice(0, 30));
  win.setOutlook(all.slice(30), loaded);
  await vi.dynamicImportSettled();
  win.syncDays();
  expect(loaded).not.toHaveBeenCalled();
  expect(win.chips.some(chip => chip.outlook)).toBe(false);
  vi.doUnmock('./timeline-outlook');
  win.setOutlook(all.slice(30), loaded);
  await vi.dynamicImportSettled();
  win.syncDays();
  expect(loaded).toHaveBeenCalledTimes(1);
  expect(win.chips.some(chip => chip.outlook)).toBe(true);
});
