// @vitest-environment happy-dom
/** Seven days, wherever they show, are the same seven. */
import { expect, it } from 'vitest';
import { S } from '../src/core/state.ts';
import { NOON, openPhone, quietly } from './phone.ts';

quietly();
const { root, walk, settle } = await openPhone();
const daysIn = (query: string): string[] =>
  [...root.querySelectorAll<HTMLElement>(query)].map(({ dataset }) => dataset['act'] ?? dataset['keyAct'] ?? '');

it.each([
  { pane: 'glide', acts: ['open:elfer', 'glide', 'week'] },
  { pane: 'route', acts: ['route', 'route-load:stubai', 'week'] }
])('lists the days of the bar under a $pane, on a day gone by too', async ({ acts }) => {
  for (const day of [0, -1]) {
    await walk(acts);
    S.t = NOON + day * 24;
    await settle();
    const rows = daysIn('.rows [data-act^="day:"]');
    expect(rows).toEqual(Array.from({ length: 7 }, (_, i) => `day:${day + i}`));
    expect(daysIn('.days [data-key-act]')).toEqual(['week', ...rows.slice(1)]);
  }
});
