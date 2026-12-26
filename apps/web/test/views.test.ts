// @vitest-environment happy-dom
/** A launch has the same verdict wherever it is shown: on its page, as a mark, in a list and on the time bar. */
import { afterEach, expect, it, vi } from 'vitest';
import { blank, mapReading, valueOf, type Feed, type LaunchWeek, type Week } from '@av/feed';
import { distance, kmh, latLon, xy, type LatLon, type Verdict } from '@av/pilot';
import type { Hour } from '@av/sky';
import { assess, assessAll, assessHour, assessSeen } from '../src/core/assessment.ts';
import { viewBars } from '../src/core/bars.ts';
import { msOf } from '../src/core/clock.ts';
import { connect } from '../src/core/feed.ts';
import { landingAt } from '../src/core/forecast.ts';
import { launchHour } from '../src/core/launchhours.ts';
import { S } from '../src/core/state.ts';
import { firstHour } from '../src/core/time.ts';
import { changed, DRY, NOON, openPhone, quietly, withHours } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
await phone.walk(['open:elfer']);
const elfer = S.site!;
const { at: field } = valueOf(landingAt(elfer))!;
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
/** Calm launches, and this wind at the landing. */
function withLandingWind(speed: number): Feed {
  const over = ({ lat, lon }: LatLon, hour: Known): Known =>
    blowing(hour, distance(xy(lat, lon), field) < 50 ? speed : 0.6);
  const weekOver = (place: LatLon, week: Week): Week => ({ ...week, at: ms => over(place, week.at(ms)) });
  return changed(feed, {
    week: (place, ...how) => mapReading(feed.week(place, ...how), week => weekOver(place, week)),
    hoursAt: (places, ...how) =>
      mapReading(feed.hoursAt(places, ...how), all => all.map((hour, i) => over(places[i]!, hour))),
    launchHours: (...how) =>
      mapReading(
        feed.launchHours(...how),
        all => new Map([...all].map(([id, hour]) => [id, over(elfer, hour) ?? null]))
      ),
    launchWeeks: (...how) =>
      mapReading(feed.launchWeeks(...how), all =>
        all
          .filter(({ spot }) => spot.id === elfer.id)
          .map(({ spot, week, landing }): LaunchWeek => ({
            spot,
            week: weekOver(spot, week),
            ...(landing && { landing: { ...landing, week: weekOver(latLon(field), landing.week) } })
          }))
      )
  });
}
it('has the wind at the landing in every verdict', async () => {
  const verdicts = async (landing: number): Promise<readonly Verdict[]> => {
    connect(withLandingWind(landing));
    await phone.walk([]);
    const bar = valueOf(viewBars(0))![NOON - firstHour()]!;
    const calls = [assess(elfer, NOON), assessSeen(elfer, NOON), assessAll([elfer])[0]!].map(({ call }) => call);
    return [...calls, bar].map(({ verdict }) => verdict);
  };
  expect(await verdicts(1)).toEqual(['ok', 'ok', 'ok', 'ok']);
  expect(await verdicts(kmh(60))).toEqual(['no', 'no', 'no', 'no']);
});
it('has another verdict for another wind at the landing in the same hour', () => {
  const hour = blowing(valueOf(feed.week(elfer, { model: null }))!.at(msOf(NOON)), 0.6)!;
  const verdictWith = (landing: number): Verdict => assessHour(elfer, { hour, landing }).call.verdict;
  expect([1, kmh(60), 1].map(verdictWith)).toEqual(['ok', 'no', 'ok']);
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
