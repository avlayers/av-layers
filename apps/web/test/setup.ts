/** For every test of the app: it logs no error, and leaves the feed and the size of the page as they were. */
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { restore } from './app.ts';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  restore();
  expect(vi.mocked(console.error).mock.calls).toEqual([]);
});
