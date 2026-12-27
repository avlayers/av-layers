/** The marks of the launches on the map. */
import { expect, it } from 'vitest';
import { S } from '../src/core/state.ts';
import { go, open, settle, textOf, textsOf } from './app.ts';

it('of launches are signs, except for the chosen one, which has its name and its value', async () => {
  const labels = (): readonly (string | null)[] =>
    textsOf('.mark-pin[data-mark^="pin:"], .mark-pin[data-mark^="open:"]');
  const chosen = (): string => textOf('.mark-pin[data-bars], .mark-pin[aria-current]')!;
  await open('layer:top');
  expect(labels().filter(text => text)).toEqual([chosen()]);
  expect(chosen()).toMatch(/^Seegrube\d{4} m$/);
  await go('open:elfer');
  expect(chosen()).toMatch(/^Elfer\d{4} m$/);
  /* the cloud base is above the sea in both modes */
  await go('above', 'layer:base');
  expect(chosen()).toMatch(/^Elfer\d{4} m MSL$/);
  S.map.numbers = true;
  await settle();
  expect(labels().filter(text => /^\d{4}$/.test(text ?? '')).length).toBeGreaterThan(5);
});
