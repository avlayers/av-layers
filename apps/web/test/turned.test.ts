// @vitest-environment happy-dom
/** The small arrow on a day: better or worse than in the forecast before. */
import { expect, it } from 'vitest';
import { mapReading, type Feed, type Week } from '@av/feed';
import { S } from '../src/core/state.ts';
import { connect } from '../src/core/world.ts';
import { changed, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
type Known = ReturnType<Week['at']>;
/** The forecast before is made from the newest one, hour by hour. `t` counts hours as the screen does. */
function withBefore(change: (hour: Known, t: number) => Known): Feed {
  const { feed } = phone;
  return changed(feed, {
    week(place, choice, first) {
      if (!choice.before) return feed.week(place, choice, first);
      const { t } = feed.clock(place);
      return mapReading(feed.week(place, { ...choice, before: 0 }, first), week => ({
        ...week,
        at: ms => change(week.at(ms), t(ms))
      }));
    }
  });
}
const arrows = (): readonly (string | undefined)[] =>
  [...phone.root.querySelectorAll('.days [role=tab]')].map(
    tab => tab.querySelector<HTMLElement>('[data-turn]')?.dataset['turn']
  );
const stormy = (hour: Known): Known => hour && { ...hour, storm: 3 };
async function see(change: (hour: Known, t: number) => Known): Promise<ReturnType<typeof arrows>> {
  connect(withBefore(change));
  S.still = true;
  /* other limits: a comparison that nothing has answered yet */
  S.limits = { ...S.limits, wind: S.limits.wind + 0.001 };
  await phone.go('open:elfer');
  for (let i = 0; i < 12; i++) await phone.settle();
  return arrows();
}

it('points up where hours were gained that both forecasts know, and only there', async () => {
  const none = Array(7).fill(undefined);
  await phone.walk([]);
  expect(await see((hour, t) => (t < 24 ? stormy(hour) : hour))).toEqual(['up', ...none.slice(1)]);
  expect(await see((hour, t) => (t < 24 ? null : hour))).toEqual(none);
  expect(await see((hour, t) => (t < 24 ? undefined : hour))).toEqual(none);
});
