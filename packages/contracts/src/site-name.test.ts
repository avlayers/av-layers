import { expect, it } from 'vitest';
import { closedSiteName, paraglidingExcludedName } from './site-name.js';

it.each([
  [undefined, false, false], [null, false, false], ['Closeburn', false, false], ['No PGlider', false, false],
  ['Closed', true, false], ['Stengt for all flyving', true, false], ['Landing (no-PG)', false, true],
  ['HANG GLIDERS ONLY', false, true], ['PG not-allowed (Closed)', true, true]
] as const)('keeps closure separate from discipline restrictions for %s', (name, closed, excluded) => {
  expect(closedSiteName(name)).toBe(closed);
  expect(paraglidingExcludedName(name)).toBe(excluded);
});
