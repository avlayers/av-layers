import { afterEach, expect, it } from 'vitest';
import { frame, isWide, setKeyboard } from './size.ts';

const before = { ...frame };
afterEach(() => {
  setKeyboard(0);
  Object.assign(frame, before);
});
it('keeps the layout while the keyboard covers a part of the page', () => {
  Object.assign(frame, { w: 1280, h: 600 });
  expect(isWide()).toBe(true);
  expect(setKeyboard(300)).toBe(true);
  frame.h = 300;
  expect(isWide()).toBe(true);
  expect(setKeyboard(300)).toBe(false);
  setKeyboard(0);
  expect(isWide()).toBe(false);
});
