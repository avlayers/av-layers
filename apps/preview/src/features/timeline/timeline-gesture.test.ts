import { expect, it } from 'vitest';
import { clearGesture, createGesture, pointerTravelled } from './timeline-gesture';

it('starts a mouse drag at 1 px and a touch drag at 4 px', () => {
  const gesture = createGesture();
  gesture.originX = 100;
  expect(pointerTravelled(gesture, 100.5)).toBe(false);
  expect(pointerTravelled(gesture, 101)).toBe(true);
  gesture.touch = true;
  expect(pointerTravelled(gesture, 103)).toBe(false);
  expect(pointerTravelled(gesture, 96)).toBe(true);
});

it('clears per-pointer state, stops the hold timer and bumps the version', () => {
  const gesture = createGesture();
  let fired = false;
  Object.assign(gesture, { pointer: 3, touch: true, startIndex: 2, row: 'hours', minute: 600, moved: true, changed: true, peek: 4, version: 5, peekTimer: setTimeout(() => { fired = true; }, 0) });
  clearGesture(gesture);
  expect(gesture).toMatchObject({ pointer: null, touch: false, startIndex: -1, row: null, minute: null, moved: false, changed: false, peek: -1, peekTimer: null, version: 6 });
  return new Promise<void>(done => setTimeout(() => { expect(fired).toBe(false); done(); }, 5));
});
