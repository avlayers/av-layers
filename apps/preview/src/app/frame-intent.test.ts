import { expect, it } from 'vitest';
import { frameIntent } from './frame-intent';

const frames = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f9', 'f12'];

it('orders selected, scrub neighbours, day targets, then the rest outward in the scrub direction', () => {
  expect(frameIntent(frames, 'f4', 1, ['f12', 'f1'])).toEqual({ frames: ['f4', 'f5', 'f3', 'f6', 'f12', 'f1', 'f2', 'f9'], near: 6 });
  expect(frameIntent(frames, 'f4', -1, ['f12'])).toEqual({ frames: ['f4', 'f3', 'f5', 'f2', 'f12', 'f6', 'f1', 'f9'], near: 5 });
});

it('skips duplicates and unknown ids and stays within a sparse axis', () => {
  expect(frameIntent(frames, 'f12', 1, ['f12', 'f99', 'f9', 'f1'])).toEqual({ frames: ['f12', 'f9', 'f1', 'f6', 'f5', 'f4', 'f3', 'f2'], near: 3 });
  expect(frameIntent(frames, 'f1', -1, []).frames).toEqual(['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f9', 'f12']);
});

it('keeps only the selected frame and the next at full detail on a constrained network', () => {
  expect(frameIntent(frames, 'f4', 1, ['f12'], true)).toEqual({ frames: ['f4', 'f5', 'f3', 'f6', 'f12', 'f2', 'f9', 'f1'], near: 2 });
});

it('keeps the next day\'s target and six hours either side off Wi-Fi', () => {
  const hourly = Array.from({ length: 72 }, (_, i) => `f${i}`);
  const { frames: out, near } = frameIntent(hourly, 'f30', 1, ['f6', 'f54', 'f78'], false, true);
  expect(near).toBe(5);
  expect(out.slice(0, 5)).toEqual(['f30', 'f31', 'f29', 'f32', 'f54']);
  expect(new Set(out)).toEqual(new Set(['f54', ...hourly.slice(24, 37)]));
});

it('bounds Wi-Fi warming to ±12 hours plus all day targets, capped at 32 frames', () => {
  const hourly72 = Array.from({ length: 72 }, (_, i) => `f${i}`);
  const wifi72 = frameIntent(hourly72, 'f30', 1, ['f6', 'f54', 'f66'], false, false);
  expect(wifi72.near).toBe(7);
  expect(wifi72.frames.slice(0, 7)).toEqual(['f30', 'f31', 'f29', 'f32', 'f6', 'f54', 'f66']);
  expect(new Set(wifi72.frames)).toEqual(new Set(['f6', 'f54', 'f66', ...hourly72.slice(18, 43)]));
  expect(wifi72.frames.length).toBe(28);

  const hourly104 = Array.from({ length: 104 }, (_, i) => `f${i}`);
  const dayTargets = ['f6', 'f54', 'f78', 'f86', 'f92', 'f98', 'f102', 'f103'];
  const wifi104 = frameIntent(hourly104, 'f30', 1, dayTargets, false, false);
  expect(wifi104.frames.length).toBe(32);
  for (const target of dayTargets) expect(wifi104.frames).toContain(target);

  // Even an oversized dayTargets list never exceeds the 32-frame Wi-Fi cap.
  const manyTargets = Array.from({ length: 40 }, (_, i) => `f${i + 50}`);
  const capped = frameIntent(hourly104, 'f30', 1, manyTargets, false, false);
  expect(capped.frames.length).toBe(32);
  expect(capped.near).toBe(32);
});

it('returns nothing for an unknown selection', () => {
  expect(frameIntent(frames, 'f7', 1, ['f1'])).toEqual({ frames: [], near: 0 });
});
