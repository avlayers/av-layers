/** Labels on the colour scales of a phone. */
import { expect, it } from 'vitest';
import { IMPERIAL, METRIC } from '@av/pilot';
import { widthOf } from '@av/sky/svg';
import { S } from '../src/core/state.ts';
import { COLOURS } from '../src/map/layers.ts';
import { open, resize, settle, textOf, textsOf } from './app.ts';

it.each([
  [320, 128],
  [340, 140],
  [390, 166]
])('keeps every legend legible at %i px', async (w, room) => {
  resize({ w, h: 568 });
  await open();
  for (const units of [METRIC, IMPERIAL])
    for (const id of [...COLOURS, 'agl'] as const) {
      S.units = units;
      S.above = id === 'agl';
      S.map.layer = id === 'agl' ? 'top' : id;
      await settle();
      expect(textOf('.key b'), id).toMatch(/[a-z]/);
      const steps = textsOf('.key-steps > u');
      const numbered = steps.flatMap((text, i) => (text ? [i] : []));
      expect(numbered.length, id).toBeGreaterThan(0);
      if (id === 'xc' && units === IMPERIAL)
        expect(steps.filter(Boolean)).toEqual(['6', '20', '40', '65', '95', '140']);
      if (id === 'agl' && units === METRIC)
        expect(steps.filter(Boolean)).toEqual(room < 150 ? ['1000', '3000'] : ['1000', '2000', '3000', '4000']);
      const isTouching = (i: number, n: number): boolean =>
        widthOf(steps[i]!, 'xs') + 2 > (((numbered[n + 1] ?? Infinity) - i) * room) / steps.length;
      expect(numbered.filter(isTouching), `${id}, ${units.wind}`).toEqual([]);
    }
});
