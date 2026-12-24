// @vitest-environment happy-dom
/** A slow line: what the screens say while a forecast is on its way, and what happens when time goes on around an open app. */
import { clockAt, LOADING, ready, unserved, type Clock, type Feed } from '@av/feed';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hoursOf, mapBars } from '../src/core/bars.ts';
import { reset } from '../src/core/state.ts';
import { connect, dayLabel, nowT, tick } from '../src/core/world.ts';
import { nextHour } from '../src/map/ahead.ts';
import { launchesInView } from '../src/map/scene.tsx';
import { airOf } from '../src/paint/place.ts';
import { faults, KEPT, NOON, openPhone, S, SCREENS } from './phone.ts';

const phone = await openPhone();
const { feed } = phone;
/** The same feed with some of its doors changed. */
const with_ = (doors: Partial<Feed>): void => {
  connect(
    new Proxy(feed, { get: (own, name) => (name in doors ? doors[name as keyof Feed] : Reflect.get(own, name)) })
  );
};
/** A week of which only the hours that pass the test have come. */
const partly =
  (has: (t: number) => boolean): Feed['week'] =>
  (place, choice) => {
    const week = feed.week(place, choice);
    return week.state === 'ready' ? ready({ ...week.value, at: t => (has(t) ? week.value.at(t) : undefined) }) : week;
  };
const walk = async (acts: readonly string[]): Promise<string[]> => {
  reset({ t: NOON, routes: KEPT });
  await phone.settle();
  await phone.go(...acts);
  return faults(phone.root);
};
const labels = (): (string | null)[] =>
  [...phone.root.querySelectorAll('.mark-pin[data-mark^="pin:"]')].map(mark => mark.getAttribute('aria-label'));
const complaints = vi.spyOn(console, 'error');
afterEach(() => {
  connect(feed);
  expect(complaints).not.toHaveBeenCalled();
});

describe('while a forecast is on its way', () => {
  it('marks wait in their places, and nobody says "unknown"', async () => {
    await walk([]);
    const before = launchesInView().map(({ spot }) => spot.id);
    with_({ launchHours: () => LOADING, week: () => LOADING });
    await phone.settle();
    expect(labels().length).toBeGreaterThan(5);
    expect(labels().every(label => label?.endsWith(', Loading'))).toBe(true);
    expect(launchesInView().map(({ spot }) => spot.id)).toEqual(before);
  });
  it('the map judges an open launch until its own forecast is here', async () => {
    with_({ week: () => LOADING });
    await walk(['open:elfer']);
    expect(phone.root.querySelector('.head')?.getAttribute('data-tone')).toBe('ok');
    expect(phone.root.querySelector('.picture-wait')).not.toBeNull();
  });
  it('the open hour shows at once, and the bar leaves the others empty', async () => {
    with_({ week: partly(t => t === NOON) });
    await walk(['open:elfer']);
    expect(phone.root.querySelector('.picture-wait')).toBeNull();
    const bars = hoursOf('main', 0);
    const known = bars.state === 'ready' ? bars.value.filter(bar => !bar.soon) : [];
    expect(known.map(({ verdict }) => verdict)).toEqual(['ok']);
    await phone.go('page:sky');
    expect(phone.root.querySelector('.picture-wait')).not.toBeNull();
  });
  it('the bar waits for the launches too, before it calls anything a blank spot', async () => {
    with_({ launchWeeks: () => unserved('launch-weeks'), launches: () => LOADING });
    await walk([]);
    expect(mapBars(0)).toBe(LOADING);
    with_({ launchWeeks: () => unserved('launch-weeks'), launches: () => ready([]) });
    await walk([]);
    expect(mapBars(0).state).toBe('blank');
  });
  it.each(Object.entries(SCREENS))('%s stands without it', async (_name, acts) => {
    with_({
      week: () => LOADING,
      launchHours: () => LOADING,
      hoursAt: () => LOADING,
      along: () => LOADING,
      launchWeeks: () => LOADING,
      runs: () => LOADING
    });
    expect(await walk(acts)).toEqual([]);
  });
});

describe('an hour nobody has', () => {
  it('still has its own light, and no check is ticked', async () => {
    with_({
      week: (place, choice) => {
        const week = feed.week(place, choice);
        return week.state === 'ready' ? ready({ ...week.value, at: () => null }) : week;
      }
    });
    await walk(['open:elfer', 'page:why']);
    expect(airOf(S.site!, NOON).hour).toMatchObject({ at: feed.clock(S.site!).ms(NOON), hour: NOON, levels: [] });
    expect(phone.root.querySelector('[data-section=why] svg')?.innerHTML).not.toContain('M5 12.8');
  });
});

describe('an app that stays open', () => {
  const run = async (from: number, to: number, t: number): Promise<void> => {
    let clock: Clock = clockAt('Europe/Vienna', from);
    with_({ clock: () => clock });
    await walk(['open:elfer']);
    S.t = t;
    await phone.settle();
    clock = clockAt('Europe/Vienna', to);
    tick();
    await phone.settle();
  };
  const NIGHT = Date.UTC(2026, 7, 13, 21, 50);
  const HOUR = 3_600_000;
  it('moves on with the minute', async () => {
    await run(NIGHT, NIGHT + HOUR / 2, NOON);
    expect(nowT()).toBeCloseTo(24.333 - 24, 1);
  });
  it('keeps the day it shows when midnight passes', async () => {
    await run(NIGHT, NIGHT + HOUR, 24 + NOON);
    expect([S.t, dayLabel(0).long, dayLabel(0).number]).toEqual([NOON, 'Friday', 14]);
  });
  it('goes on to today when the day it shows is over', async () => {
    await run(NIGHT, NIGHT + 11 * HOUR, 18);
    expect([S.t, dayLabel(0).number]).toEqual([18, 14]);
  });
});

it('knows which hour comes next, over the night too', () => {
  expect([nextHour(13, 1), nextHour(20, 1), nextHour(30, -1), nextHour(10.25, 1)]).toEqual([14, 30, 20, 11]);
});
