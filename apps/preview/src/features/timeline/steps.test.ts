import { expect, it } from 'vitest';
import { stepDayIndex, stepFrameIndex } from './steps';

const frames = ['2026-11-13T12:00:00Z', '2026-11-13T15:00:00Z', '2026-11-14T12:00:00Z', '2026-11-15T13:00:00Z'].map(validTime => ({ validTime }));

it('steps a frame within the run', () => {
  expect([stepFrameIndex(frames, 1, 1), stepFrameIndex(frames, 3, 1), stepFrameIndex(frames, 0, -1), stepFrameIndex(frames, -1, 1), stepFrameIndex([], 0, 1)]).toEqual([2, 3, 0, 0, -1]);
});

it('steps to the frame nearest the same instant a day away', () => {
  expect([stepDayIndex(frames, 0, 1), stepDayIndex(frames, 1, 1), stepDayIndex(frames, 2, 1), stepDayIndex(frames, 3, 1), stepDayIndex(frames, -1, 1)]).toEqual([2, 2, 3, 3, -1]);
});
