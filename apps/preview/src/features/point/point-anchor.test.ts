import { expect, it } from 'vitest';
import { cardPlacement, cardRoom, lastRightFit } from './point-anchor';

it('opens the card on the right, on the left when only the left has room, and reports no room on a narrow map', () => {
  expect(cardRoom(300, 1440)).toBe('right');
  expect(cardRoom(1100, 1440)).toBe('left');
  expect(cardRoom(320, 640)).toBeNull();
  expect(cardRoom(lastRightFit(1440), 1440)).toBe('right');
  expect(cardRoom(lastRightFit(1440) + 1, 1440)).toBe('left');
});

it('centres the card on the point between the bars, pins its tail to the point, and hides it off screen', () => {
  const view = { width: 1440, height: 900, top: 60, bottom: 760 };
  expect(cardPlacement({ x: 700, y: 400 }, 'right', view, 128)).toEqual({ left: 718, top: 336, tail: 64 });
  expect(cardPlacement({ x: 700, y: 400 }, 'left', view, 128)).toMatchObject({ left: 332 });
  // Near the top bar the card stops at it and the tail moves up to the point.
  expect(cardPlacement({ x: 700, y: 70 }, 'right', view, 128)).toEqual({ left: 718, top: 60, tail: 18 });
  expect(cardPlacement({ x: 700, y: 740 }, 'right', view, 128)).toEqual({ left: 718, top: 632, tail: 108 });
  expect(cardPlacement({ x: -5, y: 400 }, 'right', view, 128)).toBeNull();
});
