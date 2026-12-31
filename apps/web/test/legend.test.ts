/** The legend: labels on the colour scales of a phone, and the run it names. */
import { h, render } from 'preact';
import { expect, it } from 'vitest';
import { LOADING, type Feed } from '@av/feed';
import { IMPERIAL, METRIC } from '@av/pilot';
import { widthOf } from '@av/sky/svg';
import { msOf, S } from '@av/state';
import { Key } from '../src/layers/Key.tsx';
import { COLOURS } from '../src/map/layers.ts';
import { changed, feed, go, nameOf, open, resize, textOf, use } from './app.ts';

it.each([
  [320, 128],
  [340, 140],
  [390, 166]
])('keeps every legend legible at %i px', async (w, room) => {
  resize({ w, h: 568 });
  await open('layer:climb');
  expect(textOf('.key b')).toMatch(/[a-z]/);
  // Check every scale in the actual legend without repainting the map underneath.
  const legend = document.createElement('div');
  for (const units of [METRIC, IMPERIAL])
    for (const id of [...COLOURS, 'agl'] as const) {
      S.units = units;
      S.above = id === 'agl';
      S.map.layer = id === 'agl' ? 'top' : id;
      render(h(Key, {}), legend);
      expect(legend.querySelector('.key b')?.textContent, id).toMatch(/[a-z]/);
      const steps = Array.from(legend.querySelectorAll('.key-steps > u'), el => el.textContent);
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
  render(null, legend);
});

it('names the run only of the model and layer whose values it shows', async () => {
  const loads = (late: (model: string | null, ms: number) => boolean): void => {
    const field: Feed['field'] = (id, ms, ...how) => (late(how[1].model, ms) ? LOADING : feed.field(id, ms, ...how));
    use(changed({ field }));
  };
  await open('layer:climb', 'model:gfs');
  const run = textOf('.key-source')!;
  expect(run).toMatch(/^GFS run /);
  const now = msOf(S.t);
  loads((_, ms) => ms > now);
  await go('later:1');
  expect([textOf('.key-source'), nameOf('.key')]).toEqual([run, expect.stringContaining(run)]);
  /* The empty row keeps the height of the legend. */
  const isEmpty = (why: string): void =>
    expect([textOf('.key-source'), nameOf('.key')], why).toEqual(['', expect.not.stringContaining(' run ')]);
  use(changed({ field: (id, ...how) => (id === 'base' ? LOADING : feed.field(id, ...how)) }));
  await go('layer:base');
  isEmpty('another layer');
  await go('layer:climb');
  expect(textOf('.key-source')).toBe(run);
  loads(model => model === 'icon-eu');
  await go('model:icon-eu');
  isEmpty('another model');
});
