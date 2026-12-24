import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { packSkies, SKIES } from './skies.js';

it('keeps the skies of the guide as their sources have them', () => {
  expect(readFileSync(SKIES, 'utf8') === packSkies(), 'Run pnpm skies').toBe(true);
});
