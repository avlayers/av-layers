// @vitest-environment happy-dom
/** Lists load only the forecasts of their visible rows. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ready, type Feed, type Found } from '@av/feed';
import { xy, type Spot } from '@av/pilot';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { changed, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
await phone.walk(['open:elfer']);
const elfer = S.site!;

/** Number of requests by kind since the start of a test. */
const weeks = vi.fn<Feed['week']>((...how) => feed.week(...how));
const hoursAt = vi.fn<Feed['hoursAt']>((...how) => feed.hoursAt(...how));
beforeEach(() => {
  weeks.mockClear();
  hoursAt.mockClear();
});
afterEach(() => {
  connect(feed);
});
const copyAt = (i: number, lat: number): Spot => ({
  ...elfer,
  id: `copy-${i}`,
  name: `Copy ${i}`,
  lat,
  at: xy(lat, elfer.lon)
});
/** Saved launches whose point forecast was requested. */
const loaded = (): number =>
  new Set(weeks.mock.calls.flatMap(([{ lat }]) => S.saved.filter(one => one.lat === lat).map(({ id }) => id))).size;

it('loads the forecasts of saved launches when their rows are scrolled into view', async () => {
  await phone.walk([]);
  connect(changed(feed, { week: weeks, hoursAt }));
  S.saved = Array.from({ length: 20 }, (_, i) => copyAt(i, elfer.lat + 0.0005 + i * 0.001));
  await phone.go('board', 'list:mine');
  expect([root.querySelectorAll('.board-row').length, loaded()]).toEqual([20, 8]);
  /* the order is from map data */
  expect(hoursAt.mock.lastCall![0]).toHaveLength(20);
  const list = root.querySelector<HTMLElement>('.board-list')!;
  Object.defineProperty(list, 'clientHeight', { value: 400 });
  list.scrollTop = 260;
  list.dispatchEvent(new Event('scroll'));
  await phone.settle();
  expect(loaded()).toBe(15);
});
it('assesses only nearby search results', async () => {
  await phone.walk([]);
  const results: readonly Found[] = [
    { kind: 'launch', name: elfer.name, area: '', place: elfer },
    { kind: 'launch', name: 'Far away', area: '', place: { lat: 45, lon: 6 } },
    { kind: 'town', name: 'Neustift', area: '', place: { lat: 47.11, lon: 11.31 } }
  ];
  connect(changed(feed, { hoursAt, find: () => ready(results) }));
  await phone.go('show:find');
  expect(hoursAt.mock.lastCall![0].map(({ lat }) => lat)).toEqual([elfer.lat]);
  const lines = [...root.querySelectorAll('.page .line')].map(line => line.querySelector('.mark') !== null);
  expect(lines).toEqual([true, false, false]);
});
