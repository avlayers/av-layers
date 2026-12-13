import { expect, it } from 'vitest';
import type { PinnedBuild } from '@av/client';
import { dayStrip, mapHours } from './day-strip';

// Zurich in summer is UTC+2: 04:00Z is 06:00 local, the strip's first cell.
const at = (iso: string) => Date.parse(iso);
const hour = (iso: string, stars: number | 'hazard' | null) => ({ id: iso, validMs: at(iso), stars });

it('lays the selected local day out from 06 to 21, brackets runs of 3★ or more, and marks the selected hour', () => {
  const hours = [
    hour('2026-07-11T13:00:00Z', 5), // the day before
    hour('2026-07-12T03:00:00Z', 0), // 05:00 local, before the strip
    hour('2026-07-12T04:00:00Z', 0), hour('2026-07-12T09:00:00Z', 3), hour('2026-07-12T10:00:00Z', 4.5),
    hour('2026-07-12T11:00:00Z', 'hazard'), hour('2026-07-12T12:00:00Z', 3.5), hour('2026-07-12T19:00:00Z', null)
  ];
  const strip = dayStrip(hours, at('2026-07-12T10:00:00Z'), 'Europe/Zurich');
  expect(strip.cells).toHaveLength(16);
  expect(strip.cells[0]).toEqual({ id: '2026-07-12T04:00:00Z', stars: 0 });
  expect(strip.cells.map(cell => cell.stars).slice(5, 9)).toEqual([3, 4.5, 'hazard', 3.5]);
  expect(strip.cells[15]).toEqual({ id: '2026-07-12T19:00:00Z', stars: null });
  expect(strip.cells.filter(cell => cell.id !== null)).toHaveLength(6);
  expect(strip.selected).toBe(6);
  // A hazard hour breaks the window.
  expect(strip.windows).toEqual([[5, 6], [8, 8]]);
});

it('marks no cell for an hour off the strip, and leaves hours without a frame empty', () => {
  const strip = dayStrip([hour('2026-07-12T21:00:00Z', null)], at('2026-07-12T21:00:00Z'), 'Europe/Zurich');
  expect(strip.selected).toBe(-1);
  // 23:00: a key step starts past the last cell, so Left lands on 21.
  expect(strip.from).toBe(16);
  expect(dayStrip([], at('2026-07-12T02:00:00Z'), 'Europe/Zurich').from).toBe(-1);
  expect(strip.cells.every(cell => cell.id === null)).toBe(true);
  expect(strip.windows).toEqual([]);
});

it('keeps only the hours the map can select', () => {
  const hours = [hour('2026-07-12T10:00:00Z', 3), hour('2026-07-12T13:00:00Z', 4)];
  const build = { manifest: { frames: [{ id: '2026-07-12T10:00:00Z' }, { id: '2026-07-12T13:00:00Z' }], mapFrameCount: 1 } } as unknown as PinnedBuild;
  expect(mapHours(hours, build).map(item => item.id)).toEqual(['2026-07-12T10:00:00Z']);
  expect(mapHours(hours, null)).toBe(hours);
});
