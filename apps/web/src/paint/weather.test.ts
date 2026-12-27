import { expect, it } from 'vitest';
import { NO_BAR, type Bar } from '../core/bar.ts';
import { weather } from './weather.ts';

it('has rain for a wet hour, and bolts as well for a storm', () => {
  const above = (sky: Bar['sky']): readonly [string | undefined, boolean, boolean] => {
    const art = weather([{ ...NO_BAR, sky }], 0, 60, 0, 40);
    return [/data-sky="(\w+)"/.exec(art)?.[1], art.includes('class="rain'), art.includes('class="bolt')];
  };
  expect(([0, 1, 2, 3] as const).map(above)).toEqual([
    [undefined, false, false],
    ['cloud', false, false],
    ['rain', true, false],
    ['storm', true, true]
  ]);
});
it('has no rain in a list, where the clouds show it', () => {
  const art = weather([{ ...NO_BAR, sky: 2 }], 0, 60, 0, 25, 'list');
  expect([art.includes('data-sky="rain"'), art.includes('class="rain')]).toEqual([true, false]);
});
