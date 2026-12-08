import { expect, it } from 'vitest';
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
