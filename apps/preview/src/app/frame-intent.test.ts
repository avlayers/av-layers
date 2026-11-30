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

it('returns nothing for an unknown selection', () => {
  expect(frameIntent(frames, 'f7', 1, ['f1'])).toEqual({ frames: [], near: 0 });
});
