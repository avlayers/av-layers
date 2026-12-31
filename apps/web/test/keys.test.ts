/** The keyboard shortcuts load again after their first request fails (#2070). */
import { afterEach, expect, it, vi } from 'vitest';
import { hasMissingParts } from '@av/feed';
import { listenKeysLater } from '../src/register.ts';
import { root } from './app.ts';

afterEach(() => {
  vi.doUnmock('../src/shell/keys.ts');
});
it('asks for the keyboard code again after a failed request, and is not missing once it is there', async () => {
  const listenKeys = vi.fn();
  let asked = 0;
  vi.doMock('../src/shell/keys.ts', () => {
    if (++asked === 1) throw new TypeError('Failed to fetch dynamically imported module');
    return { listenKeys };
  });
  const listening = listenKeysLater(root);
  await vi.waitFor(() => expect(hasMissingParts()).toBe(true));
  expect(listenKeys).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  await listening;
  expect([asked, hasMissingParts()]).toEqual([2, false]);
  expect(listenKeys).toHaveBeenCalledWith(root);
});
