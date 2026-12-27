/** The marks of the launches on the map, and the picker of what else is on it. */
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
it('keeps the rows of the layer picker in place, whatever is on the map', async () => {
  const options = (): readonly string[] =>
    [...document.querySelectorAll('.layers .layer-options button')].map(
      button => `${button.textContent}${(button as HTMLButtonElement).disabled ? ' off' : ''}`
    );
  await open('layers');
  S.map.wind = true;
  await settle();
  const all = options();
  await go('over:wind');
  expect([all.slice(0, 2), options().slice(0, 2)]).toEqual([
    ['Trails', 'Barbs'],
    ['Trails off', 'Barbs off']
  ]);
  await go('layer:call');
  expect(options().slice(2, 4)).toEqual(['Values off', 'Min/max off']);
  expect(options().length).toBe(all.length);
});
it('gives the ring back to the launch of the pilot when it is on the map again, and a small pan moves no ring', async () => {
  await open('open:elfer', 'close');
  const { x } = S.map;
  const ringAt = async (east: number): Promise<string | null> => {
    S.map.x = x + east;
    await settle();
    return document.querySelector('.mark-pin[data-bars]')?.getAttribute('data-id') ?? null;
  };
  const away = await ringAt(6000);
  expect([away === 'elfer', await ringAt(6040), await ringAt(0)]).toEqual([false, away, 'elfer']);
});
