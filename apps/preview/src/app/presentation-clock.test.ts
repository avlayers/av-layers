import { afterEach, expect, it, vi } from 'vitest';
import type { PinnedBuild } from '@av/client';
import { LAG_MS, PresentationClock, type ShownHour } from './presentation-clock';

afterEach(() => { vi.useRealTimers(); });

function fixture(fieldLeads: boolean) {
  const build = {} as PinnedBuild, hour = (frame: string): ShownHour => ({ build, frame });
  const state = { selected: hour('f0') as ShownHour | null, fieldLeads, ready: new Set(['f0']) };
  const shown: string[] = [], sky: string[] = [];
  const clock = new PresentationClock({ selected: () => state.selected, fieldLeads: () => state.fieldLeads }, [
    { ready: at => state.ready.has(at.frame), show: at => shown.push(at.frame) },
    { ready: () => true, show: at => sky.push(at.frame) }
  ]);
  return { clock, state, shown, sky, hour };
}

it('follows the Field while it is shown: every layer shows the hour it reveals, ready or not', () => {
  const f = fixture(true);
  expect(f.clock.displayed).toBeNull();
  f.clock.sync();
  expect(f.shown).toEqual([]);
  f.clock.revealing(f.hour('f1'));
  expect(f.clock.displayed).toEqual(f.hour('f1'));
  expect([f.shown, f.sky]).toEqual([['f1'], ['f1']]);
  f.clock.fieldShown(null);
  expect(f.clock.displayed).toBeNull();
});

it('follows the selection while the Field is hidden; a layer not ready keeps its hour for LAG_MS', () => {
  vi.useFakeTimers();
  const f = fixture(false);
  f.clock.revealing(f.hour('f9'));
  expect(f.shown).toEqual([]);
  f.clock.sync();
  expect([f.shown, f.sky]).toEqual([['f0'], ['f0']]);
  f.state.selected = f.hour('f1');
  f.clock.sync();
  expect([f.shown, f.sky]).toEqual([['f0'], ['f0', 'f1']]);
  // A newer late hour keeps the first deadline, so a scrub never holds an old picture past LAG_MS.
  vi.advanceTimersByTime(LAG_MS - 1);
  f.state.selected = f.hour('f2');
  f.clock.sync();
  expect(f.shown).toEqual(['f0']);
  vi.advanceTimersByTime(1);
  expect(f.shown).toEqual(['f0', 'f2']);
  // A ready hour shows at once and drops the wait.
  f.state.selected = f.hour('f3');
  f.clock.sync();
  f.state.ready.add('f4'); f.state.selected = f.hour('f4');
  f.clock.sync();
  vi.advanceTimersByTime(LAG_MS);
  expect(f.shown).toEqual(['f0', 'f2', 'f4']);
  // Shown again, the Field leads with whatever it still draws, until it reveals the selected hour,
  // whether it says what it draws before or after the clock learns it leads.
  f.clock.fieldShown(null);
  f.state.fieldLeads = true;
  f.clock.sync();
  expect(f.shown).toHaveLength(3);
  f.clock.fieldShown(f.hour('f1'));
  expect(f.shown.at(-1)).toBe('f1');
  expect(f.clock.displayed).toEqual(f.hour('f1'));
  f.clock.sync();
  expect(f.shown).toHaveLength(4);
  f.clock.cancel();
});
