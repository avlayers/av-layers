// @vitest-environment happy-dom
/** Launches in another time zone than the centre of the map. */
import { afterEach, expect, it } from 'vitest';
import { clockAt, ready, unserved, type Clock, type Feed } from '@av/feed';
import type { Spot } from '@av/pilot';
import { barsFor } from '../src/board/rows.ts';
import { assess } from '../src/core/assessment.ts';
import { launchBars } from '../src/core/bars.ts';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { changed, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
afterEach(() => connect(feed));
const NOW = feed.clock({ lat: 47, lon: 11 }).ms(8);
const VIENNA = clockAt('Europe/Vienna', NOW);

/** One launch, and the border to another time zone 3 km east of it, where the map is centred. */
async function across(zone: string): Promise<Spot> {
  await phone.walk(['open:elfer']);
  const site = S.site!;
  await phone.walk([]);
  [S.map.x, S.map.y] = [site.at[0] + 100, site.at[1]];
  const east = clockAt(zone, NOW);
  const doors: Partial<Feed> = {
    launches: () => ready([site]),
    launchWeeks: () => unserved('launch-weeks'),
    clock: ({ lon }): Clock => (lon < site.lon + 0.04 ? VIENNA : east)
  };
  connect(changed(feed, doors));
  await phone.settle();
  return site;
}
const HOURS_SEEN = [10, 13, 16];

it('opens a launch with the hours of its time zone', async () => {
  await across('Europe/London');
  /* until its time zone has loaded, the time bar has the hours of the map */
  await phone.go('open:elfer');
  const shown = HOURS_SEEN.map(t => assess(S.site!, t).facts!.hour.at);
  expect(shown).toEqual(HOURS_SEEN.map(t => VIENNA.ms(t)));
});
it('has the same day in the list and on the page', async () => {
  const site = await across('Europe/London');
  S.saved = [site];
  await phone.go('board', 'list:mine');
  const listed = barsFor(site, 1, true);
  expect(root.querySelector('.board-hours s')).not.toBeNull();
  await phone.go('open:elfer');
  expect(listed).toEqual(launchBars(S.site!, 1));
});
it('uses the same date everywhere', async () => {
  /* 23:00 there, on the day before */
  const site = await across('America/Los_Angeles');
  S.saved = [site];
  S.t = 24 + 13;
  await phone.go('board', 'list:mine');
  const listed = barsFor(site, 1, true);
  /* the time line is at the same moment: 22:00 in Vienna */
  expect(root.querySelector('.board-hours s')).toBeNull();
  await phone.go('open:elfer');
  expect(listed).toEqual(launchBars(S.site!, 0));
});
