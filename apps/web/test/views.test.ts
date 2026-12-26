// @vitest-environment happy-dom
/** A launch has the same verdict wherever it is shown: on its page, as a mark, in a list and on the time bar. */
import { afterEach, expect, it, vi } from 'vitest';
import { blank, mapReading, valueOf, type Feed } from '@av/feed';
import { kmh, type Verdict } from '@av/pilot';
import type { Hour } from '@av/sky';
import { assess, assessAll, assessSeen } from '../src/core/assessment.ts';
import { viewBars } from '../src/core/bars.ts';
import { msOf } from '../src/core/clock.ts';
import { connect } from '../src/core/feed.ts';
import { launchHour } from '../src/core/launchhours.ts';
import { S } from '../src/core/state.ts';
import { firstHour } from '../src/core/time.ts';
import { changed, DRY, NOON, openPhone, quietly, withHours } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
await phone.walk(['open:elfer']);
const elfer = S.site!;
afterEach(() => {
  connect(feed);
});

type Known = Hour | null | undefined;
/** Dry, with the same wind at all heights. */
const blowing = (hour: Known, speed: number): Known =>
  hour && {
    ...{ ...hour, ...DRY, u: speed, v: 0, gust: speed },
    levels: hour.levels.map(level => ({ ...level, u: speed, v: 0 }))
  };
/** All launches in this wind. */
const inWind = (speed: number): Feed => withHours(feed, hour => blowing(hour, speed));
it('is the same on the page, on the map, in the list and on the time bar', async () => {
  const verdicts = async (wind: number): Promise<readonly Verdict[]> => {
    connect(inWind(wind));
    await phone.walk([]);
    const bar = valueOf(viewBars(0))![NOON - firstHour()]!;
    const calls = [assess(elfer, NOON), assessSeen(elfer, NOON), assessAll([elfer])[0]!].map(({ call }) => call);
    return [...calls, bar].map(({ verdict }) => verdict);
  };
  expect(await verdicts(1)).toEqual(['ok', 'ok', 'ok', 'ok']);
  expect(await verdicts(kmh(60))).toEqual(['no', 'no', 'no', 'no']);
});
it('asks for the launches in view once in every draw, and for another model at once', async () => {
  await phone.walk([]);
  const launchHours = vi.fn(feed.launchHours);
  connect(changed(feed, { launchHours }));
  const asks = (): number => {
    launchHour(elfer, NOON);
    launchHour(elfer, NOON);
    /* the next hour is loaded ahead */
    return launchHours.mock.calls.filter(([, ms]) => ms === msOf(NOON)).length;
  };
  expect(asks()).toBe(1);
  await phone.settle();
  const drawn = asks();
  expect(drawn).toBeGreaterThan(1);
  S.model = 'gfs';
  expect([asks(), launchHours.mock.lastCall![2]]).toEqual([drawn + 1, { model: 'gfs' }]);
  /* a launch beside the view is not one without a forecast */
  expect(launchHour({ ...elfer, id: 'beside' }, NOON)).toEqual({ hour: undefined });
});
it('keeps the verdict of its mark if its own forecast does not load', async () => {
  const stormy = (hour: Known): Known => hour && { ...hour, storm: 3 };
  const own = withHours(feed, stormy);
  connect(
    changed(own, {
      week: () => blank('failed'),
      launchHours: (...how) =>
        mapReading(feed.launchHours(...how), all => new Map([...all].map(([id, hour]) => [id, stormy(hour) ?? null])))
    })
  );
  await phone.walk(['open:elfer']);
  expect(root.querySelector<HTMLElement>('.head')?.dataset).toMatchObject({ tone: 'no' });
});
