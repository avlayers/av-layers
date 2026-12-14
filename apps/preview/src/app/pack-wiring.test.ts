import { expect, it } from 'vitest';
import { offlineAfter } from './pack-wiring';

it('moves the route kept offline only with the pilot\'s edits of it', () => {
  // An edit of the offline route on screen: it follows, or goes past one pack.
  expect(offlineAfter('a', 'a', 'b', true, true)).toBe('b');
  expect(offlineAfter('a', 'a', 'b', true, false)).toBeNull();
  // A link, Back, Clear or a recent route; an edit of another route; nothing kept.
  expect(offlineAfter('a', 'a', 'b', false, true)).toBe('a');
  expect(offlineAfter('a', 'c', 'b', true, true)).toBe('a');
  expect(offlineAfter(null, 'a', 'b', true, true)).toBeNull();
});
