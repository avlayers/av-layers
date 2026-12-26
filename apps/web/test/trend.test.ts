// @vitest-environment happy-dom
/** The trend of the days: better or worse than in the model run before. */
import { afterEach, expect, it, vi } from 'vitest';
import { blank, type Choice, type Feed } from '@av/feed';
import { xy } from '@av/pilot';
import { noon } from '../../../packages/pilot/test/noon.ts';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { dayHours } from '../src/core/time.ts';
import { trendOf } from '../src/core/trend.ts';
import { changed, eventually, openPhone, quietly, withHours } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed } = phone;
afterEach(() => connect(feed));
const DAYS = [0, 1, 2, 3, 4, 5, 6] as const;
const CALM = noon({ speed: 3 });
const trends = (): readonly number[] => DAYS.map(day => trendOf('launch', day));
let opened = 0;
/** Opens a launch with limits that no earlier test had, so its trends are calculated again. */
async function open(): Promise<void> {
  await phone.walk(['open:elfer']);
  S.limits = { ...S.limits, wind: S.limits.wind + ++opened };
}
/** Calm hours with this rain, mm/h, in the newest run and in the one before. Null is an hour without a forecast. */
const rain = (inRun: (t: number, isBefore: boolean) => number | null): Feed =>
  withHours(feed, (hour, { t, choice: { before = 0 } }) => {
    const fallen = inRun(t, before > 0);
    return hour && fallen !== null ? { ...CALM, at: hour.at, hour: hour.hour, rain: fallen } : null;
  });
/** Dry in the newest run and wet in the one before, or the other way round. */
const change = (isDryNow: (t: number) => boolean): void =>
  connect(rain((t, isBefore) => (isDryNow(t) === isBefore ? 6 : 0)));

it('goes on after a place with other daylight was opened while it was calculated', async () => {
  const wait = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
  /* drier from 19:00 to 21:00. The time bar of the other place ends at 20:00 */
  connect(rain((t, isBefore) => (t % 24 >= 19 && isBefore ? 6 : 0)));
  await open();
  await eventually(() => {
    expect(trends().slice(0, 2)).toEqual([1, 1]);
  });
  await wait(150);
  const elfer = S.site!;
  const hours = dayHours().length;
  /* a slow phone: all days are calculated again for other limits, before the next place is drawn */
  vi.stubGlobal('requestAnimationFrame', (draw: () => void) => setTimeout(draw, 60));
  S.limits = { ...S.limits, gust: S.limits.gust + 1 };
  S.still = true;
  trends();
  S.site = { ...elfer, id: 'far', lat: 5, lon: 11.3, at: xy(5, 11.3) };
  await wait(300);
  vi.unstubAllGlobals();
  await phone.settle();
  expect(dayHours().length).toBeLessThan(hours);
  S.site = elfer;
  await phone.settle();
  await eventually(() => {
    expect(trends().slice(0, 2)).toEqual([1, 1]);
  });
});
it('waits for the run before if that did not load at first', async () => {
  const both = rain((_t, isBefore) => (isBefore ? 6 : 0));
  const isBefore = (choice: Choice): boolean => (choice.before ?? 0) > 0;
  connect(changed(both, { week: (...how) => (isBefore(how[1]) ? blank('failed') : both.week(...how)) }));
  await open();
  trends();
  await new Promise(done => {
    setTimeout(done, 700);
  });
  expect(trends().slice(0, 4)).toEqual([0, 0, 0, 0]);
  connect(both);
  await eventually(() => {
    expect(trends().slice(0, 4)).toEqual([1, 1, 1, 1]);
  });
});
it('compares runs of one model: the one of the newest forecast on that day', async () => {
  const week = vi.fn(feed.week);
  connect(changed(feed, { week }));
  await open();
  const asked = (): ReadonlySet<string | null> =>
    new Set(week.mock.calls.flatMap(([, { model, before }]) => (before ? [model] : [])));
  await eventually(() => {
    trends();
    expect(asked()).toEqual(new Set(['icon-eu', 'gfs']));
  });
});
it('counts a change of three hours, a care as half an hour, and no hour that one run does not have', async () => {
  /* by day: hours with rain or showers before, and hours without a forecast now */
  const days = [
    { hours: 2, was: 6 },
    { hours: 3, was: 6 },
    { hours: 5, was: 0.5 },
    { hours: 6, was: 0, now: null },
    { hours: 6, was: 0.5 }
  ];
  connect(
    rain((t, isBefore) => {
      const { hours, was, now = 0 } = days[Math.floor(t / 24)] ?? { hours: 0, was: 0 };
      if (t % 24 < 9 || t % 24 >= 9 + hours) return 0;
      return isBefore ? was : now;
    })
  );
  await open();
  await eventually(() => {
    expect(trends().slice(0, 5)).toEqual([0, 1, 0, 0, 1]);
  });
});
it('is up for a drier day, and down for a wetter one', async () => {
  change(t => t < 48);
  await open();
  await eventually(() => {
    expect(trends().slice(0, 4)).toEqual([1, 1, -1, -1]);
  });
});
