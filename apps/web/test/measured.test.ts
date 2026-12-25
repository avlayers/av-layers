// @vitest-environment happy-dom
/** Measured wind: age, limits, and past days. */
import { afterEach, expect, it } from 'vitest';
import { ready } from '@av/feed';
import { kmh, PILOTS, type Observation } from '@av/pilot';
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

it('has no age for a reading in the future', () => {
  const now = clockNow().ms(nowT());
  const ages = [-120, -12, 4, 30].map(minutes => minutesOld(reading({ at: now - minutes * MINUTE })));
  expect(ages.map(age => age && Math.round(age))).toEqual([null, null, 4, 30]);
  expect(minutesOld(reading({ at: now + 3 * MINUTE }))).toBe(0);
  expect(minutesOld(reading({}))).toBeNull();
});
it('is red over the limits of the pilot', () => {
  const wind = [25, 32, 41].map(speed => reading({ speed: kmh(speed) }));
  const over = (limits: Partial<typeof S.limits>): boolean[] => {
    S.limits = { ...S.limits, ...limits };
    return wind.map(isOver);
  };
  expect(over({ wind: kmh(20), gust: kmh(30) })).toEqual([true, true, true]);
  expect(over({ wind: kmh(35), gust: kmh(45) })).toEqual([false, false, true]);
});
it('marks the value that is over the limit', async () => {
  const marks = async (speed: number, gust: number): Promise<readonly (string | null)[]> => {
    connect(changed(feed, { observed: () => ready([reading({ at: clockNow().ms(NOON - 24), speed, gust })]) }));
    await phone.walk(['open:elfer', 'page:live']);
    S.t = NOON - 24;
    await phone.settle();
    return [...root.querySelectorAll('.live-now output > *')].map(value => value.getAttribute('data-verdict'));
  };
  const { wind, gust } = PILOTS.local;
  expect(await marks(wind - kmh(5), gust - kmh(5))).toEqual([null, null]);
  expect(await marks(wind - kmh(5), gust + kmh(3))).toEqual([null, 'care']);
  expect(await marks(wind + kmh(3), gust - kmh(1))).toEqual(['care', null]);
  expect(await marks(wind - kmh(5), gust * 2)).toEqual([null, 'no']);
});
it('shows the readings of a past day, or a dash without any', async () => {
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
