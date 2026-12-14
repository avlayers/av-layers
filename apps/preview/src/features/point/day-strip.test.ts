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

it('bridges scheduled 3-hourly 3★+ runs into one window, makes intermediate cells pickable, and breaks on genuine gaps', () => {
  const STEP_3H = 3 * 3_600_000;
  const atHour = (h: number, stars: number | 'hazard' | null, stepMs = STEP_3H) => {
    const iso = `2026-07-12T${String(h).padStart(2, '0')}:00:00Z`;
    return { id: iso, validMs: at(iso), stars, stepMs };
  };
  // Full 3-hourly 4★ day in UTC (06, 09, 12, 15, 18, 21) -> 1 unified window [0, 15].
  const fullDay = [6, 9, 12, 15, 18, 21].map(h => atHour(h, 4));
  const strip = dayStrip(fullDay, at('2026-07-12T12:00:00Z'), 'UTC');
  expect(strip.windows).toEqual([[0, 15]]);
  // Intermediate cells stay uncolored/empty (not mislabeled as hourly) while picks resolve within ±1h.
  expect(strip.cells[1]).toEqual({ id: null, stars: null });
  expect(strip.cells[2]).toEqual({ id: null, stars: null });
  expect(strip.picks[1]).toBe('2026-07-12T06:00:00Z');
  expect(strip.picks[2]).toBe('2026-07-12T09:00:00Z');
  expect(strip.picks[4]).toBe('2026-07-12T09:00:00Z');
  expect(strip.picks[5]).toBe('2026-07-12T12:00:00Z');

  // Genuine missing-frame gap in a 3-hourly day (12:00 dropped) breaks into two windows and leaves the gap unpickable.
  const gapped = [6, 9, 15, 18].map(h => atHour(h, 4));
  const gapStrip = dayStrip(gapped, at('2026-07-12T09:00:00Z'), 'UTC');
  expect(gapStrip.windows).toEqual([[0, 3], [9, 12]]);
  expect(gapStrip.picks[6]).toBeNull();

  // Hazard in a 3-hourly day also breaks the window.
  const hazardDay = [atHour(6, 4), atHour(9, 4), atHour(12, 'hazard'), atHour(15, 4), atHour(18, 4)];
  expect(dayStrip(hazardDay, at('2026-07-12T09:00:00Z'), 'UTC').windows).toEqual([[0, 3], [9, 12]]);

  // Missing hour on an hourly day (default 1h step) still breaks the window and stays unpickable.
  const hourlyGap = [atHour(9, 4, 3_600_000), atHour(12, 4, 3_600_000)];
  const hourlyStrip = dayStrip(hourlyGap, at('2026-07-12T09:00:00Z'), 'UTC');
  expect(hourlyStrip.windows).toEqual([[3, 3], [6, 6]]);
  expect(hourlyStrip.picks[4]).toBeNull();

  // Hourly -> 3-hourly transition (12:00 step=1 -> 15:00 step=3): intermediate cells map to 12:00 / 15:00 inside one window,
  // while a missing hourly frame before the transition (10:00 -> 12:00, missing 11:00) still leaves null.
  const transition = [atHour(10, 4, 3_600_000), atHour(12, 4, 3_600_000), atHour(15, 4, STEP_3H)];
  const transitionStrip = dayStrip(transition, at('2026-07-12T12:00:00Z'), 'UTC');
  expect(transitionStrip.windows).toEqual([[4, 4], [6, 9]]);
  expect(transitionStrip.picks[5]).toBeNull();
  expect(transitionStrip.picks[7]).toBe('2026-07-12T12:00:00Z');
  expect(transitionStrip.picks[8]).toBe('2026-07-12T15:00:00Z');
});
