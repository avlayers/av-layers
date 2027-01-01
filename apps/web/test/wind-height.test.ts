/** The altitude of the wind on the map over high ground. */
import { expect, it } from 'vitest';
import { ready, type Feed, type WindHeight } from '@av/feed';
import { S } from '@av/state';
import { heightBeside } from '../src/layers/height.ts';
import { changed, FROM, go, nameOf, open, settle, tap, textOf, textsOf, use } from './app.ts';

const sea = (metres: number): WindHeight => ({ kind: 'sea', metres });
/** Wind everywhere; above the sea it has a value above `floor` in the middle of the view. */
const over = (floor: number | null): Feed =>
  changed({
    wind: height => ready({ at: () => [3, 0], from: FROM, ...(height.kind === 'sea' && { floor: () => floor }) })
  });
const shownAt = async (height: WindHeight, floor: number | null, map: Partial<typeof S.map> = {}) => {
  use(over(floor));
  await open();
  Object.assign(S.map, { wind: true, height, ...map });
  await settle();
  return S.map.height;
};
it('rises to the lowest altitude with wind in the middle of the view, as in v1', async () => {
  expect([await shownAt(sea(1500), 2450), await shownAt(sea(1700), 1750)]).toEqual([sea(2500), sea(1800)]);
  expect([await shownAt(sea(1800), 1750), await shownAt(sea(1500), null)]).toEqual([sea(1800), sea(1500)]);
  expect(await shownAt({ kind: 'ground', metres: 500 }, 2450)).toEqual({ kind: 'ground', metres: 500 });
  /* nothing is asked while no wind is on the map */
  expect(await shownAt(sea(1500), 2450, { wind: false })).toEqual(sea(1500));
});
it('steps from the lowest altitude with wind to the surface, and back', async () => {
  await shownAt(sea(1800), 1750);
  expect([heightBeside(sea(1800), -1), heightBeside({ kind: 'surface' }, 1)]).toEqual([{ kind: 'surface' }, sea(1800)]);
});
it('is the same altitude after two switches of the reference, also when it rose', async () => {
  await shownAt({ kind: 'ground', metres: 100 }, 2450);
  S.above = true;
  await go('open:elfer', 'above');
  expect(S.map.height).toEqual(sea(2500));
  await go('above');
  expect(S.map.height).toEqual({ kind: 'ground', metres: 100 });
});
it('swaps AGL and MSL from the switch below the column, which marks the one in use', async () => {
  await shownAt({ kind: 'ground', metres: 100 }, 2450);
  S.above = true;
  await settle();
  expect([textsOf('.wind-ref > b'), textOf('.wind-ref > [data-on]')]).toEqual([['AGL', 'MSL'], 'AGL']);
  await tap('.wind-ref');
  expect([S.above, textOf('.wind-ref > [data-on]'), nameOf('.wind-ref')]).toEqual([
    false,
    'MSL',
    'Altitudes MSL. Tap: AGL'
  ]);
});
it('swaps from the switch at the surface too, where the altitude has no number', async () => {
  await shownAt({ kind: 'surface' }, 2450);
  S.above = false;
  await tap('.wind-ref');
  expect([S.above, S.map.height, textOf('.wind-ref > [data-on]')]).toEqual([true, { kind: 'surface' }, 'AGL']);
});
