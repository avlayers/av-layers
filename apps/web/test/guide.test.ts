/** The guide: its examples, and all quantities in the units of the pilot. */
import { expect, it, vi } from 'vitest';
import { fillQuantities, IMPERIAL, METRIC, type Units } from '@av/pilot';
import { SURFACE_VISIBILITY_BANDS_M } from '@av/soaring';
import { modelNames } from '@av/contracts/model-names';
import { LIGHTNING_MODELS, VISIBILITY_MODELS } from '@av/contracts/model-options';
import { NAMES, WORDS, type Topic } from '@av/sky';
import { S } from '@av/state/testing';
import { written } from '../src/guide/parts.tsx';
import { LAYER, SKY_TOPICS } from '../src/guide/words.ts';
import { DESKTOP, find, findAll, go, open, resize, settle, textOf, textsOf } from './app.ts';

const cards = (): readonly string[] => textsOf('.guide-card b');
it('has days with weather as examples, and no forecasts with gaps', async () => {
  await open('guide:examples');
  expect(cards().length).toBeGreaterThan(30);
  expect(cards()).toEqual(expect.arrayContaining(['Annecy, France', 'Cold front', 'Freezing rain']));
  expect(cards().filter(name => /data|Day 4/.test(name))).toEqual([]);
});
it('requests its examples once, and again only after a failure and a retry', async () => {
  const fetch = vi.fn(async () => new Response('<html>'));
  vi.stubGlobal('fetch', fetch);
  const library = '../src/guide/skies/library.ts?copy';
  const { skies } = (await import(/* @vite-ignore */ library)) as typeof import('../src/guide/skies/library.ts');
  const states = [skies().state];
  await settle();
  states.push(skies().state, skies().state);
  expect([states, fetch.mock.calls.length]).toEqual([['loading', 'blank', 'blank'], 1]);
  await go('retry');
  skies();
  expect(fetch).toHaveBeenCalledTimes(2);
});
it('opens every example of the sky at its topic', async () => {
  /* these are not layers of the air, and high cloud is above the heights of the picture */
  const ELSEWHERE: ReadonlySet<Topic> = new Set(['high-cloud', 'freeze', 'limit', 'missing', 'outlook']);
  const topics = SKY_TOPICS.flatMap(([, own]) => own.map(([topic]) => topic)).filter(topic => !ELSEWHERE.has(topic));
  expect(topics.length).toBeGreaterThan(20);
  await open('guide:windgram');
  for (const topic of topics) {
    await go(`guide-topic:${topic}`);
    expect(textOf('.guide-card[data-open] .guide-read'), topic).toContain(NAMES[topic]);
  }
});
it('scrolls to a card once when it opens, and not when it closes or draws again', async () => {
  await open('guide:windgram');
  const seen = vi.spyOn(Element.prototype, 'scrollIntoView');
  const opened = () => find('.guide-card[data-open]');
  await go('guide-topic:inversion');
  expect(seen.mock.contexts).toEqual([opened()]);
  S.units = IMPERIAL;
  await settle();
  await go('guide-topic:inversion');
  expect(seen).toHaveBeenCalledTimes(1);
  await go('guide-topic:shear');
  expect(seen.mock.contexts).toEqual([expect.anything(), opened()]);
  expect(seen.mock.calls.map(([how]) => how)).toEqual(Array(2).fill(expect.objectContaining({ block: 'nearest' })));
});
it('has all quantities in the units of the pilot', async () => {
  const read = async (units: Units): Promise<string> => {
    let all = '';
    for (const page of ['symbols', 'map', 'accuracy', 'controls']) {
      await open(`guide:${page}`);
      S.units = units;
      await settle();
      all += find('.guide').textContent;
    }
    for (const { how } of Object.values(WORDS)) all += written(how);
    return all.replaceAll('\u00a0', ' ');
  };
  const [metric, imperial] = [await read(METRIC), await read(IMPERIAL)];
  expect(metric + imperial).not.toMatch(/[{}]|undefined|NaN/);
  expect([metric, imperial].map(text => /.{12}\d (?:km\/h|m\/s|m|°C)\b/.test(text))).toEqual([true, false]);
});
it('lists the gestures of a mouse in the wide layout', async () => {
  resize(DESKTOP);
  await open('guide:controls');
  expect(textOf('.guide')).toContain('Click the map');
  expect(textOf('.guide')).not.toMatch(/Tap|Swipe|Pull|Touch|finger/);
});
it('states the shared surface visibility thresholds in metric and imperial', () => {
  expect(fillQuantities(LAYER.sight[1]!, METRIC)).toContain(
    `Marginal below ${SURFACE_VISIBILITY_BANDS_M.reduced / 1000} km. No-go below ${SURFACE_VISIBILITY_BANDS_M.veryLow / 1000} km`
  );
  expect(fillQuantities(LAYER.sight[1]!, IMPERIAL)).toContain('Marginal below 3 mi. No-go below 0.9 mi');
});
it('names the models that publish visibility and lightning', () => {
  // Typed, to spare the bytes of a lookup: this keeps them true.
  for (const text of [LAYER.sight[1], WORDS.haze.how])
    expect(text).toContain(`. ${modelNames(VISIBILITY_MODELS)} only`);
  expect(WORDS.dry.how).toMatch(new RegExp(`^${modelNames(LIGHTNING_MODELS)} only `));
});
it('lets Tab reach the text of a guide page without controls, to scroll it', async () => {
  const stops = (): Element[] =>
    findAll('.page :is(button, a, input, [tabindex="0"])').filter(el => !el.matches('[tabindex="-1"]'));
  await open('show:guide');
  expect(document.activeElement).toBe(find('.guide'));
  expect(find('.guide').tabIndex).toBe(0);
  for (const page of ['symbols', 'map', 'accuracy']) {
    await go(`guide:${page}`);
    const order = stops();
    expect(order[order.indexOf(find('.page [role=tab][aria-selected=true]')) + 1]).toBe(find('.guide'));
  }
  await go('guide:windgram');
  expect(find('.guide').tabIndex).toBe(-1);
});
