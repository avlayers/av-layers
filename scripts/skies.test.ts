import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { packSkies, SKIES } from './skies.js';

it('packs the current example days', () => {
  expect(readFileSync(SKIES, 'utf8') === packSkies(), 'Run pnpm skies').toBe(true);
});
