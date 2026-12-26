// @vitest-environment happy-dom
/** The comparison of models and of runs with a forecast that ends, is loading, or did not load. */
import { afterEach, expect, it } from 'vitest';
import { blank, LOADING, ready, unserved, valueOf, type Choice, type Feed, type Run } from '@av/feed';
import { kmh } from '@av/pilot';
import type { Hour } from '@av/sky';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { firstHour } from '../src/core/time.ts';
import { changed, openPhone, quietly, withHours } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
afterEach(() => {
  connect(feed);
});
const rowsIn = (): readonly (string | null)[] =>
  [...root.querySelectorAll('.hour-row')].map(row => row.getAttribute('aria-label'));
/** The second model at the open launch: the page has the row of the first one above it. */
async function openModels(): Promise<Run> {
  await phone.walk(['open:elfer', 'page:models']);
  return valueOf(feed.runs(S.site!))![1]!;
}
/** The feed with another answer for the week of some choices. */
const weekFor = (is: (choice: Choice) => boolean, answer: ReturnType<Feed['week']>): Feed =>
  changed(feed, {
    week: (place, choice, first) => (is(choice) ? answer : feed.week(place, choice, first))
  });

it('a line ends with the forecast of its model', async () => {
  const { model } = await openModels();
  const lineEnds = (): readonly (readonly string[])[] =>
    [...root.querySelectorAll('.lift-line, .model-lift')]
      .map(line => line.getAttribute('d')!.match(/[ML][\d.]+/g) ?? [])
      .map(points => [...new Set(points.map(point => point.slice(1)))]);
  const [, , ...whole] = lineEnds();
  connect(withHours(feed, (hour, { choice, t }) => (choice.model === model && t > 14 ? null : hour)));
  await phone.settle();
  const ended = lineEnds();
  const hours = 14 - firstHour() + 1;
  expect(whole.at(-1)!.length).toBeGreaterThan(hours);
  expect([ended[1]!.length, ended[3]!.length]).toEqual([hours, hours]);
  expect(ended[2]).toEqual(whole.at(-1));
});
it('the row of a model says whether it is loading, did not load, or ends before the day', async () => {
  const { model, name, gridKm } = await openModels();
  const row = `${name}, ${gridKm} km grid`;
  const isAsked = (choice: Choice): boolean => choice.model === model;
  const seen: (string | null)[] = [rowsIn()[1]!];
  for (const answer of [LOADING, blank('failed')]) {
    connect(weekFor(isAsked, answer));
    await phone.settle();
    seen.push(rowsIn()[1]!);
  }
  const early = valueOf(feed.runs(S.site!))!.map(run => (run.model === model ? { ...run, end: 0 } : run));
  connect(changed(feed, { runs: () => ready(early) }));
  await phone.settle();
  seen.push(rowsIn()[1]!);
  expect(seen).toEqual([
    expect.stringMatching(new RegExp(`^${row}, (In limits|Marginal|No-go)`)),
    `${row}, Loading`,
    `${row}, No data`,
    `${row}, ends before this day`
  ]);
});
it('an earlier run that is loading is not shown as one that the server no longer has', async () => {
  await phone.walk(['open:elfer', 'page:runs']);
  const isEarlier = ({ before }: Choice): boolean => before === 2;
  const hatched = (): number => root.querySelectorAll('.hour-row')[2]!.querySelectorAll('pattern').length;
  const seen: unknown[] = [];
  for (const answer of [LOADING, unserved('archive')]) {
    connect(weekFor(isEarlier, answer));
    await phone.settle();
    seen.push([rowsIn()[2], hatched() > 0]);
  }
  expect(seen).toEqual([
    ['Older run, Loading', false],
    ['Older run, No data', true]
  ]);
});
it('gusts have the colour of the limit, and a question mark if a model has none', async () => {
  const plates = async (gust: number | null) => {
    connect(withHours(feed, hour => hour && { ...hour, gust }));
    await phone.walk(['open:elfer', 'page:models']);
    const numbers = root.querySelectorAll<SVGElement>('[aria-label="Gusts in each forecast"] .on-plate:not(.label)');
    return new Set([...numbers].map(({ dataset, textContent }) => `${textContent} ${dataset['verdict'] ?? ''}`));
  };
  expect([await plates(kmh(20)), await plates(kmh(90)), await plates(null)]).toEqual([
    new Set(['20 ']),
    new Set(['90 no']),
    new Set(['? '])
  ]);
});
it('a storm has no lift', async () => {
  const highest = async (storm: Hour['storm']): Promise<number> => {
    connect(withHours(feed, hour => hour && { ...hour, storm, lift: { ...hour.lift, top: 3600, climb: 2 } }));
    await phone.walk(['open:elfer', 'page:models']);
    const heights = root
      .querySelector('.lift-line')!
      .getAttribute('d')!
      .matchAll(/[ML ][\d.]+[ ,]([\d.]+)/g);
    return Math.min(...[...heights].map(([, y]) => Number(y)));
  };
  const [dry, stormy] = [await highest(0), await highest(3)];
  expect(stormy - dry).toBeGreaterThan(50);
});
