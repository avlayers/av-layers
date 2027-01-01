/** The legend: labels on the colour scales of a phone, and the run it names. */
import { h, render } from 'preact';
import { expect, it, onTestFinished, vi } from 'vitest';
import { LOADING, type Feed } from '@av/feed';
import { IMPERIAL, METRIC } from '@av/pilot';
import { spaces } from '@av/tokens';
import { widthOf } from '@av/sky/svg';
import { msOf, S } from '@av/state/testing';
import * as measure from '../src/dom/measure.ts';
import { Key } from '../src/layers/Key.tsx';
import { COLOURS, LAYERS } from '../src/map/layers.ts';
import { changed, feed, go, nameOf, open, resize, textOf, use } from './app.ts';

/** The numbered edges of the classic top of lift that fit, narrow and wide. */
const CLASSIC = {
  m: [
    ['1500', '4550'],
    ['1500', '3050', '4550']
  ],
  ft: [
    ['5k', '10k', '15k'],
    ['5k', '10k', '15k', '20k']
  ]
} as const;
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
  /* the colours of the classic style load with it */
  onTestFinished(() => {
    S.theme = 'stone';
  });
  S.theme = 'classic';
  await vi.waitFor(() => expect(LAYERS.top.scale(1).numbered).toEqual([1500, 3050, 4550, 6100]));
  const cases = [
    ...([...COLOURS, 'agl'] as const).map(id => ['stone', id] as const),
    ['classic', 'top'],
    ['classic', 'agl']
  ] as const;
  for (const units of [METRIC, IMPERIAL])
    for (const [theme, id] of cases) {
      S.theme = theme;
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
      if (theme === 'classic') expect(steps.filter(Boolean), id).toEqual(CLASSIC[units.height][Number(room >= 140)]);
      else if (id === 'agl' && units === METRIC)
        expect(steps.filter(Boolean)).toEqual(room < 150 ? ['1000', '3000'] : ['1000', '2000', '3000', '4000']);
      const isTouching = (i: number, n: number): boolean =>
        widthOf(steps[i]!, 'xs') + 2 > (((numbered[n + 1] ?? Infinity) - i) * room) / steps.length;
      expect(numbered.filter(isTouching), `${theme} ${id}, ${units.wind}`).toEqual([]);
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

it.each([320, 390])('keeps the numbers inside the legend with twice the text size at %i px', async w => {
  resize({ w, h: 568 });
  await open('layer:climb');
  const twice = vi.spyOn(measure, 'textScale').mockReturnValue(2);
  onTestFinished(() => twice.mockRestore());
  const room = Math.min(Math.max(w - 200, 128), 166);
  const legend = document.createElement('div');
  for (const units of [METRIC, IMPERIAL])
    for (const id of COLOURS) {
      S.units = units;
      S.map.layer = id;
      render(h(Key, {}), legend);
      const steps = Array.from(legend.querySelectorAll('.key-steps > u'), el => el.textContent);
      const ends = steps.flatMap((text, i) =>
        text ? [(i * room) / steps.length + 2 * widthOf(text.replaceAll('1', '0'), 'xs')] : []
      );
      expect(ends.length, id).toBeGreaterThan(0);
      expect(Math.max(...ends), `${id}, ${units.wind}`).toBeLessThanOrEqual(room + spaces.lg);
    }
  render(null, legend);
});
