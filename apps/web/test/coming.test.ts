// @vitest-environment happy-dom
/** Slow connections, and an app that stays open for hours. */
import { afterEach, describe, expect, it } from 'vitest';
import { blank, clockAt, LOADING, ready, unserved, waitingFeed, type Clock, type Feed } from '@av/feed';
import { lengthOf } from '@av/pilot';
import { dayBars, viewBars } from '../src/core/bars.ts';
import { clockNow, dayLabel, msOf, nowT, tick, timeText } from '../src/core/clock.ts';
import { connect } from '../src/core/feed.ts';
import { render } from '../src/core/frames.ts';
import { readLink } from '../src/core/link/index.ts';
import { beforeDraw } from '../src/core/run.ts';
import { S } from '../src/core/state.ts';
import { firstHour, lastHour } from '../src/core/time.ts';
import { nextHour } from '../src/map/ahead.ts';
import { launchesInView } from '../src/map/launches.ts';
import { airOf, airOfDay } from '../src/paint/place.ts';
import { follow, tellMissed } from '../src/places/follow.ts';
import { landsAt, routeNow } from '../src/route/flight.ts';
import { checksOf } from './checks.ts';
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
/** A time as the page for the driver shows it, rounded to ten minutes. */
const inTens = (t: number): string => timeText(Math.round(t * 6) / 6);
const labels = (): (string | null)[] =>
  [...root.querySelectorAll('.mark-pin[data-mark^="pin:"]')].map(mark => mark.getAttribute('aria-label'));

describe('before the feed is connected', () => {
  it('draws the app without a sample label and fills it once the feed is connected', async () => {
    connect(waitingFeed());
    expect(await phone.walk([])).toEqual([]);
    expect([labels(), root.textContent.includes('Sample')]).toEqual([[], false]);
    connect(feed);
    await phone.settle();
    expect(labels().length).toBeGreaterThan(5);
  });
});
describe('while a forecast is loading', () => {
  it('marks keep their places and show that they are loading', async () => {
    await phone.walk([]);
    const before = launchesInView().map(({ spot }) => spot.id);
    change({ launchHours: () => LOADING, week: () => LOADING });
    await phone.settle();
    expect(labels().length).toBeGreaterThan(5);
    expect(labels().every(label => label?.endsWith(', Loading'))).toBe(true);
    expect(launchesInView().map(({ spot }) => spot.id)).toEqual(before);
  });
  it('a draw requests the view, not every launch', async () => {
    await phone.walk([]);
    const requests: number[] = [];
    beforeDraw(() => requests.push(0));
    change({
      launchHours() {
        requests.push((requests.pop() ?? 0) + 1);
        return LOADING;
      }
    });
    await phone.settle();
    expect(launchesInView().length).toBeGreaterThan(5);
    expect(requests.length).toBeGreaterThan(1);
    /* again if the map moves in the same frame */
    expect(Math.max(...requests)).toBeLessThanOrEqual(2);
  });
  it('an open launch is assessed from map data', async () => {
    change({ week: () => LOADING });
    await phone.walk(['open:elfer']);
    expect(root.querySelector('.head')?.getAttribute('data-tone')).toBe('ok');
    expect(waits()).toBe(true);
  });
  it('the current hour is shown at once, and other hours are empty', async () => {
    connect(withHours(feed, (hour, { t }) => (t === NOON ? hour : undefined)));
    await phone.walk(['open:elfer']);
    expect(waits()).toBe(false);
    const bars = dayBars('main', 0);
    const known = bars.state === 'ready' ? bars.value.filter(bar => !bar.soon) : [];
    expect(known.map(({ verdict }) => verdict)).toEqual(['ok']);
    await phone.go('page:sky');
    expect(waits()).toBe(true);
  });
  it('the time bar waits for the launches before it shows missing data', async () => {
    change({ launchWeeks: () => unserved('launch-weeks'), launches: () => LOADING });
    await phone.walk([]);
    expect(viewBars(0)).toBe(LOADING);
    change({ launchWeeks: () => unserved('launch-weeks'), launches: () => ready([]) });
    await phone.walk([]);
    expect(viewBars(0).state).toBe('blank');
  });
  it('a route waits, and is blank without a forecast along it', async () => {
    const barOver = async (along: Feed['along']): Promise<string> => {
      change({ along });
      await phone.walk(['route', 'route-load:stubai']);
      return dayBars('main', 0).state;
    };
    expect(await barOver(() => LOADING)).toBe('loading');
    expect(await barOver(() => blank('outside'))).toBe('blank');
  });
  it('a glide says so', async () => {
    const said = (): string | null | undefined => root.querySelector('.head .mark')?.getAttribute('aria-label');
    change({ week: () => LOADING });
    await phone.walk(['open:elfer', 'glide']);
    expect(said()).toBe('Loading');
    connect(withHours(feed, () => null));
    await phone.settle();
    expect(said()).toBe('Unknown, No data');
  });
  it('the shared picture appears with the forecast', async () => {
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
  it('the driver gets a time from the length of the route, then the calculated one', async () => {
    const time = (): string | null | undefined => root.querySelector('.driver-when b')?.textContent;
    change({ along: () => LOADING });
    await phone.walk(['route', 'route-load:rofan']);
    /* slow enough that the wind changes the result */
    S.route.speed = 3;
    await phone.go('show:driver');
    const { points, speed } = S.route;
    const byLength = NOON + lengthOf(points) / speed / 3600;
    expect(time()).toBe(inTens(byLength));
    connect(feed);
    await phone.settle();
    await eventually(() => {
      expect(time()).toBe(inTens(landsAt(routeNow()!)));
    });
    expect(time()).not.toBe(inTens(byLength));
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

describe('an hour without data', () => {
  it('is not reported as dry', async () => {
    const note = (): string | null | undefined => root.querySelector('p.driver-note')?.textContent;
    await phone.walk(['open:elfer', 'show:driver']);
    expect(note()).toBe('Dry from 10:00');
    connect(withHours(feed, hour => hour && { ...hour, rain: null }));
    await phone.walk(['open:elfer', 'show:driver']);
    expect(note()).toBeUndefined();
  });
  it('has daylight but no passed checks', async () => {
    const passed = (): number => Object.values(checksOf(root)).filter(row => row.endsWith('in limits')).length;
    await phone.walk(['open:elfer', 'page:why']);
    expect(passed()).toBeGreaterThan(4);
    connect(withHours(feed, () => null));
    await phone.walk(['open:elfer', 'page:why']);
    expect(passed()).toBe(0);
    expect(airOf(S.site!, NOON).hour).toMatchObject({ at: feed.clock(S.site!).ms(NOON), hour: NOON, levels: [] });
  });
});

describe('an app that stays open', () => {
  const run = async (from: number, to: number, t: number, before = async () => {}): Promise<void> => {
    let clock: Clock = clockAt('Europe/Vienna', from);
    change({ clock: () => clock });
    await phone.walk(['open:elfer']);
    await before();
    S.t = t;
    await phone.settle();
    clock = clockAt('Europe/Vienna', to);
    tick();
    await phone.settle();
  };
  const NIGHT = Date.UTC(2026, 7, 13, 21, 50);
  const HOUR = 3_600_000;
  it('updates every minute', async () => {
    await run(NIGHT, NIGHT + HOUR / 2, NOON);
    expect(nowT()).toBeCloseTo(24.333 - 24, 1);
  });
  it('keeps the shown day at midnight', async () => {
    await run(NIGHT, NIGHT + HOUR, 24 + NOON);
    expect([S.t, dayLabel(0).long, dayLabel(0).number]).toEqual([NOON, 'Friday', 14]);
  });
  it('draws the weather of the new day', async () => {
    const start = (): number => airOfDay(S.site!, 0).airs[0]!.hour.at;
    const before = async (): Promise<void> => {
      await phone.walk(['open:elfer', 'page:sky']);
      expect(start()).toBe(msOf(firstHour()));
    };
    await run(NIGHT, NIGHT + HOUR, 24 + NOON, before);
    expect(start()).toBe(msOf(firstHour()));
  });
  it('changes to today when the shown day is over', async () => {
    await run(NIGHT, NIGHT + 11 * HOUR, 18);
    expect([S.t, dayLabel(0).number]).toEqual([18, 14]);
  });
  const oneDraw = (): Promise<void> =>
    new Promise(done => {
      render();
      requestAnimationFrame(() => setTimeout(done, 0));
    });
  /** Names and texts on the screen. */
  const texts = (): readonly string[] =>
    [...root.querySelectorAll('*')].map(
      el => el.getAttribute('aria-label') ?? (el.children.length ? '' : (el.textContent ?? ''))
    );
  it.each([
    { screen: 'the map', acts: [] },
    { screen: 'a launch', acts: ['open:elfer'] },
    { screen: 'the list', acts: ['board'] },
    { screen: 'a route', acts: ['route', 'route-load:stubai'] }
  ])('$screen has the right days in the first draw after midnight', async ({ acts }) => {
    let clock: Clock = clockAt('Europe/Vienna', NIGHT);
    change({ clock: () => clock });
    await phone.walk(acts);
    S.t = 24 + NOON;
    await phone.settle();
    clock = clockAt('Europe/Vienna', NIGHT + HOUR);
    tick();
    await oneDraw();
    const first = texts();
    await phone.settle();
    const later = new Set(texts());
    /* the hours of a route on the new last day take a moment */
    expect(first.filter(text => !later.has(text) && !text.includes('loading'))).toEqual([]);
  });
  it('keeps the exact start of a route at midnight', async () => {
    await run(NIGHT, NIGHT + HOUR, 24 + 11.25, () => phone.go('route', 'route-load:stubai'));
    expect(S.t).toBe(11.25);
  });
});

describe('a link to a place in another time zone', () => {
  const NOW = Date.UTC(2026, 7, 13, 15);
  const inZone = (zone: string, now = NOW): void => change({ clock: () => clockAt(zone, now) });
  const LINK = '?site=40.45740,-111.89670&t=2026-08-13T20:00Z';
  /** Opens a link to 14:00 in Utah in Vienna, where it is 22:00, before the time zones have loaded. */
  const open = async (): Promise<void> => {
    await phone.walk([]);
    inZone('Europe/Vienna');
    follow(readLink(LINK));
    expect(S.t).toBe(22);
    /* the map of the sample does not reach Utah, and its days are shorter */
    await phone.settle();
    expect(S.t).toBe(21);
  };
  it('shows its day although that is over here', async () => {
    /* half past midnight in Vienna, and 16:30 of the day before in Utah */
    const night = Date.UTC(2026, 7, 13, 22, 30);
    await phone.walk([]);
    inZone('Europe/Vienna', night);
    follow(readLink(LINK));
    await phone.settle();
    inZone('America/Denver', night);
    tellMissed();
    await phone.settle();
    expect([S.t, dayLabel(0).number, phone.said]).toEqual([14, 13, []]);
    /* in Vienna it is over */
    inZone('Europe/Vienna', night);
    tellMissed();
    await phone.settle();
    expect(phone.said.map(({ words }) => words)).toEqual(['Thu 13 is over']);
  });
  it('shows the hour there once the time zones have loaded', async () => {
    await open();
    inZone('America/Denver');
    await phone.settle();
    expect(S.t).toBe(14);
  });
  it('does not change the hour if the pilot has changed it', async () => {
    await open();
    S.t = 18;
    await phone.settle();
    inZone('America/Denver');
    await phone.settle();
    expect(S.t).toBe(10);
  });
});

describe('the next hour of the map', () => {
  /** The hours that the map requests at noon, after an earlier one. */
  const requested = async (launchHours: Feed['launchHours'] = feed.launchHours.bind(feed)): Promise<Set<number>> => {
    const hours = new Set<number>();
    await phone.walk([]);
    S.t = NOON - 1;
    await phone.settle();
    S.t = NOON;
    change({
      launchHours(view, ms, choice) {
        hours.add(clockNow().t(ms));
        return launchHours(view, ms, choice);
      }
    });
    await phone.settle();
    return hours;
  };
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'connection');
  });
  it('is the last one of the day before, or the first one of the day after', async () => {
    await phone.walk([]);
    const [first, last] = [firstHour(), lastHour()];
    expect([nextHour(13, 1), nextHour(10.25, 1)]).toEqual([14, 11]);
    expect([nextHour(last, 1), nextHour(24 + first, -1)]).toEqual([24 + first, last]);
  });
  it('is requested once the current one is complete', async () => {
    expect(await requested()).toEqual(new Set([NOON, NOON + 1]));
    expect(await requested(() => LOADING)).toEqual(new Set([NOON]));
  });
  it('is not requested after a failure, nor with data saver', async () => {
    expect(await requested(() => blank('offline'))).toEqual(new Set([NOON]));
    Object.assign(navigator, { connection: { saveData: true } });
    expect(await requested()).toEqual(new Set([NOON]));
  });
});
