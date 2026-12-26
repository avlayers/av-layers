// @vitest-environment happy-dom
/** The trend of the days: better or worse than in the model run before. */
import { afterEach, expect, it, vi } from 'vitest';
import { blank, valueOf, type Choice } from '@av/feed';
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
/** Dry in the newest run and wet in the one before, or the other way round. */
const change = (isDryNow: (t: number) => boolean): void =>
  connect(
    withHours(feed, (hour, t, { before = 0 }) =>
      hour ? { ...CALM, at: hour.at, hour: hour.hour, rain: isDryNow(t) === (before === 0) ? 0 : 6 } : hour
    )
  );

it('goes on after a place with other daylight was opened while it was calculated', async () => {
  const wait = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
  change(t => t < 48);
  await phone.walk(['open:elfer']);
  await eventually(() => {
    expect(trends().slice(0, 4)).toEqual([1, 1, -1, -1]);
  });
  await wait(150);
  const elfer = S.site!;
  const hours = dayHours().length;
  /* a slow phone: all days are calculated again for other limits, before the next place is drawn */
  vi.stubGlobal('requestAnimationFrame', (draw: () => void) => setTimeout(draw, 60));
  S.limits = { ...S.limits, wind: S.limits.wind + 1 };
  S.still = true;
  trends();
  S.site = { ...elfer, id: 'far', lat: 5, lon: 11.3, at: xy(5, 11.3) };
  await wait(300);
  vi.unstubAllGlobals();
  await phone.settle();
  expect(dayHours().length).toBeLessThan(hours);
  S.site = valueOf(feed.launches([195_000, 125_000, 200_000, 131_000]))!.find(({ id }) => id === 'kreuzjoch')!;
  await phone.settle();
  await eventually(() => {
    expect(trends().slice(0, 4)).toEqual([1, 1, -1, -1]);
  });
});
it('waits for the run before if that did not load at first', async () => {
  const both = withHours(feed, (hour, _t, { before = 0 }) =>
    hour ? { ...CALM, at: hour.at, hour: hour.hour, rain: before ? 6 : 0 } : hour
  );
  const isBefore = (choice: Choice): boolean => (choice.before ?? 0) > 0;
  connect(changed(both, { week: (...how) => (isBefore(how[1]) ? blank('failed') : both.week(...how)) }));
  await phone.walk(['open:elfer']);
  /* no earlier test has calculated these */
  S.limits = { ...S.limits, wind: S.limits.wind + 2 };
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
it('is up for a drier day, and down for a wetter one', async () => {
  change(t => t < 48);
  await phone.walk(['open:elfer']);
  await eventually(() => {
    expect(trends().slice(0, 4)).toEqual([1, 1, -1, -1]);
  });
});
