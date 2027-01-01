import { expect, it } from 'vitest';
import { agoText } from './age';

it.each([
  [20_000, 'just now'], [60_000, '1 min ago'], [59 * 60_000 + 59_000, '59 min ago'], [3_600_000, '1 h ago'], [47 * 3_600_000, '47 h ago'],
  [48 * 3_600_000, '2 d ago'], [216 * 3_600_000, '9 d ago'], [-5_000, 'just now']
])('says an age of %s ms as %s', (ms, text) => {
  expect(agoText(0, ms)).toBe(text);
});
