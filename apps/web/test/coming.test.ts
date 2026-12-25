// @vitest-environment happy-dom
/** A slow line: what the screens say while a forecast is on its way, and what happens when time goes on around an open app. */
import { afterEach, describe, expect, it } from 'vitest';
import { blank, clockAt, LOADING, ready, unserved, waitingFeed, type Clock, type Feed } from '@av/feed';
import { lengthOf } from '@av/pilot';
import { dayBars, viewBars } from '../src/core/bars.ts';
import { dayLabel, nowT, tick } from '../src/core/clock.ts';
import { connect } from '../src/core/feed.ts';
import { format } from '../src/core/format.ts';
import { readLink } from '../src/core/link/index.ts';
import { S } from '../src/core/state.ts';
import { hourOf } from '../src/core/time.ts';
import { nextHour } from '../src/map/ahead.ts';
import { launchesInView } from '../src/map/launches.ts';
import { airOf } from '../src/paint/place.ts';
import { follow } from '../src/places/follow.ts';
import { landsAt, routeNow } from '../src/route/flight.ts';
import { changed, eventually, NOON, openPhone, quietly, withHours } from './phone.ts';
import { SCREENS } from './screens.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
afterEach(() => {
  connect(feed);
});
const change = (doors: Partial<Feed>): void => connect(changed(feed, doors));
const waits = (): boolean => root.querySelector('.picture-wait') !== null;
/** An hour of the day as the driver reads it, to ten minutes. */
const clockTens = (t: number): string => format().clock(Math.round(hourOf(t) * 6) / 6);
const labels = (): (string | null)[] =>
  [...root.querySelectorAll('.mark-pin[data-mark^="pin:"]')].map(mark => mark.getAttribute('aria-label'));

describe('before the feed is here', () => {
  it('stands, is not called a sample, and fills once it comes', async () => {
    connect(waitingFeed());
    expect(await phone.walk([])).toEqual([]);
    expect([labels(), root.textContent.includes('Sample')]).toEqual([[], false]);
    connect(feed);
    await phone.settle();
    expect(labels().length).toBeGreaterThan(5);
  });
});
describe('while a forecast is on its way', () => {
  it('marks wait in their places, and nobody says "unknown"', async () => {
    await phone.walk([]);
    const before = launchesInView().map(({ spot }) => spot.id);
    change({ launchHours: () => LOADING, week: () => LOADING });
    await phone.settle();
    expect(labels().length).toBeGreaterThan(5);
    expect(labels().every(label => label?.endsWith(', Loading'))).toBe(true);
    expect(launchesInView().map(({ spot }) => spot.id)).toEqual(before);
  });
  it('the view is asked for once in every draw, however many launches there are', async () => {
    let asked = 0;
    await phone.walk([]);
    change({
      launchHours() {
        asked++;
        return LOADING;
      }
    });
    await phone.settle();
    const draws = asked;
    expect(draws).toBeLessThan(launchesInView().length / 2);
    await phone.settle();
    expect(asked).toBeGreaterThan(draws);
  });
  it('the map judges an open launch until its own forecast is here', async () => {
    change({ week: () => LOADING });
    await phone.walk(['open:elfer']);
    expect(root.querySelector('.head')?.getAttribute('data-tone')).toBe('ok');
    expect(waits()).toBe(true);
  });
  it('the open hour shows at once, and the bar leaves the others empty', async () => {
    connect(withHours(feed, (hour, t) => (t === NOON ? hour : undefined)));
    await phone.walk(['open:elfer']);
    expect(waits()).toBe(false);
    const bars = dayBars('main', 0);
    const known = bars.state === 'ready' ? bars.value.filter(bar => !bar.soon) : [];
    expect(known.map(({ verdict }) => verdict)).toEqual(['ok']);
    await phone.go('page:sky');
    expect(waits()).toBe(true);
  });
  it('the bar waits for the launches too, before it calls anything a blank spot', async () => {
    change({ launchWeeks: () => unserved('launch-weeks'), launches: () => LOADING });
    await phone.walk([]);
    expect(viewBars(0)).toBe(LOADING);
    change({ launchWeeks: () => unserved('launch-weeks'), launches: () => ready([]) });
    await phone.walk([]);
    expect(viewBars(0).state).toBe('blank');
  });
  it('a route waits, and has a blank bar where nobody forecasts the air along it', async () => {
    const barOver = async (along: Feed['along']): Promise<string> => {
      change({ along });
      await phone.walk(['route', 'route-load:stubai']);
      return dayBars('main', 0).state;
    };
    expect(await barOver(() => LOADING)).toBe('loading');
    expect(await barOver(() => blank('outside'))).toBe('blank');
  });
  it('the picture to share comes when the forecast does', async () => {
    change({ week: () => LOADING });
    await phone.walk(['open:elfer', 'show:share']);
    const picture = (): Element | null => root.querySelector('.shot svg');
    expect(picture()).toBeNull();
    connect(feed);
    await phone.settle();
    await eventually(() => {
      expect(picture()).not.toBeNull();
    });
  });
  it.each([
    { page: 'a sent link', open: () => follow(readLink('?site=47.09860,11.32430&sent=2026-08-12T18:00Z')) },
    { page: 'the briefing', open: () => phone.go('open:elfer', 'show:brief') }
  ])('$page waits too, and calls nothing "not known"', async ({ open }) => {
    change({ week: () => LOADING });
    await phone.walk([]);
    await open();
    await phone.settle();
    expect([waits(), root.textContent.includes('Not known')]).toEqual([true, false]);
    connect(feed);
    await phone.settle();
    expect(waits()).toBe(false);
  });
  it('the driver gets a time from the length of the route, then the one it is flown in', async () => {
    const time = (): string | null | undefined => root.querySelector('.driver-when b')?.textContent;
    change({ along: () => LOADING });
    await phone.walk(['route', 'route-load:stubai']);
    /* slow enough for the wind to make a difference */
    S.route.speed = 3;
    await phone.go('show:driver');
    const { points, speed } = S.route;
    const byLength = NOON + lengthOf(points) / speed / 3600;
    expect(time()).toBe(clockTens(byLength));
    connect(feed);
    await phone.settle();
    await eventually(() => {
      expect(time()).toBe(clockTens(landsAt(routeNow()!)));
    });
    expect(time()).not.toBe(clockTens(byLength));
  });
  it.each(Object.entries(SCREENS))('%s stands without it', async (_name, acts) => {
    change({
      week: () => LOADING,
      launchHours: () => LOADING,
      hoursAt: () => LOADING,
      along: () => LOADING,
      launchWeeks: () => LOADING,
      runs: () => LOADING
    });
    expect(await phone.walk(acts)).toEqual([]);
  });
});

describe('an hour nobody has', () => {
  it('is never called dry', async () => {
    const note = (): string | null | undefined => root.querySelector('p.driver-note')?.textContent;
    await phone.walk(['open:elfer', 'show:driver']);
    expect(note()).toBe('Dry all day');
    connect(withHours(feed, hour => hour && { ...hour, rain: null }));
    await phone.walk(['open:elfer', 'show:driver']);
    expect(note()).toBeUndefined();
  });
  it('still has its own light, and no check is ticked', async () => {
    connect(withHours(feed, () => null));
    await phone.walk(['open:elfer', 'page:why']);
    expect(airOf(S.site!, NOON).hour).toMatchObject({ at: feed.clock(S.site!).ms(NOON), hour: NOON, levels: [] });
    expect(root.querySelector('[data-section=why] svg')?.innerHTML).not.toContain('M5 12.8');
  });
});

describe('an app that stays open', () => {
  const run = async (from: number, to: number, t: number): Promise<void> => {
    let clock: Clock = clockAt('Europe/Vienna', from);
    change({ clock: () => clock });
    await phone.walk(['open:elfer']);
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

describe('a link to a place in another time zone', () => {
  const NOW = Date.UTC(2026, 7, 13, 15);
  const inZone = (zone: string): void => change({ clock: () => clockAt(zone, NOW) });
  /** Opens a link to 14:00 in Utah while only the clock of a phone in Vienna is known. */
  const open = async (): Promise<void> => {
    await phone.walk([]);
    inZone('Europe/Vienna');
    follow(readLink('?site=40.45740,-111.89670&t=2026-08-13T20:00Z'));
    await phone.settle();
    expect(S.t).toBe(20);
  };
  it('goes to the hour there once the time zones are here', async () => {
    await open();
    inZone('America/Denver');
    await phone.settle();
    expect(S.t).toBe(14);
  });
  it('leaves a pilot alone who went on to another hour', async () => {
    await open();
    S.t = 18;
    await phone.settle();
    inZone('America/Denver');
    await phone.settle();
    expect(S.t).toBe(10);
  });
});

it('knows which hour comes next, over the night too', () => {
  expect([nextHour(13, 1), nextHour(20, 1), nextHour(30, -1), nextHour(10.25, 1)]).toEqual([14, 30, 20, 11]);
});
