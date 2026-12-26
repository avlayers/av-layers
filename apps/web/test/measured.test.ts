// @vitest-environment happy-dom
/** Measured wind: age, limits, and past days. */
import { afterEach, expect, it } from 'vitest';
import { ready } from '@av/feed';
import { kmh, PILOTS, windOver, type Observation, type Station } from '@av/pilot';
import { clockNow, nowT } from '../src/core/clock.ts';
import { connect } from '../src/core/feed.ts';
import { hourAt } from '../src/core/forecast.ts';
import { S } from '../src/core/state.ts';
import { debriefChart, usualDifference } from '../src/live/debrief.ts';
import { ageText, isOver, minutesOld, stationAt } from '../src/live/stations.ts';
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
  ...own
});

it('has no age for a reading in the future', () => {
  const now = clockNow().ms(nowT());
  const ages = [-120, -12, 4, 30].map(minutes => minutesOld(reading({ at: now - minutes * MINUTE })));
  expect(ages.map(age => age && Math.round(age))).toEqual([null, null, 4, 30]);
  expect(minutesOld(reading({ at: now + 3 * MINUTE }))).toBe(0);
  expect(minutesOld(reading({}))).toBeNull();
});
it('has its age in minutes, hours or days', () => {
  const HOUR = 60;
  const ages = [4, 59, 2 * HOUR, 47 * HOUR, 72 * HOUR, null];
  expect(ages.map(ageText)).toEqual(['4′', '59′', '2 h', '47 h', '3 d', '?']);
});
it('is the wind at the launch only if it is recent', async () => {
  await phone.walk(['open:elfer']);
  S.t = nowT();
  const spot = S.site!;
  const station: Station = { ...spot, id: 'top', name: 'Elfer', z: spot.alt, kind: 'freeflight' };
  const windAfter = (minutes: number): number | undefined => {
    const now = reading({ at: clockNow().ms(nowT()) - minutes * MINUTE, speed: 7 });
    connect(changed(feed, { stations: () => ready([{ station, now }]) }));
    return stationAt(spot)?.now.speed;
  };
  expect([windAfter(2), windAfter(12), windAfter(20)]).toEqual([7, 7, undefined]);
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
it('is drawn against the forecast at the station, not the one at the launch', async () => {
  await phone.walk(['open:elfer']);
  /* 600 m above the launch, in stronger wind */
  const station: Station = { ...S.site!, id: 'top', name: 'Top', z: S.site!.alt + 600, kind: 'freeflight' };
  const hours = [10, 11, 12, 13, 14, 15];
  const seen = hours.map(t => {
    const { speed } = windOver(hourAt(station, t)!, station.z! + 15)!;
    return { ...reading({ speed }), t };
  });
  expect(usualDifference(station, seen)).toBe(0);
  const chart = document.createElement('div');
  chart.innerHTML = debriefChart(station, 360, 0, seen);
  const band = chart.querySelector('.forecast-range')!.getAttribute('d')!;
  const dots = [...chart.querySelectorAll('.reading-dot')].map(
    dot => `${dot.getAttribute('cx')} ${dot.getAttribute('cy')}`
  );
  expect(dots.length).toBe(hours.length);
  expect(dots.filter(dot => !band.includes(dot))).toEqual([]);
});
it('is thinned out where the dots are too close, without losing the strongest gust', async () => {
  await phone.walk(['open:elfer']);
  const spot = S.site!;
  const station: Station = { ...spot, name: 'Elfer', z: spot.alt, kind: 'freeflight' };
  /** The number of dots, and the longest line up to a gust, px. */
  const drawn = (strong: number): readonly number[] => {
    const every10Minutes = Array.from({ length: 36 }, (_, i) => {
      return { ...reading({ gust: kmh(i === strong ? 60 : 20) }), t: 10 + i / 6 };
    });
    const chart = document.createElement('div');
    chart.innerHTML = debriefChart(station, 360, 0, every10Minutes);
    const lines = chart
      .querySelector('.reading-gusts')!
      .getAttribute('d')!
      .matchAll(/ ([\d.]+)V([\d.]+)/g);
    const longest = Math.max(...[...lines].map(([, from, to]) => Number(from) - Number(to)));
    return [chart.querySelectorAll('.reading-dot').length, Math.round(longest)];
  };
  const strong = [12, 13, 14, 15].map(drawn);
  expect(strong[0]![0]).toBeLessThan(30);
  expect(new Set(strong.map(([, longest]) => longest)).size).toBe(1);
  expect(strong[0]![1]).toBeGreaterThan(50);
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
  const at = (hours: number) => [reading({ at: clockNow().ms(yesterday + hours), speed: kmh(22) })];
  expect([await shownFrom(at(0)), await shownFrom(at(0.9))]).toEqual(['22', '22']);
  expect([await shownFrom(at(-5)), await shownFrom([])]).toEqual(['–', '–']);
});
