/** For every test of the app: it logs no error, and leaves the feed and the size of the page as they were. After a failure the page is new. */
import { afterEach, beforeEach, expect, vi } from 'vitest';
import type { Route3DCallbacks } from '@av/route3d/contract';
import { clear, createStubRoute3D, restore } from './app.ts';

vi.mock('@av/route3d', () => ({
  createRoute3DViewer: (container: HTMLElement, callbacks?: Route3DCallbacks) => createStubRoute3D(container, callbacks)
}));

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(({ task }) => {
  restore();
  if (task.result?.state === 'fail') clear();
  expect(vi.mocked(console.error).mock.calls).toEqual([]);
});
