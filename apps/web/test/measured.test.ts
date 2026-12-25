// @vitest-environment happy-dom
/** Measured wind: how old a reading is, whose limits it breaks, and what a day gone by still shows. */
import { afterEach, expect, it } from 'vitest';
import { ready } from '@av/feed';
import { kmh, type Observation } from '@av/pilot';
import { clockNow, nowT } from '../src/core/clock.ts';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { isOver, minutesOld } from '../src/live/stations.ts';
import { changed, NOON, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
afterEach(() => {
  connect(feed);
});
const MINUTE = 60_000;
const reading = (own: Partial<Observation>): Observation => ({
  at: null,
  speed: 3,
  gust: null,
  from: 180,
  temp: null,
  ...own
});

it('does not know the age of a reading from the future', () => {
  const now = clockNow().ms(nowT());
  const ages = [-120, -12, 4, 30].map(minutes => minutesOld(reading({ at: now - minutes * MINUTE })));
  expect(ages.map(age => age && Math.round(age))).toEqual([null, null, 4, 30]);
  expect(minutesOld(reading({ at: now + 3 * MINUTE }))).toBe(0);
  expect(minutesOld(reading({}))).toBeNull();
});
it('is red over the limits of this pilot, whatever they are', () => {
  const wind = [25, 32, 41].map(speed => reading({ speed: kmh(speed) }));
  const over = (limits: Partial<typeof S.limits>): boolean[] => {
    S.limits = { ...S.limits, ...limits };
    return wind.map(isOver);
  };
  expect(over({ wind: kmh(20), gust: kmh(30) })).toEqual([true, true, true]);
  expect(over({ wind: kmh(35), gust: kmh(45) })).toEqual([false, false, true]);
});
it('shows what a station measured on a day gone by, and a dash where it kept nothing', async () => {
  const yesterday = NOON - 24;
  const shownFrom = async (kept: readonly Observation[]): Promise<string | null | undefined> => {
    connect(changed(feed, { observed: () => ready(kept) }));
    await phone.walk(['open:elfer', 'page:live']);
    S.t = yesterday;
    await phone.settle();
    return root.querySelector('.live-now output')?.textContent;
  };
  expect(await shownFrom([reading({ at: clockNow().ms(yesterday), speed: kmh(22) })])).toBe('22');
  expect(await shownFrom([])).toBe('–');
});
