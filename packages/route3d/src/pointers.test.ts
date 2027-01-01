import { expect, it } from 'vitest';
import { TerrainPointers } from './pointers.ts';

const down = { type: 'pointerdown', isPrimary: true, pointerId: 1, button: 0, clientX: 20, clientY: 20, timeStamp: 10 };
const up = { ...down, type: 'pointerup', timeStamp: 100 };

it.each(['pointercancel', 'lostpointercapture'])('never picks terrain on %s or a following release', type => {
  const pointers = new TerrainPointers();
  pointers.start(down);
  expect(pointers.finish({ ...up, type })).toBe(false);
  expect(pointers.finish(up)).toBe(false);
  pointers.start(down);
  expect(pointers.finish(up)).toBe(true);
});
it('rejects secondary clicks, slow releases and drags, including a release without a move', () => {
  const pointers = new TerrainPointers();
  pointers.start({ ...down, button: 2 });
  expect(pointers.finish({ ...up, button: 2 })).toBe(false);
  pointers.start(down);
  expect(pointers.finish({ ...up, timeStamp: 400 })).toBe(false);
  pointers.start(down);
  expect(pointers.finish({ ...up, clientX: 25 })).toBe(false);
  pointers.start(down);
  expect(pointers.move({ ...down, clientX: 25 })?.dragging).toBe(true);
  expect(pointers.finish(up)).toBe(false);
});
it.each([1, 2])('does not turn a pinch into a tap when pointer %i lifts first', first => {
  const pointers = new TerrainPointers();
  pointers.start(down);
  pointers.start({ ...down, pointerId: 2, isPrimary: false });
  expect(pointers.finish({ ...up, pointerId: first })).toBe(false);
  expect(pointers.finish({ ...up, pointerId: 3 - first })).toBe(false);
  expect(pointers.active.size).toBe(0);
});
it('picks once on a matching quick release with slight tremor', () => {
  const pointers = new TerrainPointers();
  pointers.start(down);
  expect(pointers.finish({ ...up, pointerId: 2 })).toBe(false);
  expect(pointers.finish({ ...up, clientY: 23 })).toBe(true);
  expect(pointers.finish(up)).toBe(false);
});
